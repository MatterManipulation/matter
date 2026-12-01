import type {
  webAnswerSchema,
  webCommandSchema,
  webDirectivesSchema,
  webDispatchSchema,
  webProfileSchema,
  webRequestSchema,
} from "./web-schema.ts";

/**
 * Web surfaces: pages a quark shows, which only Matter can host. Main makes
 * each surface's page in a sandboxed `<webview>` the quark's window draws
 * (`WebSurface`, `@matter/sdk/window`), in a session of the quark's own
 * profile, never Matter's, and holds its DevTools session. The quark drives
 * it with DevTools commands main sends for it (`dispatch`), and sets what
 * main applies as the page acts on its own (`configure`): where it may go,
 * what its popups do, what it may use. Every policy of a browser (who may
 * act, consent, what is shown to agents) is the quark's; Matter keeps the
 * page sandboxed, to web schemes, and its commands to their own page.
 *
 * Everything a page gives is the page's own words: data, never instructions.
 */

export const WEB_LIMITS = {
  /** Surfaces one installation holds at once. */
  surfaces: 64,
  /** Profiles one installation has a session for at once. */
  profiles: 32,
  /** A URL main checks. */
  urlChars: 8_192,
  /** A dispatched command's parameters, as JSON. */
  commandBytes: 1_048_576,
  /** A DevTools event forwarded to the quark, as JSON; a larger one comes as `dropped`. */
  eventBytes: 262_144,
  /** Sites one navigation permit or permission list names. */
  sites: 256,
  /** The longest side of a `capture`'s picture, in device pixels: a larger one is scaled to fit. */
  captureSide: 4_096,
  /** How long a `capture` waits for its picture before it fails. */
  captureMs: 5_000,
  /** How long a request of a page's waits for its answer before Matter refuses it. */
  requestMs: 120_000,
  /** Requests of one surface's page waiting at once; more are refused. */
  requestsWaiting: 8,
} as const;

/** A recording of a page (`Web.record`): its bounds, and how many of an
 * installation's pages record at once. */
export const WEB_RECORDING_LIMITS = {
  /** Its longest, and what a recording lasts when its quark names none. */
  ms: 60_000,
  /** Its largest file. */
  bytes: 50 * 1024 * 1024,
  /** Frames a second, at most. */
  fps: 30,
  /** Its frames fit this box, in device pixels. */
  width: 1_920,
  height: 1_080,
  /** Pages of one installation recording at once. */
  atOnce: 4,
} as const;

/** A recording its quark stopped: a WebM video of the page, no sound, in its
 * data folder under `web-recordings/`, the quark's from now on to move or delete. */
export interface WebRecording {
  readonly path: string;
  readonly bytes: number;
  readonly durationMs: number;
  readonly mimeType: "video/webm";
}

export type WebProfile = typeof webProfileSchema.Type;

/** A surface, as main minted it: opaque, and the window draws it by this. */
export const WEB_HANDLE_PATTERN = /^[0-9a-f]{32}$/;

export type { WebHandle } from "./web-schema.ts";

import type { WebHandle } from "./web-schema.ts";

/** The partition a surface's `<webview>` names: a placeholder main swaps for
 * its profile's own session before anything loads. */
export const webSurfacePartition = (handle: WebHandle) => `matter-web:${handle}`;

/** What a page may ask to use, which the quark answers (`WebRequestOfPage`). */
export const WEB_PERMISSIONS = [
  "camera",
  "microphone",
  "location",
  "clipboard-read",
  "clipboard-write",
  "pointer-lock",
] as const;

export type WebPermission = (typeof WEB_PERMISSIONS)[number];

export type WebCommand = typeof webCommandSchema.Type;

/** A `capture`'s answer: a PNG, in device pixels, at most
 * `WEB_LIMITS.captureSide` on its longer side. */
export interface WebCapture {
  data: string;
  width: number;
  height: number;
}

export type WebDispatch = typeof webDispatchSchema.Type;

export type WebDirectives = typeof webDirectivesSchema.Type;

/** What a page asks that Matter holds for the quark's answer, until the
 * surface's document changes, it closes or `deadline` passes (then it is
 * refused): to use something, an HTTP sign-in, or another app for a link
 * (mail, calls, maps, meetings, editors), which Matter opens on a yes. */
export type WebRequestOfPage = {
  id: string;
  handle: WebHandle;
  /** When Matter refuses it unanswered, as milliseconds since the epoch. */
  deadline: number;
} /** Every part it asks for at once (the camera and microphone, say): an answer allows all or none. */ & (
  | { kind: "permission"; permissions: WebPermission[]; site: string }
  | { kind: "sign-in"; url: string; realm: string }
  | { kind: "external-app"; url: string }
);

export type WebAnswer = typeof webAnswerSchema.Type;

/** A download a surface's page started: written where Matter stages it, in
 * the quark's data folder under `web-downloads/`, and placed by the quark. */
export interface WebDownload {
  id: string;
  handle: WebHandle;
  /** The name the page suggests, as it came: the quark makes it a file's. */
  name: string;
  url: string;
  mime: string;
  received: number;
  total: number;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  /** Whether input in the page started it (Chromium's user gesture). */
  gesture: boolean;
  /** Where it is staged, once completed: the quark moves or deletes it. */
  path?: string;
}

/** A surface as it stands, sent whole each time it changes: what only
 * Matter knows of it. The rest of a page (its URL, title, loading, history)
 * the quark reads through DevTools. */
export interface WebSurfaceState {
  handle: WebHandle;
  profile: WebProfile;
  /** Whether it has a page: from the first time a window draws it, until its
   * guest ends. */
  attached: boolean;
  /** Whether a place asks for its page (`WebSurface`), seen or out of sight, a
   * minimized window's too. With none the page rests: attached, its scripts
   * running, drawing nothing. */
  shown: boolean;
  /** Changes whenever what the surface shows or who holds it may have: a new
   * guest or document, a crash, or the person's own input in it.
   * A dispatch names the one it expects. */
  revision: string;
  /** The document it shows, opaquely: another for each document committed (a
   * reload too) and for a page made again, the same through a fragment or
   * history change within one. Absent while it has no page. */
  document?: string;
  /** The page's zoom, as a command or the person set it: 1 is 100%. */
  zoom: number;
  audible: boolean;
  /** Why its page's process stopped, until it loads again; `unreachable`:
   * Matter couldn't reach the page it was drawn with, which is let go. A
   * `WebSurface` drawn under a new `key` asks for a new one. */
  crashed?: string;
  find?: { text: string; active: number; matches: number };
  /** A recording of the page under way, since `startedAt` (ms since the epoch).
   * Matter shows it on the page for the person. */
  recording?: { id: string; startedAt: number };
}

/** The kinds of the person's input Matter counts, as Electron names them. */
export const WEB_INPUT_KINDS = [
  "mouseDown",
  "mouseWheel",
  "keyDown",
  "rawKeyDown",
  "char",
  "touchStart",
] as const;

export type WebInputKind = (typeof WEB_INPUT_KINDS)[number];

/** What was right-clicked in a page, as Electron says it, each string cut to
 * `WEB_LIMITS.urlChars` (a URL longer than that is left out, empty) and the
 * text to 300 characters, at most five suggestions: the quark's to make a
 * menu of. */
export interface WebContextMenu {
  linkURL: string;
  linkText: string;
  mediaType: string;
  srcURL: string;
  selectionText: string;
  isEditable: boolean;
  misspelledWord: string;
  dictionarySuggestions: string[];
  editFlags: {
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    canSelectAll: boolean;
    canUndo: boolean;
    canRedo: boolean;
  };
}

/** What happened to one of the quark's surfaces, in order. */
export type WebEvent =
  | { type: "state"; state: WebSurfaceState }
  /** A main-frame navigation starting, redirected, or committed (with the
   * document it made), as the page or a command set it going. */
  | {
      type: "navigation";
      handle: WebHandle;
      phase: "start" | "redirect" | "commit";
      url: string;
      document?: string;
    }
  /** A navigation, redirect or window Matter stopped: by its scheme, or as
   * the surface's `navigation` directive didn't let it go there. */
  | { type: "blocked"; handle: WebHandle; url: string; by: "scheme" | "directive" }
  /** The person's own input in the page, or on its `WebSurface` cover: the
   * revision moved on. `kind` and `from` say what Matter counted, as
   * Electron names the input, and `at` where a press in the page landed, in
   * the surface's box. */
  | {
      type: "input";
      handle: WebHandle;
      kind?: WebInputKind;
      from?: "page" | "cover";
      at?: { x: number; y: number };
    }
  /** A shortcut the quark declared (`shortcuts`), as the person pressed it
   * in the page, after the `input` event it is. */
  | {
      type: "shortcut";
      handle: WebHandle;
      key: string;
      meta: boolean;
      ctrl: boolean;
      alt: boolean;
      shift: boolean;
    }
  /** The person's right-click in the page, after the `input` event it is, for
   * the quark to show its menu: `at` where they pressed in the surface's own
   * box, as its `WebSurface` is drawn (none for a menu the keyboard opened),
   * and what was clicked (`WebContextMenu`). */
  | ({ type: "context-menu"; handle: WebHandle; at?: { x: number; y: number } } & WebContextMenu)
  /** A window the page opened, for the quark to open as a surface. */
  | { type: "popup"; handle: WebHandle; url: string; background: boolean }
  | { type: "request"; request: WebRequestOfPage }
  /** A request that ended unanswered: its document went, or its deadline passed. */
  | { type: "request-ended"; id: string }
  | { type: "download"; download: WebDownload }
  /** A DevTools event of the page's, for a domain the quark enabled. */
  | {
      type: "cdp";
      handle: WebHandle;
      method: string;
      params?: unknown;
      /** Larger than `WEB_LIMITS.eventBytes`: its params didn't come. */
      dropped?: true;
    }
  /** The page's inspector opened or closed, however it did: the person
   * opened it, or closed its window, or its quark closed it. The revision moves
   * on with each, so a command an agent prepared before isn't sent. */
  | { type: "devtools"; handle: WebHandle; open: boolean }
  /** A recording ended: its quark stopped it, it reached its limit (it waits,
   * whole, for `stop`), its page ended (its file is gone), or it failed. */
  | {
      type: "recording-ended";
      handle: WebHandle;
      id: string;
      reason: "stopped" | "limit" | "page-ended" | "failed";
    }
  | { type: "closed"; handle: WebHandle; reason: "closed" | "profile-cleared" | "stopping" };

export type WebRequest = typeof webRequestSchema.Type;
