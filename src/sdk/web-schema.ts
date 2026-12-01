import * as Schema from "effect/Schema";
import { WEB_HANDLE_PATTERN, WEB_LIMITS, WEB_PERMISSIONS, WEB_RECORDING_LIMITS } from "./web.ts";

/**
 * Whose cookies and storage a surface uses: one of the quark's profiles, by
 * an ID it mints (a UUID) and never a label, its data kept on disk apart from
 * every other quark's and from Matter's until the quark clears it.
 */
export const webProfileSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  kind: Schema.Literal("persistent"),
});

export const webHandleSchema = Schema.String.check(Schema.isPattern(WEB_HANDLE_PATTERN));

/** A site, exactly: `scheme://host:port`, as main compares them. */
const site = Schema.String.check(Schema.isPattern(/^https?:\/\/[^/\s]{1,300}:[0-9]{1,5}$/));

/**
 * A command main sends to a surface's page for the quark: a DevTools command
 * of the page's own domains (Accessibility, DOM, DOMSnapshot, Runtime, Input,
 * Page, Network, Fetch, Emulation), never one that names another target,
 * session or browser context, sets where downloads go, or loads anything but
 * http, https or about:blank; or Electron's find-in-page, zoom, reload and
 * capture.
 */
export const webCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cdp"),
    method: Schema.String.check(Schema.isPattern(/^[A-Z][A-Za-z]{1,40}\.[a-z][A-Za-z]{1,60}$/)),
    params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  Schema.Struct({
    kind: Schema.Literal("find"),
    text: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(1_000)),
    forward: Schema.optional(Schema.Boolean),
    matchCase: Schema.optional(Schema.Boolean),
    /** The next match of the same text, rather than starting over. */
    next: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("stop-find"), keep: Schema.optional(Schema.Boolean) }),
  Schema.Struct({
    kind: Schema.Literal("zoom"),
    factor: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.25)).check(
      Schema.isLessThanOrEqualTo(5),
    ),
  }),
  /** Reloads the page; DevTools' own reload would end its `<webview>`'s guest. */
  Schema.Struct({ kind: Schema.Literal("reload") }),
  /** A picture of the page (`WebCapture`) as its window draws it, which needs
   * the window drawn (covered by other apps, it times out): of `rect`, in the
   * surface's box, or of the whole page, over `background` where the page draws none. */
  Schema.Struct({
    kind: Schema.Literal("capture"),
    rect: Schema.optional(
      Schema.Struct({
        x: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).check(
          Schema.isLessThanOrEqualTo(100_000),
        ),
        y: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).check(
          Schema.isLessThanOrEqualTo(100_000),
        ),
        width: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1)).check(
          Schema.isLessThanOrEqualTo(100_000),
        ),
        height: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1)).check(
          Schema.isLessThanOrEqualTo(100_000),
        ),
      }),
    ),
    background: Schema.optional(Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))),
  }),
]);

/**
 * A command for the surface as the quark last saw it: `expectedRevision` is
 * its `revision` then. Main sends it only if the surface still has that
 * revision and the call wasn't cancelled, checked right before it goes;
 * otherwise it refuses (`WEB_STALE_REVISION`, `ABORTED`) and nothing is sent.
 * One sent may have run even if its answer is lost.
 */
export const webDispatchSchema = Schema.Struct({
  expectedRevision: Schema.String.check(Schema.isMinCodePoints(1)).check(
    Schema.isMaxCodePoints(64),
  ),
  command: webCommandSchema,
});

/**
 * What main applies to a surface as its page acts on its own, where Electron
 * decides at once and can't wait for the quark; each field replaces what it
 * set before, and an absent one keeps it. Main still refuses what it always
 * refuses (other schemes, devices, client certificates, fullscreen).
 *
 * - `navigation`: where the page's main frame may go by itself, a redirect or
 *   a window it opens included: anywhere (the default) but the sites
 *   `except` names, or only to `sites`; one stopped comes as a `blocked` event.
 * - `popups`: what a window the page opens becomes: a `popup` event for the
 *   quark to open as a surface (`tab`, the default), or a hardened window of
 *   its own, one at a time, for sign-in flows that need their opener (`window`).
 * - `permissions`: what the page may use without asking, by site, as its
 *   checks read it; anything else it asks for comes as a `request`.
 * - `shortcuts`: the key combinations the quark takes from the page, as the
 *   person presses them: the page never sees one, and each comes as a
 *   `shortcut` event. Only with Cmd, Ctrl or Alt, or a function key, so no
 *   key typed into a page is ever the quark's; `key` is as the page's
 *   `KeyboardEvent.key` names it, matched without case.
 */
const SHORTCUT_HELD = ["meta", "ctrl", "alt"] as const;

const FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/;

export const webDirectivesSchema = Schema.Struct({
  navigation: Schema.optional(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("any"),
        except: Schema.optional(
          Schema.mutable(Schema.Array(site)).check(Schema.isMaxLength(WEB_LIMITS.sites)),
        ),
      }),
      Schema.Struct({
        kind: Schema.Literal("sites"),
        sites: Schema.mutable(Schema.Array(site)).check(Schema.isMaxLength(WEB_LIMITS.sites)),
      }),
    ]),
  ),
  popups: Schema.optional(Schema.Literals(["tab", "window"])),
  permissions: Schema.optional(
    Schema.mutable(
      Schema.Array(Schema.Struct({ site, permission: Schema.Literals(WEB_PERMISSIONS) })),
    ).check(Schema.isMaxLength(WEB_LIMITS.sites)),
  ),
  shortcuts: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          key: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(32)),
          meta: Schema.optional(Schema.Literal(true)),
          ctrl: Schema.optional(Schema.Literal(true)),
          alt: Schema.optional(Schema.Literal(true)),
          shift: Schema.optional(Schema.Literal(true)),
        }).check(
          Schema.makeFilter(
            (combination) =>
              SHORTCUT_HELD.some((held) => combination[held]) || FUNCTION_KEY.test(combination.key),
            {
              message: {
                message: "A shortcut holds Cmd, Ctrl or Alt, or is a function key.",
              }.message,
            },
          ),
        ),
      ),
    ).check(Schema.isMaxLength(32)),
  ),
});

/** The quark's answer to a page's request, as its kind takes it. */
export const webAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("permission"), allow: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("sign-in"),
    credentials: Schema.optional(
      Schema.Struct({
        user: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(1_000)),
        password: Schema.String.check(Schema.isMaxCodePoints(1_000)),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("external-app"), open: Schema.Boolean }),
]);

export const webRequestSchema = Schema.Union([
  Schema.Struct({ op: Schema.Literal("create"), profile: webProfileSchema }),
  Schema.Struct({ op: Schema.Literal("close"), handle: webHandleSchema }),
  Schema.Struct({ op: Schema.Literal("clear-profile"), profile: webProfileSchema }),
  Schema.Struct({
    op: Schema.Literal("dispatch"),
    handle: webHandleSchema,
    dispatch: webDispatchSchema,
  }),
  Schema.Struct({
    op: Schema.Literal("configure"),
    handle: webHandleSchema,
    directives: webDirectivesSchema,
  }),
  Schema.Struct({
    op: Schema.Literal("answer"),
    id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(64)),
    answer: webAnswerSchema,
  }),
  /** Starts recording the page, in the revision the quark expects. */
  Schema.Struct({
    op: Schema.Literal("record"),
    handle: webHandleSchema,
    expectedRevision: Schema.String.check(Schema.isMinCodePoints(1)).check(
      Schema.isMaxCodePoints(64),
    ),
    ms: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WEB_RECORDING_LIMITS.ms })),
    ),
    bytes: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WEB_RECORDING_LIMITS.bytes })),
    ),
    fps: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WEB_RECORDING_LIMITS.fps })),
    ),
  }),
  /** Ends a recording and hands its file to the quark. */
  Schema.Struct({ op: Schema.Literal("stop-recording"), id: Schema.String.check(Schema.isUUID()) }),
  /** Ends a recording and removes what it made. */
  Schema.Struct({
    op: Schema.Literal("discard-recording"),
    id: Schema.String.check(Schema.isUUID()),
  }),
  /** Opens or closes the page's inspector: opening only from the person's own
   * call, from the quark's window, in the revision they saw. */
  Schema.Struct({
    op: Schema.Literal("devtools"),
    handle: webHandleSchema,
    expectedRevision: Schema.String.check(Schema.isMinCodePoints(1)).check(
      Schema.isMaxCodePoints(64),
    ),
    open: Schema.Boolean,
  }),
  Schema.Struct({
    op: Schema.Literal("cancel-download"),
    id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(64)),
  }),
]);
export type WebHandle = typeof webHandleSchema.Type;
