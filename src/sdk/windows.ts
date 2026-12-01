import type { WindowFailure, WindowRect } from "./windows-schema.ts";

/** How the windows sit, as the person picks it in Matter's menu: the tilings and Floating. */
export const WINDOW_ARRANGEMENTS = [
  "tiles",
  "columns",
  "threeColumns",
  "grid",
  "floating",
] as const;

export type WindowArrangement = (typeof WINDOW_ARRANGEMENTS)[number];

/** Where a window goes, by name. Each layout interprets it in its own way,
 * but for `mini`: the one small window floating above the others in every
 * layout, which any other placement gives back to the layout. */
export const PLACEMENTS = ["left", "right", "top", "bottom", "maximized", "tiled", "mini"] as const;

export type Placement = (typeof PLACEMENTS)[number];

/** Matter's own windows, by ID, with what each is called: the person's, which
 * agents neither open nor close. */
export const MATTER_WINDOWS = {
  settings: "Settings",
  conversation: "Matter",
  marketplace: "Marketplace",
} as const;

export type MatterWindow = keyof typeof MATTER_WINDOWS;

export const isMatterWindow = (id: string): id is MatterWindow => Object.hasOwn(MATTER_WINDOWS, id);

/** The refusal for a quark with no window to open: not installed, off, or
 * without a UI. */
export const unknownQuark = (quark: string): WindowFailure =>
  windowFailure(
    "UNKNOWN_QUARK",
    `No quark ${quark} with a window is on.`,
    "Open one of the quarks matter_windows lists.",
  );

/** The refusal for one of Matter's own windows, naming it. */
export const notAllowed = (id: MatterWindow): WindowFailure =>
  windowFailure(
    "WINDOW_NOT_ALLOWED",
    `${MATTER_WINDOWS[id]} is the person's own window; agents can't open or close it.`,
  );

/** Matter's own switch (`Permissions.seeWindows`): on until the person turns
 * it off, unlike every other allowed action. */
export const SEE_WINDOWS = { title: "Let agents see Matter's windows", default: true } as const;

export type WindowCode = (typeof WINDOW_CODES)[number];

export const windowFailure = (
  code: WindowCode,
  message: string,
  guidance?: string,
): WindowFailure => ({ ok: false, code, message, ...(guidance ? { guidance } : {}) });

/** What the quark host asks main for, in main's own process; params are
 * checked against the view's schema before it is asked. */
export type WindowRequest =
  | { action: "list" }
  | {
      action: "open";
      quark: string;
      view?: string;
      params?: unknown;
      placement?: Placement;
      window?: string;
      /** The person asked, through the quark's own `open`: their focus moves
       * there, where an agent's open leaves it where they were. */
      focus?: true;
      /** Another computer's quark, by that computer's ID: its window opens
       * in this page, through the page's own connection to it, which checks
       * the quark, its view and its place. */
      computer?: string;
    }
  | { action: "close"; id: string }
  | { action: "screenshot"; id?: string }
  | { action: "read"; id: string }
  /** Starts recording a window, or stops its recording and answers its file
   * (`matter_record`): one window at a time across Matter. */
  | { action: "record"; id: string }
  | { action: "stopRecording"; id: string }
  /** Another computer's quark as this page holds it, by that computer's
   * ID: its title and its views, each with what its params take, which an
   * open of it is checked against before anything opens. */
  | { action: "views"; quark: string; computer: string };

/** What main asks the shell: the window requests, and for a screenshot to get
 * ready (and say where the window is), then to flash once it is taken. For a
 * recording: to bring its window to the front and mark it, saying where it
 * is (`mark`), to answer once it is elsewhere, gone from sight or stopped by
 * the person (`area`, given where it was last), and to unmark it. */
export type ShellRequest =
  | Exclude<WindowRequest, { action: "screenshot" | "record" | "stopRecording" }>
  | { action: "locate"; id?: string }
  | { action: "flash"; id?: string }
  | { action: "mark"; id: string }
  | { action: "area"; id: string; rect: WindowRect }
  | { action: "unmark" };

export type {
  AgentWindow,
  RecordingEnd,
  WindowAction,
  WindowAnswer,
  WindowFailure,
  WindowRecording,
  WindowRect,
  WindowReply,
} from "./windows-schema.ts";

/** The page's fragment for one load with no quark window open: Matter's trust
 * check takes a fragment as the same page, and refuses a query. */
export const WITHOUT_QUARK_WINDOWS = "#without-quark-windows";

export const WINDOW_CODES = [
  "UNKNOWN_QUARK",
  "NO_WINDOW",
  "UNKNOWN_VIEW",
  "INVALID_PARAMS",
  "UNKNOWN_WINDOW",
  "WINDOW_NOT_ALLOWED",
  "SCREENSHOT_DISABLED",
  "PAIRING_LINK_SHOWN",
  "MATTER_NOT_VISIBLE",
  "PLACEMENT_UNAVAILABLE",
  "RECORDING_BUSY",
  "NOT_RECORDING",
  "RECORDING_FAILED",
] as const;
