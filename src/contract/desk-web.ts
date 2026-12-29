// What passes between the server's side and the shell's web surfaces and
// agents' pages, all of it data: the values of their entries in the desk's
// table (`DESK.calls.web`, `DESK.events.web`). What lives in Electron's own
// turn (a `<webview>` attaching, a guest's key) the shell answers from what
// it holds and never asks across.
import * as Schema from "effect/Schema";
import { identitySchema } from "./quark-identity.ts";

/** The quark a run's web request is for, as the desk reads it. */
export type { QuarkIdentity } from "./quark-identity.ts";

import { appearanceSchema } from "../sdk/appearance-schema.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { pageInputSchema, pageThemeSchema } from "../sdk/pages-schema.ts";
import { shortcutKeysSchema } from "../sdk/preferences-schema.ts";
import { PAGE_SHORTCUTS_LIMIT } from "../sdk/shortcuts.ts";
import { WEB_INPUT_KINDS, type WebEvent } from "../sdk/web.ts";
import { webHandleSchema, webRequestSchema } from "../sdk/web-schema.ts";
import type { Heard } from "./channels.ts";

/** How long a hidden page has to load, lay out and be seen. */
export const DRAW_MS = 10_000;

/** A line a page wrote to its console. */
const consoleLineSchema = Schema.Struct({
  level: Schema.Literals(["info", "warning", "error", "debug"]),
  text: Schema.String,
});
export type ConsoleLine = typeof consoleLineSchema.Type;
/** What a page wrote to its console, as a draw and a failure of it carry it. */
const consoleFields = {
  console: Schema.Array(consoleLineSchema),
  more: Schema.optional(Schema.Number),
};
export class PageStopped extends matterFailure<PageStopped>()("PAGE_STOPPED", {
  fields: { reason: Schema.String, ...consoleFields },
  message: "The page stopped before it finished drawing.",
  agentGuidance: ({ reason }) =>
    `Look for a script that uses up memory or never yields, then check it again.\nThe page's process stopped (${reason}).`,
}) {}
export class PageTimedOut extends matterFailure<PageTimedOut>()("PAGE_TIMED_OUT", {
  fields: consoleFields,
  message: `The page didn't finish drawing within ${DRAW_MS / 1000} seconds.`,
  guidance:
    "Look for a script that never ends or waits for something that never comes, then check it again.",
}) {}
export type DrawFailed = PageStopped | PageTimedOut;

/** A page drawn off screen: its height in CSS pixels, its first console
 * lines (`more` counts the rest), and, when it was asked to be seen, a PNG of
 * its top, as base64. */
export const drawnPageSchema = Schema.Struct({
  height: Schema.Number,
  console: Schema.mutable(consoleFields.console),
  more: consoleFields.more,
  png: Schema.optional(Schema.String),
});
export type DrawnPage = typeof drawnPageSchema.Type;

/** An ID the server minted: a quark's run's, or a connection's. */
const minted = Schema.String.check(Schema.isBetweenCodePoints(1, 128));
/** The person's type and corners, which a page is served in. */
const pageLook = Schema.Struct({
  font: appearanceSchema.fields.font,
  shape: appearanceSchema.fields.shape,
});
export const pageUrlSchema = Schema.String.check(Schema.isBetweenCodePoints(1, 1024));

/** What each call the server makes of the shell takes. */
export const webInputs = {
  /** A quark's web request, for its run, named by an ID the server minted
   * for it, which the shell opens at its first: its twelve ops
   * (`WebRequest`). `person`: the call it came in was the person's own, as
   * the host stamped it. A run's requests reach the shell until the server
   * says it is gone. */
  request: Schema.Struct({
    run: minted,
    identity: identitySchema,
    request: webRequestSchema,
    person: Schema.Boolean,
  }),
  /** An owner is gone: a quark's run, whose surfaces close, or a connection,
   * whose shown pages are no longer served. */
  gone: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("run"), run: minted }),
    Schema.Struct({ kind: Schema.Literal("connection"), connection: minted }),
  ]),
  /** Matter's own shortcuts that work inside a page, as its page gives them. */
  takeShortcuts: Schema.Array(shortcutKeysSchema).check(Schema.isMaxLength(PAGE_SHORTCUTS_LIMIT)),
  /** Whether a place asks for a surface's page, as Matter's page says. */
  shown: Schema.Struct({ handle: webHandleSchema, shown: Schema.Boolean }),
  /** The person's input on a surface's cover, from Matter's page. */
  take: Schema.Struct({ handle: webHandleSchema, kind: Schema.Literals(WEB_INPUT_KINDS) }),
  /** An agent's page shown for the connection `asker`: served under a URL
   * of its own until it is dropped or `asker` is gone. */
  showPage: Schema.Struct({
    asker: minted,
    html: pageInputSchema.fields.html,
    theme: pageThemeSchema,
    look: pageLook,
  }),
  dropPage: pageUrlSchema,
  /** Computer `computer`'s views of its `localhost` go through the listener
   * at `port`, or with none, nowhere: their session reaches nothing. */
  loopback: Schema.Struct({
    computer: Schema.String.check(Schema.isUUID()),
    port: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))),
  }),
  /** A page drawn off screen as `showPage` serves it: its height and first
   * console lines, and when `seen`, a PNG of its top. */
  drawPage: Schema.Struct({
    html: pageInputSchema.fields.html,
    seen: Schema.Boolean,
    theme: pageThemeSchema,
    look: pageLook,
  }),
};

/** The pushes to Matter's window the shell says, from a surface or a page in it. */
const WINDOW_PUSHES = [
  "matter.web.onShortcut",
  "matter.web.onFocusBack",
  "matter.web.onRecording",
  "matter.pages.onHeight",
  "matter.pages.onWheel",
  "matter.pages.onEscape",
] as const;
type WindowPush = (typeof WINDOW_PUSHES)[number];

/** What the shell says happened: a quark run's surface's event, for that
 * run; or a push for Matter's window, as its connection hears it. */
export type WebDeskEvent =
  | { readonly type: "web"; readonly run: string; readonly event: WebEvent }
  | {
      readonly [P in WindowPush]: {
        readonly type: "window";
        readonly push: P;
        readonly args: Heard<P>;
      };
    }[WindowPush];

/** The shell's word for a payload's shape, as a push's is taken: a surface's
 * event and a window push's arguments have no schema. */
const told = <T>() => Schema.declare((_value: unknown): _value is T => true);

/** A said event: whose it is, and which push. Its envelope is checked; what
 * it carries is taken on the shell's word. */
export const webDeskEventSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("web"), run: minted, event: told<WebEvent>() }),
  Schema.Struct({
    type: Schema.Literal("window"),
    push: Schema.Literals(WINDOW_PUSHES),
    args: Schema.Array(Schema.Unknown),
  }),
]) as unknown as Schema.Codec<WebDeskEvent>;
