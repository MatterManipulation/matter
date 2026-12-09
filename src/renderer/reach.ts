import type { AgentBridge } from "../agent/bridge.ts";
import {
  type Computer,
  type ComputerTicket,
  type ReachedComputer,
  type Standing,
  standingOfFailure,
} from "../contract/computers.ts";
import { doorClient } from "../contract/door-client.ts";
import { BUILD_CLOSE, type Closed, holdSocket, UNPAIRED_CLOSE } from "../contract/start.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { IPC_FAILURE, type IpcFailure, isIpcFailure } from "../sdk/ipc-failure.ts";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "../ui/conversation/unknown-outcome.ts";
import { bridgesOver, type Device, overSocket, type ReachingDevice } from "./bridges.ts";
import { patienceAt, presenceChecks, retryDelay } from "./come-back.ts";
import type { Connection } from "./connections.ts";
import { failedThere } from "./failed-there.ts";

/** Where a computer stands that waits for the person, not the timer: its
 * reach starts afresh once its row is heard again, as when it is paired again. */
export const waitsForThePerson = (standing: Standing | undefined): boolean =>
  standing?.kind === "unpaired" || standing?.kind === "another";

/** Where a computer stands that its reach tries again by itself, on its
 * backoff: what a person's Try now can hurry. */
export const triedAgain = (standing: Standing | undefined): boolean =>
  standing?.kind === "unreachable" || standing?.kind === "outdated";

/** The wait before a computer on another build is asked again: an update
 * there is no matter of seconds. */
export const COMPUTER_RETRY_CAP_MS = 60_000;

/** The longest wait before a computer that doesn't answer is asked again
 * while the page is in front: the wait before the next try, not when its row
 * reads back, which also takes that try's identity request, ticket and first
 * frame. At the cap, one identity request every 2.5 to 5 s with jitter, one
 * try at a time, by the one page in front; an off computer runs nothing. */
const UNREACHABLE_RETRY_CAP_MS = 5_000;
/** The same, set while the page is hidden, and how often a connected
 * computer is checked while it is hidden: a window out of sight keeps its
 * computers, so it is in step when it shows. Its cost, hidden for an hour:
 * 180 checks of a connected computer, or 180 to 360 identity requests to one
 * away (each wait at the cap is 10 to 20 s), and at most one more each ten
 * seconds the network changes (`NETWORK_TRY_GAP_MS`). */
export const HIDDEN_RETRY_CAP_MS = 20_000;

/** The least time between two wakes of one computer's reach by the network
 * (back online, another kind of link): a network that comes and goes wakes
 * it once, and a wake inside this waits for its end, so it never asks a
 * computer more often than this for it, and the backoff keeps its place. */
export const NETWORK_TRY_GAP_MS = 10_000;

/** How long a computer this page was connected to reads as reconnecting
 * once its connection is lost, before it reads as not reachable with what to
 * check: long enough for a relay or a network change to come back, so a drop
 * reads as one steady wait. */
export const RECONNECTING_FOR_MS = 30_000;

// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/connection/supervisor.ts
/** How long a connection stays up before the backoff starts again: one that
 * connects and is lost sooner, as on a link too slow for what it brings, is
 * tried ever later. */
export const STEADY_MS = 30_000;

// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/connection/supervisor.ts
/** Woken (the page shows again, the network came back or changed kind), a
 * socket that brings nothing this long, past a moment for what queued
 * meanwhile, is dead if its computer answers a fresh request (asked this
 * often until it does): a sleep or a changed network loses one unsaid. */
export const WAKE_SETTLE_MS = 500;
export const WAKE_SILENT_MS = 2_500;
export const WAKE_ASK_AGAIN_MS = 1_000;

/** The presence check's own request (`presenceChecks`), which a socket given
 * up for its silence always has under way: not the person's. */
const PRESENCE_PATH = "matter.presence";

/** What a page's connection to another computer does around itself: when to
 * try again, and whether the page shows, which decides how often. */
export interface ReachLife {
  readonly after: (ms: number, then: () => void) => () => void;
  readonly shows: () => boolean;
  /** Whether the page has the person's focus. */
  readonly focused: () => boolean;
  /** Hears the page showing, hiding, taking the focus or losing it. */
  readonly onPresence: (heard: () => void) => () => void;
  /** Hears the device's network change: back online, or another kind of link. */
  readonly onNetwork: (heard: () => void) => () => void;
  readonly random: () => number;
}

// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/connection/platform.ts
/** Hears `online`, and a change of `navigator.connection`'s kind of link
 * (Wi-Fi, cellular, ethernet): its estimates change all the time and say
 * nothing of the link, and a desktop's browser may give no kind at all. */
const onNetwork = (heard: () => void) => {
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

/** This page's, in its document. */
export const pageLife: ReachLife = {
  after: (ms, then) => {
    const timer = setTimeout(then, ms);
    return () => clearTimeout(timer);
  },
  shows: () => document.visibilityState === "visible",
  focused: () => document.hasFocus(),
  onPresence: (heard) => {
    document.addEventListener("visibilitychange", heard);
    window.addEventListener("focus", heard);
    window.addEventListener("blur", heard);
    return () => {
      document.removeEventListener("visibilitychange", heard);
      window.removeEventListener("focus", heard);
      window.removeEventListener("blur", heard);
    };
  },
  onNetwork,
  random: Math.random,
};

/** What a request that was under way says once the computer's socket is gone:
 * its outcome is unknown. Other requests aren't sent again; a person's message
 * goes again under its own ID once the computer is back (`outbox.ts`). */
export const didntAnswer = (computer: Pick<Computer, "id" | "name">): IpcFailure => ({
  [IPC_FAILURE]: true,
  code: COMPUTER_DIDNT_ANSWER,
  message: `${computer.name} didn't answer.`,
  guidance: "Check there before sending again.",
  detail: { mayHaveRun: true },
});

/** What a request made once the computer's socket is known gone says: it
 * never left this page, so it surely wasn't done there. */
export const notSent = (computer: Pick<Computer, "id" | "name">): IpcFailure => ({
  [IPC_FAILURE]: true,
  code: COMPUTER_AWAY,
  message: `${computer.name} isn't reachable.`,
  guidance: `Try again once ${computer.name} is back.`,
  detail: { notNow: true },
});

/** What an act on another computer's desktop says here: it is done there. */
const thereOnly = (computer: Computer): IpcFailure => ({
  [IPC_FAILURE]: true,
  code: "ON_THE_COMPUTER",
  message: `This is done in Matter on ${computer.name}.`,
});

/**
 * Another computer's bridges as this page holds them: what acts on the
 * device in front of the person (a link, the drafts this page keeps) is the
 * device's (`Device`), and what only that computer's desktop does (a chooser,
 * opening a file or its folder, a kept attachment) says it is done there.
 */
function elsewhere(
  computer: Computer,
  { matter, agent }: { matter: DesktopBridge; agent: AgentBridge },
  device: Device,
): { matter: DesktopBridge; agent: AgentBridge } {
  const refused = () => Promise.reject(thereOnly(computer));
  return {
    matter: {
      ...matter,
      openExternal: device.openExternal,
      pickDirectory: refused,
      pickFile: refused,
      pickSaveFile: refused,
      openPath: refused,
      showInFolder: refused,
    },
    agent: {
      ...agent,
      keepDrafts: device.keepDrafts,
      openAttachment: async () => ({ ok: false, problem: problemOf(thereOnly(computer)) }),
    },
  };
}

/** What a ticket's refusal means here: removed meanwhile, or where it
 * stands by its code (`standingOfFailure`). */
function refusalOf(cause: unknown): Standing | "removed" {
  const code = isIpcFailure(cause) ? cause.code : undefined;
  return code === "COMPUTER_NOT_ADDED" ? "removed" : standingOfFailure(code);
}

/** What a closed socket means here, by its code: only the door's unpaired
 * close, which only an unpairing sends, says unpaired. */
const closeOf = (closed: Closed): Standing =>
  closed.code === BUILD_CLOSE
    ? { kind: "outdated" }
    : closed.code === UNPAIRED_CLOSE
      ? { kind: "unpaired" }
      : { kind: "unreachable" };

/**
 * Keeps this page connected to `computer` while it is added: each connect
 * buys a ticket of this computer's server and opens that computer's socket
 * with it, never keeping one. Once connected, the page checks it by saying
 * its presence, on the door's host's pace and at each change of the page's
 * presence or the network, and a socket that brings nothing at all while a
 * check is out for as long as that host's patience allows (`patienceAt`) is
 * closed, as a page on another device does (`presenceChecks`), hidden too,
 * less often. A lost
 * socket is replaced by a new ticket, at once and then backing off, hidden
 * or not, and at once as the page comes back to the front. A socket whose first frame or a probe's answer
 * doesn't come in time is given up at once, before its close. Another build
 * is tried again each minute, until an update there ends it;
 * what waits for the person (`waitsForThePerson`) stops it. `told` hears where it
 * stands, the connection while it is up, and whether a try is under way, each
 * one, which where it stands doesn't flicker to say. Answers how to stop it,
 * which closes its socket, and how to try now, as the person asks.
 */
export function reach(
  computer: ReachedComputer,
  device: ReachingDevice,
  build: string,
  told: {
    state(state: Standing): void;
    connection(connection: Connection | null): void;
    trying(trying: boolean): void;
  },
  life: ReachLife = pageLife,
): {
  /** Stops reaching it and closes its socket. */
  stop(): void;
  /** Tries now if it is waiting to try again; nothing while a try is under way. */
  tryNow(): void;
  /** What the network coming back or changing does, the device's own way of
   * hearing it included: at most once per `NETWORK_TRY_GAP_MS`. */
  networkWake(): void;
  /** The device went offline: retires any live or in-flight connection at once
   * so sent messages queue cleanly instead of hanging on a dead socket, and
   * pauses retries until the network returns. */
  networkOffline(): void;
} {
  let stopped = false;
  let offline = device.network?.online() === false;
  let failures = 0;
  let attemptGen = 0;
  let close: (() => void) | undefined;
  /** Aborts a hung in-flight attempt (ticket or firstFrame) when the network
   * changes or goes offline, without recording a failure from the stale attempt. */
  let abortAttempt: (() => void) | undefined;
  /** Retires a currently live connection immediately when the device goes offline. */
  let retireOffline: (() => void) | undefined;
  let waiting: (() => void) | undefined;
  /** Ends the wait now and tries: what the page coming back to the front does. */
  let waitingNow: (() => void) | undefined;
  /** Where it stands as its reach last found it, which the page is told
   * but for a computer just lost (`reconnecting`). */
  let last: Standing | undefined;
  /** Set for `RECONNECTING_FOR_MS` once a live connection is lost: not
   * reachable meanwhile reads as reconnecting. Its end. */
  let reconnecting: (() => void) | undefined;
  const say = (state: Standing) => {
    last = state;
    // Any other answer than no answer ends the wait: it says what it is.
    if (state.kind !== "unreachable") {
      reconnecting?.();
      reconnecting = undefined;
    }
    if (!stopped)
      told.state(reconnecting && state.kind === "unreachable" ? { kind: "reconnecting" } : state);
  };
  /** A live connection just lost: reads as reconnecting until the wait ends. */
  const lostNow = () => {
    reconnecting?.();
    reconnecting = life.after(RECONNECTING_FOR_MS, () => {
      reconnecting = undefined;
      if (last?.kind === "unreachable") say(last);
    });
  };
  /** Whether a try is under way: from its ticket asked to where it ended. */
  let trying = false;
  const tries = (now: boolean) => {
    if (stopped || trying === now) return;
    trying = now;
    told.trying(now);
  };

  /**
   * Tries again after the backoff, doubling to `UNREACHABLE_RETRY_CAP_MS`
   * while the page is in front (`HIDDEN_RETRY_CAP_MS` set hidden; another
   * build at `COMPUTER_RETRY_CAP_MS`): another computer asleep for the
   * night, or on another build until it is updated, is an upstream to ask
   * rarely. A computer of another build starts at the cap. The page coming
   * back to the front (shown after hidden, focused after blurred) ends the
   * wait at once, once, so a person who looks never waits a minute for
   * nothing; so does the network coming back or changing kind.
   */
  const again = (atCap = false) => {
    if (stopped || offline) return;
    const wait = atCap
      ? retryDelay(Number.POSITIVE_INFINITY, life.random(), COMPUTER_RETRY_CAP_MS)
      : retryDelay(
          failures,
          life.random(),
          life.shows() ? UNREACHABLE_RETRY_CAP_MS : HIDDEN_RETRY_CAP_MS,
        );
    if (!atCap) failures += 1;
    let shown = life.shows();
    let focused = life.focused();
    const now = () => {
      stop();
      void attempt();
    };
    const timer = life.after(wait, () => {
      stopTimer();
      now();
    });
    let timing = true;
    const stopTimer = () => {
      if (timing) timer();
      timing = false;
    };
    const stopHearing = life.onPresence(() => {
      const returned = (life.shows() && !shown) || (life.shows() && life.focused() && !focused);
      shown = life.shows();
      focused = life.focused();
      // Back in front: now.
      if (returned) now();
    });
    const stop = () => {
      stopTimer();
      stopHearing();
      waiting = undefined;
      waitingNow = undefined;
    };
    waiting = stop;
    waitingNow = now;
  };
  /** After where it ended: tried again, unless that computer ended this one's
   * way in or another computer answers at its address. A Matter that ended
   * without taking its forward down is answered for by Tailscale until it
   * starts again: not reachable, tried again in seconds. */
  const ended = (state: Standing) => {
    if (stopped) return;
    // That computer ended this device's way in, or another computer answers at
    // its address: nothing of it stays on screen, a connection kept away since included.
    if (state.kind === "unpaired" || state.kind === "another") told.connection(null);
    say(state);
    tries(false);
    if (state.kind === "unreachable") again();
    else if (triedAgain(state)) again(true);
  };

  /** Where the page stands before its first connect ends: "connecting" once,
   * so a try again doesn't flicker what the last one said. */
  let tried = false;
  const attempt = async (prefetched?: ComputerTicket) => {
    if (stopped || offline) return;
    const gen = ++attemptGen;
    if (!tried) say({ kind: "connecting" });
    tried = true;
    tries(true);
    let door: string;
    let ticket: string;
    if (prefetched) {
      ({ door, ticket } = prefetched);
    } else {
      try {
        ({ door, ticket } = await device.computers.ticket(computer.id));
      } catch (cause) {
        if (stopped || gen !== attemptGen) return;
        const refusal = refusalOf(cause);
        // Removed here: its row goes, and nothing is under way.
        if (refusal === "removed") tries(false);
        else ended(refusal);
        return;
      }
    }
    if (stopped || gen !== attemptGen) return;
    const url = new URL(door);
    const patience = patienceAt(url.hostname);
    url.search = new URLSearchParams({ ticket, renderer: build }).toString();
    const held = holdSocket(url.href);
    // A request under way when the socket goes has no known outcome.
    const client = doorClient(held, async () => {
      throw { [IPC_FAILURE]: true, message: "This page answers no other computer" };
    });
    let connection: Connection | undefined;
    let stopProbing: (() => void) | undefined;
    let stopNaming: (() => void) | undefined;
    /** This socket's end, said once: by its close, by its first frame not
     * coming in time, or by a probe that ran out, which decide at once and
     * don't wait for a close a dead network may never bring. */
    let retired = false;
    /** Everything of this socket ends, once, whether the reach stopped or
     * the socket was lost: its probe, its naming, its bridge (what was under
     * way may have arrived; nothing asked after leaves the page) and the
     * socket. Answers whether this was its end. */
    /** The requests that were under way as it ended, but its own check. */
    let underWay = 0;
    /** Up long enough for the backoff to start again: its wait. */
    let steady: (() => void) | undefined;
    const end = () => {
      if (retired) return false;
      retired = true;
      close = undefined;
      abortAttempt = undefined;
      retireOffline = undefined;
      steady?.();
      stopProbing?.();
      stopNaming?.();
      const target = connection?.computer ?? computer;
      underWay = client
        .retire(lost(), notSent(target))
        .filter((path) => path !== PRESENCE_PATH).length;
      held.socket.close();
      return true;
    };
    const retire = (state: Standing, why: "unanswered" | "closed") => {
      if (!end() || stopped || gen !== attemptGen) return;
      if (connection) {
        // Its windows keep what it last said, away, until it is back; one that
        // ended this device's way in or was replaced keeps nothing (`ended`).
        if (state.kind !== "unpaired" && state.kind !== "another")
          told.connection({ ...connection, state: { kind: "away" } });
        if (state.kind === "unreachable") lostNow();
        // Matter's window has its server say so in its log; it says too
        // when the next ticket comes back.
        if (device.computers.kind === "link")
          void device.computers.lost(computer.id, why, underWay).catch(() => undefined);
      }
      ended(state);
    };
    close = () => void end();
    const unanswered = () => retire({ kind: "unreachable" }, "unanswered");
    const lost = () => didntAnswer(connection?.computer ?? computer);
    void held.closed.then((closed) =>
      retire(
        connection || ![1000, 1005].includes(closed.code)
          ? closeOf(closed)
          : { kind: "unreachable" },
        "closed",
      ),
    );
    // Its first frame comes within a probe's limit, or the socket is gone.
    const firstFrame = life.after(patience.limitMs, unanswered);
    abortAttempt = () => {
      firstFrame();
      end();
    };
    try {
      const { shape, reads } = await client.snapshot;
      firstFrame();
      if (retired || gen !== attemptGen) return;
      const said = reads["matter.computer"] as Computer | undefined;
      // Another computer at its address: said so, and not tried again by itself.
      if (said?.id !== computer.id) return retire({ kind: "another" }, "closed");
      const transport = overSocket(client, reads, (cause) =>
        isIpcFailure(cause) && cause.code === COMPUTER_AWAY
          ? cause
          : held.socket.readyState === WebSocket.CLOSED ||
              held.socket.readyState === WebSocket.CLOSING ||
              retired
            ? lost()
            : failedThere(() => (connection?.computer ?? said).name)(cause),
      );
      const bridges = elsewhere(
        said,
        bridgesOver(shape, transport, {
          windowState: device.windowState,
          platform: device.platform,
          pathOf: device.pathOf,
          inApp: device.inApp,
          served: {
            files: `${device.served.files}/computers/${said.id}`,
            apps: `${device.served.apps}/computers/${said.id}`,
          },
          // Only a computer's own window answers its agents' window requests.
          answerWindows: () => () => {},
        }),
        device,
      );
      connection = {
        computer: said,
        matter: bridges.matter,
        agent: bridges.agent,
        base: `/computers/${said.id}`,
        state: { kind: "live" },
      };
    } catch {
      firstFrame();
      // Closed before its first frame: its close says why, once it comes.
      if (!retired && gen === attemptGen && held.socket.readyState === WebSocket.OPEN)
        retire({ kind: "unreachable" }, "closed");
      return;
    }
    abortAttempt = undefined;
    if (stopped || gen !== attemptGen) return void end();
    retireOffline = () => retire({ kind: "unreachable" }, "closed");
    steady = life.after(STEADY_MS, () => {
      failures = 0;
    });
    told.connection(connection);
    say({ kind: "connected" });
    tries(false);
    // Its checks (`presenceChecks`), woken by the page's presence changing and
    // by the network's: a link that changed may have died without a word.
    const checks = presenceChecks(
      connection.matter.presence,
      unanswered,
      life,
      patience,
      HIDDEN_RETRY_CAP_MS,
    );
    let wakeEnds: (() => void) | undefined;
    const wake = () => {
      wakeEnds?.();
      const waits: (() => void)[] = [];
      const ends = () => {
        if (wakeEnds === ends) wakeEnds = undefined;
        for (const wait of waits) wait();
        held.socket.removeEventListener("message", ends);
      };
      wakeEnds = ends;
      // Its check's own answer may come before that moment is over.
      void checks.again()?.then(ends);
      let missing = 2;
      let prefetchedTicket: ComputerTicket | undefined;
      const came = () => {
        missing -= 1;
        if (missing > 0 || wakeEnds !== ends) return;
        // A request's one large frame on its way says nothing until it is whole.
        if (client.asking().some((path) => path !== PRESENCE_PATH)) {
          ends();
          return;
        }
        const ready = prefetchedTicket;
        unanswered();
        if (ready && waiting) {
          waiting();
          void attempt(ready);
        } else {
          waitingNow?.();
        }
      };
      const ask = () =>
        void device.computers.ticket(computer.id).then(
          (given) => {
            if (wakeEnds !== ends) return;
            prefetchedTicket = given;
            came();
          },
          (cause: unknown) => {
            if (wakeEnds !== ends) return;
            const refusal = refusalOf(cause);
            if (refusal === "removed") {
              ends();
              end();
              return;
            }
            // Definitive refusal (unpaired, another computer, outdated build):
            // act immediately instead of polling every second for 15s.
            if (waitsForThePerson(refusal) || refusal.kind === "outdated") {
              ends();
              retire(refusal, "closed");
              return;
            }
            waits.push(life.after(WAKE_ASK_AGAIN_MS, ask));
          },
        );
      const settled = () => {
        held.socket.addEventListener("message", ends);
        waits.push(life.after(WAKE_SILENT_MS - WAKE_SETTLE_MS, came));
        ask();
      };
      waits.push(life.after(WAKE_SETTLE_MS, settled));
    };
    let shown = life.shows();
    const stopHearing = life.onPresence(() => {
      const returned = life.shows() && !shown;
      shown = life.shows();
      if (returned) wake();
      else checks.again();
    });
    // Every frame the socket brings says it is alive, a check's answer or not.
    held.socket.addEventListener("message", checks.heard);
    checksAgain = wake;
    stopProbing = () => {
      wakeEnds?.();
      checks.stop();
      stopHearing();
      held.socket.removeEventListener("message", checks.heard);
      checksAgain = undefined;
    };
    // Renamed there: its rows, menus and lines here take the name at once,
    // and Matter's window has its server keep it, for its log and failures.
    stopNaming = connection.matter.onComputer((renamed) => {
      if (retired || !connection || renamed.id !== computer.id) return;
      connection = { ...connection, computer: renamed };
      told.connection(connection);
      // What fails to keep it is in its server's log; its next ticket keeps it.
      if (device.computers.kind === "link")
        void device.computers.named(computer.id).catch(() => undefined);
    });
  };

  /** The connected socket's check now, while there is one. */
  let checksAgain: (() => void) | undefined;
  /** The network's floor, while it runs: its end, and whether a wake waits for it. */
  let floor: (() => void) | undefined;
  let wakeWaits = false;
  /** The network came back or changed kind: the socket is checked now, a hung
   * in-flight attempt is replaced at once, or a wait for the next try ends now,
   * its backoff kept; at most once per `NETWORK_TRY_GAP_MS`, a wake inside it
   * going at its end. */
  const networkWake = () => {
    if (stopped) return;
    const wasOffline = offline;
    offline = false;
    if (waitsForThePerson(last)) return;
    if (floor) {
      wakeWaits = true;
      return;
    }
    if (checksAgain) checksAgain();
    else if (waitingNow) waitingNow();
    else if (trying) {
      // An in-flight attempt on the old network may be hung waiting for a dead
      // socket or ticket: abort it and start fresh immediately.
      abortAttempt?.();
      attemptGen += 1;
      tries(false);
      void attempt();
    } else if (wasOffline) {
      void attempt();
    }
    floor = life.after(NETWORK_TRY_GAP_MS, () => {
      floor = undefined;
      if (!wakeWaits) return;
      wakeWaits = false;
      networkWake();
    });
  };
  const networkOffline = () => {
    if (stopped) return;
    offline = true;
    waiting?.();
    floor?.();
    floor = undefined;
    wakeWaits = false;
    if (waitsForThePerson(last)) return;
    if (retireOffline) {
      retireOffline();
    } else if (trying) {
      abortAttempt?.();
      attemptGen += 1;
      ended({ kind: "unreachable" });
    } else if (last?.kind === "connecting") {
      ended({ kind: "unreachable" });
    }
  };
  const stopNetwork = life.onNetwork(networkWake);
  // If the network returned while hidden (so `networkWake` was skipped), returning
  // to the foreground while online resumes reaching immediately.
  let wasVisible = life.shows();
  const stopVisible = life.onPresence(() => {
    const visible = life.shows();
    const returned = visible && !wasVisible;
    wasVisible = visible;
    if (returned && offline && device.network?.online() !== false) networkWake();
  });

  if (offline) say({ kind: "unreachable" });
  else void attempt();
  return {
    stop: () => {
      stopped = true;
      attemptGen += 1;
      waiting?.();
      reconnecting?.();
      floor?.();
      stopNetwork();
      stopVisible();
      abortAttempt?.();
      close?.();
    },
    // The person asked: the wait ends now, as the page coming back to the
    // front ends it, and the backoff goes on from where it was. Under way,
    // `trying` says so, as it does for every try.
    tryNow: () => {
      if (stopped || offline) return;
      waitingNow?.();
    },
    networkWake,
    networkOffline,
  };
}
