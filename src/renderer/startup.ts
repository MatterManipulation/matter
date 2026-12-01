import { NOT_PAIRED_HEADER } from "../contract/computer-paths.ts";
import { PLAIN_STYLE } from "../contract/plain-page.ts";
import {
  type AppStart,
  BUILD_CLOSE,
  BUILD_MISMATCH,
  browserStart,
  doorAddress,
  type HeldSocket,
  holdSocket,
  QUITTING_CLOSE,
  type Start,
  UNKNOWN_DEVICE,
  UNPAIRED,
  UNPAIRED_CLOSE,
} from "../contract/start.ts";
import type { Problem } from "../sdk/errors.ts";
import { isIpcFailure } from "../sdk/ipc-failure.ts";
import { ASK_LIMIT_MS, type ComingBack, comeBack, patienceAt } from "./come-back.ts";

/** What a start that failed says, besides why, in the app's window. */
const RESTART = "Restart Matter. If it still fails, rebuild Matter and start it again.";
/** What a browser's page whose first connection failed says, besides why. */
const RELOAD = "Reload this page.";
/** A connection that never was, to a page that comes back all the same. */
const NEVER_CONNECTED = {
  closed: Promise.resolve({ code: 1006, reason: "" }),
  close: () => {},
  presence: () => Promise.resolve(),
  frames: () => () => {},
};
/** What a browser's page that couldn't load itself says. */
const NOT_LOADED = "Matter didn't load on this device";
/** Where this tab marks that it loaded its document again by itself, for
 * another build or because it couldn't load, so it does once until it
 * connects. */
const LOADED_AGAIN = "matter-loaded-again";
/** The body's mark once Matter's page says only why it can't go on
 * (`index.html` hides everything under the body but the root). */
const ENDED = "data-matter-ended";
/** The body's mark while Matter is out of reach (`reconnecting.css`). */
const AWAY = "data-matter-away";
/** `Node.ELEMENT_NODE`, which the first chunk reads before any DOM global. */
const ELEMENT = 1;

/** Matter's stepping dots (`WorkingDots`), beside words that say what runs. */
const dots = () => {
  const span = document.createElement("span");
  span.className = "matter-working";
  span.setAttribute("aria-hidden", "true");
  span.append(...[0, 1, 2].map(() => document.createElement("i")));
  return span;
};
/** What the line over the page says a person can check. */
const checkLine = (check: string) => {
  const span = document.createElement("span");
  span.className = "matter-reconnecting-check";
  span.textContent = check;
  return span;
};

/** A page that ends a device's stay, or a start: Matter's mark, why, and
 * what to do, in the look of the pages Matter shows with nothing of its own
 * loaded (`PLAIN_STYLE`), its ground and words from the device's scheme
 * together, whatever Matter's theme. */
const endedPage = ({ message, guidance }: Problem) => {
  if (!document.getElementById("matter-plain-style")) {
    const style = document.createElement("style");
    style.id = "matter-plain-style";
    style.textContent = PLAIN_STYLE;
    document.head.append(style);
  }
  const page = document.createElement("div");
  page.className = "matter-plain";
  const said = document.createElement("main");
  said.setAttribute("role", "alert");
  const mark = document.createElement("div");
  mark.className = "matter-plain-mark";
  mark.setAttribute("aria-hidden", "true");
  const title = document.createElement("h1");
  title.textContent = message;
  const line = document.createElement("p");
  line.textContent = guidance ?? "";
  said.append(mark, title, line);
  page.append(said);
  return page;
};

/** Matter's page saying only why it can't go on, in place of all of it:
 * what is under the body beside the root is hidden, as is anything drawn
 * there later. */
export function endWith(root: HTMLElement, problem: Problem): void {
  root.removeAttribute("inert");
  root.replaceChildren(endedPage(problem));
  document.body.setAttribute(ENDED, "");
}

/** Where the page is, and what it does to itself. */
export interface Here {
  /** Its own address. */
  readonly href: string;
  /** What `navigator.platform` says. */
  readonly platform: string;
  /** Loads it again. */
  readonly reload: () => void;
  /** Asks for its document again, as the comeback asks it. */
  readonly document: ComingBack["document"];
  /** Marks that this tab loads itself again: false when it already did
   * since it last connected, or can't keep the mark, so it never does twice
   * in a row. */
  readonly loadsAgain: () => boolean;
  /** Forgets that mark, once the page has connected. */
  readonly connected: () => void;
}

/** This page's, in the browser it runs in. */
const here = (): Here => ({
  href: location.href,
  platform: navigator.platform,
  reload: () => location.reload(),
  document: (signal) =>
    fetch(location.href, { cache: "no-cache", signal }).then(({ status, headers }) => ({
      status,
      notPaired: headers.get(NOT_PAIRED_HEADER) === "1",
    })),
  loadsAgain: () => {
    try {
      if (sessionStorage.getItem(LOADED_AGAIN)) return false;
      sessionStorage.setItem(LOADED_AGAIN, "1");
      return true;
    } catch {
      return false;
    }
  },
  connected: () => {
    try {
      sessionStorage.removeItem(LOADED_AGAIN);
    } catch {
      // Nothing was kept, so nothing is to forget.
    }
  },
});

/** The page's start: its preload's in the app, where none is a failure, and
 * its own when it has no preload and was loaded over HTTP. */
const startOf = async (asked: Promise<AppStart | null> | undefined, at: Here) => {
  if (asked) return await asked;
  const page = new URL(at.href);
  return page.protocol === "http:" || page.protocol === "https:"
    ? browserStart(page, at.platform)
    : null;
};

/**
 * Matter's page's first chunk: it opens the door's socket as soon as its
 * start comes, its preload's ticket in the app or its own in a browser
 * (`browserStart`), then `load`s what reads the socket's frames and draws
 * Matter. A start that fails stays visible, drawn without importing the
 * possibly incompatible app: this chunk imports types, `start.ts`,
 * `plain-page.ts`, `ipc-failure.ts`, `come-back.ts` and its
 * `own-network.ts` alone; the SDK's `problemOf` would bring the words of
 * schema failures, and Effect with them. Once started,
 * the app's page reloads when its socket closes, a new connection, unless
 * Matter closed it as it quit; a browser's comes back by itself
 * (`comeBack`).
 */
export async function startRenderer(
  root: HTMLElement,
  asked: Promise<AppStart | null> | undefined,
  build: string,
  load: (opened: HeldSocket, start: Start) => Promise<void>,
  at: Here = here(),
): Promise<void> {
  /** What turns off what is added to the body while Matter is out of
   * reach: its dialogs and cards are drawn there, beside the root. */
  let offWhileAway: MutationObserver | undefined;
  const show = (problem: Problem) => {
    offWhileAway?.disconnect();
    document.querySelector(".matter-reconnecting")?.remove();
    document.body.removeAttribute(AWAY);
    endWith(root, problem);
  };
  const failed = (message: string, guidance = RESTART) =>
    show({ code: "MATTER_START_FAILED", message, guidance });
  /** What a page coming back does to this one. */
  const coming: ComingBack = {
    document: at.document,
    reload: at.reload,
    reconnecting: (check) => {
      const shown = document.querySelector(".matter-reconnecting");
      if (shown) {
        if (check) shown.append(checkLine(check));
        return;
      }
      // The waiting line's look in plain DOM (`WaitingLine`): its words, then the dots.
      const over = document.createElement("p");
      over.setAttribute("role", "status");
      over.className = "matter-reconnecting";
      over.append("Reconnecting", dots());
      if (check) over.append(checkLine(check));
      document.body.append(over);
      document.body.setAttribute(AWAY, "");
      // Everything of Matter's but this line is off, now and as it is drawn.
      const off = (node: Node) => {
        if (node.nodeType === ELEMENT && node !== over) (node as Element).setAttribute("inert", "");
      };
      for (const child of document.body.children) off(child);
      offWhileAway = new MutationObserver((changes) => {
        for (const change of changes) change.addedNodes.forEach(off);
      });
      offWhileAway.observe(document.body, { childList: true });
    },
    ended: show,
  };
  /** How long its own computer may take to answer it, by the page's host. */
  const patience = patienceAt(new URL(at.href).hostname);
  const start = await startOf(asked, at);
  if (!start) return failed("Matter couldn't connect its window");
  const opened = holdSocket(doorAddress(start, build));
  let closed: { code: number } | undefined;
  void opened.closed.then((how) => {
    closed = how;
  });
  try {
    await load(opened, start);
  } catch (error) {
    opened.socket.close();
    if (closed?.code === UNPAIRED_CLOSE) return show(UNPAIRED);
    if (closed?.code === BUILD_CLOSE)
      return start.kind === "browser" && at.loadsAgain() ? at.reload() : show(BUILD_MISMATCH);
    // In a browser, a connection that ended before its first frame (a phone's
    // network gone as it opened, a computer quitting or turning Remote access
    // off just then) comes back the way a page file that didn't arrive does.
    if (closed !== undefined && start.kind === "browser" && at.loadsAgain())
      return comeBack(NEVER_CONNECTED, coming, patience);
    // The connection's end as the client rejects with it, or what was thrown.
    if (isIpcFailure(error))
      return failed(error.message, start.kind === "browser" ? RELOAD : RESTART);
    if (start.kind === "app") return failed(error instanceof Error ? error.message : String(error));
    // In a browser, a file of the page that didn't arrive (a phone waking
    // before its network) or a fault: the browser's own words name a file's
    // address and help nobody. The page comes back by itself, as one whose
    // connection was lost does, once until it connects; after that, or where
    // Matter answers its document with a 404, it says so in plain words.
    console.error("Matter's page didn't start:", error);
    if (at.loadsAgain()) return comeBack(NEVER_CONNECTED, coming, patience);
    const answer = await at.document(AbortSignal.timeout(ASK_LIMIT_MS)).catch(() => undefined);
    return answer?.notPaired ? show(UNKNOWN_DEVICE) : failed(NOT_LOADED, RELOAD);
  }
  if (start.kind === "app")
    return void opened.closed.then(({ code }) => {
      if (code !== QUITTING_CLOSE) at.reload();
    });
  at.connected();
  comeBack(
    {
      closed: opened.closed,
      close: () => opened.socket.close(),
      presence: (presence) => window.matter.presence(presence),
      frames: (heard) => {
        opened.socket.addEventListener("message", heard);
        return () => opened.socket.removeEventListener("message", heard);
      },
    },
    coming,
    patience,
  );
}
