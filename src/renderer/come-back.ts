import { loopbackHost } from "../contract/own-network.ts";
import {
  type Closed,
  PRESENCE_PACE_MS,
  UNKNOWN_DEVICE,
  UNPAIRED,
  UNPAIRED_CLOSE,
} from "../contract/start.ts";
import type { Presence } from "../sdk/desktop.ts";
import type { Problem } from "../sdk/errors.ts";

// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/connection/platform.ts
/** Hears `online`, and a change of `navigator.connection`'s kind of link
 * (Wi-Fi, cellular, ethernet): its estimates change all the time and say
 * nothing of the link, and a desktop's browser may give no kind at all. */
export const onNetwork = (heard: () => void) => {
  const connection = (
    navigator as Navigator & {
      connection?: EventTarget & { readonly type?: string };
    }
  ).connection;
  let kind = connection?.type;
  const changed = () => {
    if (connection?.type === kind) return;
    kind = connection?.type;
    heard();
  };
  window.addEventListener("online", heard);
  connection?.addEventListener("change", changed);
  return () => {
    window.removeEventListener("online", heard);
    connection?.removeEventListener("change", changed);
  };
};

/** How long a computer on loopback may take to answer a check, or send a
 * new socket's first frame, before it counts as missed. */
export const PROBE_LIMIT_MS = 3_000;
/** The same for a computer anywhere else: over the person's Tailscale
 * network a relay can hold a live socket's answer past 3 seconds. */
export const TAILNET_PROBE_LIMIT_MS = 15_000;
/** How often a computer anywhere else is checked while the page shows: a
 * dead link is known within the limit of its last frame, about fifteen
 * seconds, where Tailscale gives no sign of it. */
export const TAILNET_PACE_MS = 5_000;

/** How long a socket may bring nothing while a check is out before it is
 * lost (`limitMs`), and how often a check goes while the page shows
 * (`paceMs`). */
export interface Patience {
  readonly limitMs: number;
  readonly paceMs: number;
}

// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/connection/supervisor.ts
/** The patience for a computer at `host`: loopback answers at once, and a
 * socket to this computer dies with a close; anywhere else a dead link says
 * nothing, so it is checked often. */
export const patienceAt = (host: string): Patience =>
  loopbackHost(host)
    ? { limitMs: PROBE_LIMIT_MS, paceMs: PRESENCE_PACE_MS }
    : { limitMs: TAILNET_PROBE_LIMIT_MS, paceMs: TAILNET_PACE_MS };

/** What the checks of a socket need of their page. */
export interface CheckLife {
  /** Runs `then` after `ms`; answers how to cancel it. */
  readonly after: (ms: number, then: () => void) => () => void;
  readonly shows: () => boolean;
  /** Whether the page has the person's focus. */
  readonly focused: () => boolean;
}

// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/rpc/protocol.ts
/**
 * Says the page's presence over a socket, which is also the check that the
 * socket is alive: at once, then every `patience.paceMs` from each while the
 * page shows (`hiddenPaceMs` while hidden; none without it), whatever came
 * back, and at each `again` (a change of the page's showing or focus, or of
 * the network). Any frame the socket brings (`heard`), a check's answer
 * among them, a failure's too, says it is alive: while a check is out,
 * `patience.limitMs` with nothing at all arriving loses the socket (`lose`),
 * and nothing more is checked. A slow link whose answers come later than the
 * limit stays, its answers arriving at the pace they were asked. One check
 * goes per pace, never more, so a few are out at most (three, at five
 * seconds and fifteen).
 */
export function presenceChecks(
  say: (presence: Presence) => Promise<unknown>,
  lose: () => void,
  life: CheckLife,
  patience: Patience,
  hiddenPaceMs?: number,
): { again(): Promise<void> | undefined; heard(): void; stop(): void } {
  let stopped = false;
  /** Checks out, not answered yet. */
  let out = 0;
  /** How to end the wait for a frame while a check is out. */
  let silence: (() => void) | undefined;
  let next: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    silence?.();
    next?.();
  };
  /** Something arrived: the wait for a frame starts again while a check is out. */
  const heard = () => {
    silence?.();
    silence = undefined;
    if (stopped || out === 0) return;
    silence = life.after(patience.limitMs, () => {
      if (stopped) return;
      stop();
      lose();
    });
  };
  const check = () => {
    next?.();
    next = undefined;
    if (stopped) return undefined;
    out += 1;
    // The first check out starts the wait; later ones leave it where it is.
    if (!silence) heard();
    const answered = () => {
      out -= 1;
      heard();
    };
    // A page the person can't see never has their focus.
    const shows = life.shows();
    const said = say({ visible: shows, focused: shows && life.focused() });
    const pace = shows ? patience.paceMs : hiddenPaceMs;
    if (pace !== undefined) next = life.after(pace, check);
    return said.then(answered, answered);
  };
  check();
  return { again: check, heard, stop };
}

/** How long a lost socket may be gone before "Reconnecting" shows: the
 * timing rule's delay (`src/ui/shown-wait.ts`), longer here since the page
 * asks for its document again after `RETRY_FIRST_MS`, and a socket that
 * comes back by then shows nothing. Nothing need hold it: the page loads
 * again as Matter answers. */
export const RECONNECTING_AFTER_MS = 1_000;
/** How long Matter may be out of reach before the page says what a person
 * can check. */
export const STILL_AWAY_AFTER_MS = 10_000;
/** What the line over the page adds once Matter has been out of reach for
 * `STILL_AWAY_AFTER_MS`: both things a person can check, since from outside
 * a Matter that quit and one whose Remote access is off look the same (the
 * forward is gone). */
const STILL_AWAY = "Check Matter is running with Remote access on.";
/** How long one ask for the page's document may take: one that hasn't
 * answered by then, its request hung under a network that went, failed. */
export const ASK_LIMIT_MS = 5_000;
/** The wait before the page asks for its document again after a failed ask,
 * at first, and the longest it grows to: a page that shows is back within
 * seconds of Matter's return. */
const RETRY_FIRST_MS = 1_000;
export const RETRY_CAP_MS = 5_000;

// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/connection/supervisor.ts
/** The wait after `failures` failed asks: doubling to the cap, then between
 * half of it and all of it, so pages that lost Matter together don't ask
 * together. `random` is in [0, 1). */
export const retryDelay = (failures: number, random: number, cap = RETRY_CAP_MS): number => {
  const ceiling = Math.min(cap, RETRY_FIRST_MS * 2 ** failures);
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
};

/** The page's connection, as its comeback watches it. */
export interface Watched {
  /** How its socket closed, once it has. */
  readonly closed: Promise<Closed>;
  /** Closes its socket. */
  readonly close: () => void;
  /** Says the page's presence: settles once the server answered. */
  readonly presence: (presence: Presence) => Promise<unknown>;
  /** Hears each frame its socket brings; answers how to stop hearing. */
  readonly frames: (heard: () => void) => () => void;
}

/** What Matter answers for the page's own document. */
export interface DocumentAnswer {
  readonly status: number;
  /** Matter's own word that this device isn't paired: a 404 without it is
   * what stands in front of a Matter that is quitting or starting. */
  readonly notPaired: boolean;
}

/** What the comeback does to the page. */
export interface ComingBack {
  /** Asks for the page's own document again, conditionally: its status, and
   * whether Matter said this device isn't paired (`NOT_PAIRED_HEADER`); a
   * rejection when nothing answered. */
  readonly document: (signal: AbortSignal) => Promise<DocumentAnswer>;
  /** Loads the page again: a new connection, with a new snapshot. */
  readonly reload: () => void;
  /** Shows that Matter is reconnecting, over the page, with what was on
   * screen kept behind it and its controls off; called again with `check`,
   * adds what a person can check. */
  readonly reconnecting: (check?: string) => void;
  /** Says why the page can't come back, for good. */
  readonly ended: (why: Problem) => void;
}

/**
 * How a page with no preload comes back by itself, from its connection's
 * start: while it shows it says its presence on its host's pace and at
 * each change, one at a time, and a reply later than its host's `patience`
 * allows (`patienceAt`) closes the socket (`presenceChecks`). Any lost socket, Matter's quit included, shows "Reconnecting" after `RECONNECTING_AFTER_MS`
 * and what to check after `STILL_AWAY_AFTER_MS`, and, only while the page
 * shows, asks for its document, at once, then backing off to
 * `RETRY_CAP_MS`, each ask failed past `ASK_LIMIT_MS`; hidden, it asks
 * nothing and asks again as it shows. An answer while it shows loads the page again,
 * once the comeback is finished: the whole resync, with nothing replayed.
 * The unpaired close says so (`UNPAIRED`), a 404 for the document that
 * the device isn't paired (`UNKNOWN_DEVICE`), and either asks nothing more.
 */
export function comeBack(watched: Watched, page: ComingBack, patience: Patience): void {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const after = (ms: number, then: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      then();
    }, ms);
    timers.add(timer);
    return timer;
  };
  const cancel = (timer: ReturnType<typeof setTimeout> | undefined) => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timers.delete(timer);
  };
  const visible = () => document.visibilityState === "visible";

  /** Where the page is: connected; lost, and asking for its document,
   * waiting to ask again, or hidden and waiting to show; or done for good.
   * `failures` counts the asks that failed since the socket was lost. */
  let now:
    | { at: "connected" }
    | { at: "asking"; failures: number }
    | { at: "waiting"; failures: number; retry: ReturnType<typeof setTimeout> }
    | { at: "hidden"; failures: number }
    | { at: "done" } = { at: "connected" };

  /** Its socket's checks while connected (`presenceChecks`): hidden, it
   * checks nothing until it shows. */
  const checks = presenceChecks(
    watched.presence,
    () => lose(),
    {
      after: (ms, then) => {
        const timer = after(ms, then);
        return () => cancel(timer);
      },
      shows: visible,
      focused: () => document.hasFocus(),
    },
    patience,
  );
  const stopHearing = watched.frames(checks.heard);
  /** Whether the "Reconnecting" and "still away" notice timers have been armed
   * while visible: hidden tabs arm them only once the person looks. */
  let noticesArmed = false;
  const armNotices = () => {
    if (noticesArmed) return;
    noticesArmed = true;
    after(RECONNECTING_AFTER_MS, () => page.reconnecting());
    after(STILL_AWAY_AFTER_MS, () => page.reconnecting(STILL_AWAY));
  };
  const changed = (event: Event) => {
    if (now.at === "connected") return checks.again();
    // Losing focus on a visible tab never cancels retry backoff.
    if (event.type === "blur") return;
    if (now.at !== "waiting" && now.at !== "hidden") return;
    if (now.at === "waiting") cancel(now.retry);
    if (visible()) ask(now.failures);
    else now = { at: "hidden", failures: now.failures };
  };
  const networkWake = () => {
    if (now.at === "connected") return void checks.again();
    if (now.at === "waiting" && visible()) {
      cancel(now.retry);
      ask(now.failures);
    }
  };
  const stopNetwork = onNetwork(networkWake);
  const events = [
    [document, "visibilitychange"],
    [window, "focus"],
    [window, "blur"],
  ] as const;
  for (const [target, event] of events) target.addEventListener(event, changed);

  /** Nothing of the comeback runs after this: no handler, no timer. */
  const finish = () => {
    checks.stop();
    stopHearing();
    now = { at: "done" };
    for (const [target, event] of events) target.removeEventListener(event, changed);
    stopNetwork();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
  const ended = (why: Problem) => {
    finish();
    page.ended(why);
  };
  /** Asks while the page shows, or waits for it to show. */
  const askOrWait = (failures: number) => {
    if (visible()) ask(failures);
    else now = { at: "hidden", failures };
  };
  const ask = (failures: number) => {
    armNotices();
    const asking = { at: "asking" as const, failures };
    now = asking;
    // An ask given up is ended: the next never runs beside it.
    const given = new AbortController();
    const failed = () => {
      if (now !== asking) return;
      cancel(deadline);
      given.abort();
      if (!visible()) {
        now = { at: "hidden", failures: failures + 1 };
        return;
      }
      now = {
        at: "waiting",
        failures: failures + 1,
        retry: after(retryDelay(failures, Math.random()), () => askOrWait(failures + 1)),
      };
    };
    const deadline = after(ASK_LIMIT_MS, failed);
    page.document(given.signal).then(({ status, notPaired }) => {
      if (now !== asking) return;
      // Not paired only on Matter's own word; any other answer is away, asked again.
      if (notPaired) return ended(UNKNOWN_DEVICE);
      if (status < 200 || status >= 300) return failed();
      cancel(deadline);
      // An answer the page didn't see may be stale by the time it shows.
      if (!visible()) {
        now = { at: "hidden", failures };
        return;
      }
      finish();
      page.reload();
    }, failed);
  };
  function lose() {
    if (now.at !== "connected") return;
    checks.stop();
    stopHearing();
    watched.close();
    askOrWait(0);
  }

  void watched.closed.then(({ code }) => (code === UNPAIRED_CLOSE ? ended(UNPAIRED) : lose()));
}
