import * as Schema from "effect/Schema";
import { stripObject } from "./build/strip-object.ts";
import { codedFailureSchema } from "./problems-schema.ts";
import { PLACEMENTS, type ShellRequest, WINDOW_CODES, type WindowRequest } from "./windows.ts";

const placement = Schema.Literals(PLACEMENTS);

const agentWindow = stripObject(
  Schema.Struct({
    id: Schema.String,
    quark: Schema.NullOr(Schema.String),
    title: Schema.String,
    view: Schema.NullOr(Schema.String),
    params: Schema.Unknown,
    placement,
    focused: Schema.Boolean,
    minimized: Schema.Boolean,
    /** False while it is minimized, behind another window's tab, or under the first open. */
    onScreen: Schema.Boolean,
    /** Why it shows nothing of its quark, when it can't: its UI failed or its quark isn't running. */
    unavailable: Schema.optional(Schema.String),
    /** The computer it is on, by name, where that isn't this one: its quark's
     * things live there, and this computer's tools of that quark don't reach them. */
    computer: Schema.optional(Schema.String),
  }),
);
/** One window as agents see it. `view` and `params` are null while it has no place. */
export type AgentWindow = typeof agentWindow.Type;

export const windowRectSchema = stripObject(
  Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
  }),
);
/** A window's rectangle in the page's CSS pixels. */
export type WindowRect = typeof windowRectSchema.Type;

export const windowRecordingSchema = Schema.Struct({
  path: Schema.String,
  durationMs: Schema.Finite,
  bytes: Schema.Finite,
});
/** A window's recording as the desktop made it: a WebM video with no sound,
 * in Matter's home (`src/home/window-recordings.ts`), its length in
 * milliseconds and its size in bytes. */
export type WindowRecording = typeof windowRecordingSchema.Type;

const recordingEnd = Schema.Literals(["limit", "hidden", "person"]);
/** What ended a recording before its agent stopped it: its time or size
 * (`limit`), its window minimized or behind another's tab (`hidden`), or
 * the person's Stop. */
export type RecordingEnd = typeof recordingEnd.Type;

/** What the shell answers each request with when it does what was asked:
 * each exactly, so one that leaves out what its request is for is refused. */
const windowAnswers = {
  list: Schema.Struct({
    ok: Schema.Literal(true),
    windows: Schema.mutable(Schema.Array(agentWindow)),
    layout: stripObject(
      Schema.Struct({ name: Schema.String, placements: Schema.mutable(Schema.Array(placement)) }),
    ),
  }),
  open: Schema.Struct({ ok: Schema.Literal(true), window: agentWindow }),
  close: Schema.Struct({ ok: Schema.Literal(true) }),
  /** Where the window is; none for all of Matter. */
  locate: Schema.Struct({ ok: Schema.Literal(true), rect: Schema.optional(windowRectSchema) }),
  flash: Schema.Struct({ ok: Schema.Literal(true) }),
  /** A base64 PNG. */
  screenshot: Schema.Struct({ ok: Schema.Literal(true), png: Schema.String }),
  /** Recording: started; stopped, with its file and, when something else
   * ended it first, what did. */
  record: Schema.Struct({ ok: Schema.Literal(true) }),
  stopRecording: Schema.Struct({
    ok: Schema.Literal(true),
    recording: Schema.Struct({
      ...windowRecordingSchema.fields,
      ended: Schema.optional(recordingEnd),
    }),
  }),
  /** The recorded window brought forward and marked, and where it is now. */
  mark: Schema.Struct({ ok: Schema.Literal(true), rect: windowRectSchema }),
  /** Where it is now, or why it is seen no more. */
  area: Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), rect: windowRectSchema }),
    Schema.Struct({ ok: Schema.Literal(true), ended: Schema.Literals(["hidden", "stopped"]) }),
  ]),
  unmark: Schema.Struct({ ok: Schema.Literal(true) }),
  /** One line per part of a window, `windowOutline`'s. */
  read: Schema.Struct({ ok: Schema.Literal(true), outline: Schema.String }),
  /** A quark's views, each with its params as JSON Schema. */
  views: Schema.Struct({
    ok: Schema.Literal(true),
    title: Schema.String,
    views: Schema.Record(
      Schema.String,
      stripObject(Schema.Struct({ title: Schema.String, params: Schema.Json })),
    ),
  }),
} satisfies Record<ShellRequest["action"] | WindowRequest["action"], Schema.Constraint>;

const windowFailureSchema = stripObject(
  Schema.Struct({
    ...codedFailureSchema.from.schema.fields,
    code: Schema.Literals(WINDOW_CODES),
  }),
);
/** A refusal from the shell, with one of its codes. */
export type WindowFailure = typeof windowFailureSchema.Type;

/** A reply as it crosses from the shell: any request's answer, or a refusal. */
export const windowReplySchema = Schema.Union([
  windowAnswers.list,
  windowAnswers.open,
  windowAnswers.locate,
  windowAnswers.screenshot,
  windowAnswers.read,
  windowAnswers.views,
  windowAnswers.stopRecording,
  windowAnswers.area.members[1],
  windowFailureSchema,
]);
export type WindowReply = typeof windowReplySchema.Type;

/** The answer to `action`, exactly; one that isn't is unexpected. */
export function windowAnswer<Action extends WindowAction>(
  action: Action,
  answer: WindowAnswer,
): WindowAnswer<Action> {
  return Schema.decodeUnknownSync(windowAnswers[action] as Schema.Codec<WindowAnswer>, {
    onExcessProperty: "error",
  })(answer) as WindowAnswer<Action>;
}

export type WindowAction = keyof typeof windowAnswers;
export type WindowAnswer<Action extends WindowAction = WindowAction> =
  (typeof windowAnswers)[Action]["Type"];
