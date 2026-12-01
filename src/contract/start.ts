// How Matter's page starts on the door, read by the page's first chunk, which
// may import no package: this file imports nothing but a type and the plain
// pages' words.

import type { Served } from "../sdk/desktop.ts";
import { DEVICES_PLACE } from "./plain-page.ts";

/** The one IPC the window keeps: its preload asks main for the page's ticket
 * once, as it loads, without waiting on main, and main answers only Matter's
 * own page in the main frame. */
export const TICKET_CHANNEL = "matter:ticket";

/** What main answers the preload: the door's socket, the one-use ticket that
 * opens the window's connection on it, and the window's state now, which is
 * the device's own. None for a sender main doesn't trust. */
export interface Ticketed {
  readonly door: string;
  readonly ticket: string;
  readonly windowState: { fullScreen: boolean };
}

/** Where the app serves them: an origin of its own scheme for each, as its
 * scheme handler answers them (`APP_ORIGINS`, `src/contract/page-files.ts`). */
export const APP_SERVED: Served = { files: "app://files", apps: "app://mcp-apps" };

/** What the page knows of where it runs, however it started: the device's
 * system, as Node's `process.platform` names it (the command key's), a
 * dropped file's path on it, if it has one, and where it reaches what
 * Matter serves. */
interface Device {
  readonly platform: NodeJS.Platform;
  readonly pathOf: (file: File) => string | null;
  readonly served: Served;
}

/** What the preload hands Matter's page in the app, as one promise: main's
 * answer, the preload's build, and what only the device knows. */
export interface AppStart extends Ticketed, Device {
  readonly kind: "app";
  readonly preload: string;
}

/** What a page with no preload, loaded over HTTP, starts with on its own
 * (`browserStart`): the door at its own origin, with no ticket. */
export interface BrowserStart extends Device {
  readonly kind: "browser";
  readonly door: string;
  readonly windowState: { fullScreen: false };
}

/** How Matter's page starts: in the app, from its preload; in a browser,
 * on its own. */
export type Start = AppStart | BrowserStart;

declare global {
  interface Window {
    /** What the preload will hand Matter's page; none when main gave no
     * ticket. Absent with no preload, as in a browser. */
    matterStart?: Promise<AppStart | null>;
  }
}

/** The system a browser runs on, as Node names it, from `navigator.platform`:
 * which key is its command key. */
const browserPlatform = (said: string): NodeJS.Platform =>
  /^(Mac|iPhone|iPad|iPod)/.test(said) ? "darwin" : /^Win/.test(said) ? "win32" : "linux";

/** The start of a page loaded from `page` (an `http:` or `https:` address)
 * with no preload, in a browser whose `navigator.platform` is `platform`:
 * its socket at its own origin, files and app documents under paths of
 * its own origin, and no path for a dropped file. */
export const browserStart = (page: URL, platform: string): BrowserStart => ({
  kind: "browser",
  door: `${page.protocol === "https:" ? "wss:" : "ws:"}//${page.host}/`,
  windowState: { fullScreen: false },
  platform: browserPlatform(platform),
  pathOf: () => null,
  served: { files: `${page.origin}/files`, apps: `${page.origin}/mcp-apps` },
});

/** The close code for a page of another build than main's, or a preload's:
 * the page says so in today's words and stays (`BUILD_MISMATCH`); a page
 * with no preload first loads its document again, once. */
export const BUILD_CLOSE = 4001;
/** The close code for a connection Matter ends as it quits: WebSocket's own
 * "going away". The app's page doesn't reload into a Matter that is going;
 * a page with no preload waits for Matter to come back. */
export const QUITTING_CLOSE = 1001;
/** The close code for a connection of a device that was unpaired: its page
 * says so (`UNPAIRED`) and doesn't try again. */
export const UNPAIRED_CLOSE = 4003;

/** The path the server calls Matter's window by (`Connection.ask`) with an
 * agent's window request, which only the window's connection is asked; its
 * page answers it as drawn (`answerWindows`). */
export const WINDOW_REQUEST = "windows.request";

/** How often a page says it is there while it shows, at the longest: each
 * time is also its probe of the socket, which a sleeping phone can lose
 * without a close, and the server's sign that it is alive (`SILENT_MS`,
 * `src/door/socket.ts`). A computer away from loopback is checked more
 * often (`patienceAt`, `src/renderer/come-back.ts`). */
export const PRESENCE_PACE_MS = 20_000;

/** What a page of another build reads: Matter changed under it. */
export const BUILD_MISMATCH = {
  code: "MATTER_BUILD_MISMATCH",
  message: "Matter was updated while it ran",
  guidance: "Restart Matter.",
};

/** What the page of a device that was unpaired reads, by its close alone. */
export const UNPAIRED = {
  code: "MATTER_DEVICE_UNPAIRED",
  message: "This device was unpaired",
  guidance: `To use Matter here again, pair it in ${DEVICES_PLACE}.`,
};

/** What a page coming back reads when Matter answers its document with a
 * 404: no device of Matter's is this browser's, whatever the reason (it was
 * unpaired while away, or Matter can't read its devices). */
export const UNKNOWN_DEVICE = {
  code: "MATTER_DEVICE_UNKNOWN",
  message: "This device isn't paired with Matter",
  guidance: `Pair it in ${DEVICES_PLACE}.`,
};

/** The door's address for this page: its build, which main compares with
 * its own, and in the app its ticket and its preload's build. The ticket is
 * spent by the upgrade it rides. */
export const doorAddress = (start: Start, build: string) => {
  const url = new URL(start.door);
  url.search = new URLSearchParams(
    start.kind === "app"
      ? { ticket: start.ticket, renderer: build, preload: start.preload }
      : { renderer: build },
  ).toString();
  return url.href;
};

/** How a socket closed. */
export interface Closed {
  readonly code: number;
  readonly reason: string;
}

/** A socket opened before what reads its frames has loaded. */
export interface HeldSocket {
  readonly socket: WebSocket;
  /** How it closed, once it has. */
  readonly closed: Promise<Closed>;
  /** Hands `receive` every message, in order: those held until now first. */
  readonly receive: (receive: (data: unknown) => void) => void;
}

/** Opens a socket to `url` and holds what it receives until its reader
 * takes it, so nothing the server sends first is lost while that loads. */
export function holdSocket(url: string): HeldSocket {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const held: unknown[] = [];
  let deliver: (data: unknown) => void = (data) => held.push(data);
  socket.addEventListener("message", ({ data }) => deliver(data));
  const closed = new Promise<Closed>((resolve) =>
    socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), {
      once: true,
    }),
  );
  return {
    socket,
    closed,
    receive: (receive) => {
      deliver = receive;
      for (const data of held.splice(0)) receive(data);
    },
  };
}
