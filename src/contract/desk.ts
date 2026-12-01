import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PALETTE_KEYS } from "../sdk/appearance.ts";
import { appearanceSchema, zoomLevelSchema } from "../sdk/appearance-schema.ts";
import { isMatterFailure, type MatterFailure, matterFailure } from "../sdk/coded-error.ts";
import { dictationKeySchema } from "../sdk/dictation-schema.ts";
import { windowRecordingSchema, windowRectSchema } from "../sdk/windows-schema.ts";
import { DownloadUntrusted, manifestSchema, releaseFileSchema } from "../updates/manifest.ts";
import {
  dictationEventSchema,
  fieldKindSchema,
  heardSchema,
  microphoneSchema,
  takeSchema,
  writeResultSchema,
} from "./desk-dictation.ts";
import {
  drawnPageSchema,
  PageStopped,
  PageTimedOut,
  pageUrlSchema,
  webDeskEventSchema,
  webInputs,
} from "./desk-web.ts";

/** A call the server makes of the desktop: its arguments' schema, what it
 * answers, and the coded failure it can give, or none. */
interface Call<
  Args extends Schema.Top = Schema.Top,
  Result extends Schema.Top = Schema.Top,
  Failure extends Schema.Top = Schema.Top,
> {
  readonly kind: "call";
  readonly args: Args;
  readonly result: Result;
  readonly failure: Failure;
}
/** What the desktop tells or asks the server: a call of the server's that
 * only a desk may make, its arguments' schema and what it answers. */
interface Event<Args extends Schema.Top = Schema.Top, Result extends Schema.Top = Schema.Top> {
  readonly kind: "event";
  readonly args: Args;
  readonly result: Result;
}

function call<const Args extends readonly Schema.Top[], Result extends Schema.Top>(
  args: Args,
  result: Result,
): Call<Schema.Tuple<Args>, Result, Schema.Never>;
function call<
  const Args extends readonly Schema.Top[],
  Result extends Schema.Top,
  Failure extends Schema.Top,
>(args: Args, result: Result, failure: Failure): Call<Schema.Tuple<Args>, Result, Failure>;
function call(args: readonly Schema.Top[], result: Schema.Top, failure: Schema.Top = Schema.Never) {
  return { kind: "call", args: Schema.Tuple(args), result, failure };
}
function event<const Args extends readonly Schema.Top[]>(
  args: Args,
): Event<Schema.Tuple<Args>, Schema.Void>;
function event<const Args extends readonly Schema.Top[], Result extends Schema.Top>(
  args: Args,
  result: Result,
): Event<Schema.Tuple<Args>, Result>;
function event(args: readonly Schema.Top[], result: Schema.Top = Schema.Void) {
  return { kind: "event", args: Schema.Tuple(args), result };
}

/** The system's chooser didn't open: on Linux, its desktop's chooser service
 * (the file-chooser portal) refused or isn't there. */
export class ChooserUnavailable extends matterFailure<ChooserUnavailable>()("CHOOSER_UNAVAILABLE", {
  message: "Matter couldn't open the file picker.",
  guidance: "Try again, or restart Matter if it still won't open.",
}) {}

/** A window's recording didn't start: its recorder, or the capture of
 * Matter's page, refused. */
export class WindowRecordingUnavailable extends matterFailure<WindowRecordingUnavailable>()(
  "WINDOW_RECORDING_UNAVAILABLE",
  { message: "The window's recording couldn't start." },
) {}
/** A window's recording ended with no file: past its size, or its encoder
 * or its write failed. */
export class WindowRecordingFailed extends matterFailure<WindowRecordingFailed>()(
  "WINDOW_RECORDING_FAILED",
  {
    fields: { why: Schema.Literals(["bytes", "encoder"]) },
    message: ({ why }) =>
      why === "bytes"
        ? "The recording grew past its size."
        : "The recording couldn't be encoded or saved.",
  },
) {}

/** Any of Matter's failures, as the shell met it: what a quark's web request
 * gives its quark, whole, whatever it is. */
const anyMatterFailure = Schema.declare(isMatterFailure);

/** A notification Matter posted, by the id it gave it. */
const noteId = Schema.String.check(Schema.isBetweenCodePoints(1, 64));
const path = Schema.String.check(Schema.isBetweenCodePoints(1, 4096));
const chooserTitle = Schema.optional(Schema.String);
const extensions = Schema.optional(Schema.Array(Schema.String));
/** What the system said went wrong, or none. */
const complaint = Schema.UndefinedOr(Schema.String);

/** The installer Install opens as Matter ends, with the size and sha256 it
 * must still have: the shell checks them itself once everything else has
 * stopped, right before it hands the file to the system. */
const handoffSchema = Schema.Struct({
  file: path,
  size: releaseFileSchema.fields.size,
  sha256: releaseFileSchema.fields.sha256,
});
export type Handoff = typeof handoffSchema.Type;

/** Whether Matter's window is on screen (shown, not minimized, its app not
 * hidden) and has the person's focus, as the desktop last said. */
const presenceSchema = Schema.Struct({ visible: Schema.Boolean, focused: Schema.Boolean });

/** A copy Matter's window saved into the person's Downloads folder: its name
 * there and its path, or the name it was given and that it failed
 * (`savePageDownloads`). */
const savedName = Schema.String.check(Schema.isBetweenCodePoints(1, 1024));
const pageSavedSchema = Schema.Union([
  Schema.Struct({ name: savedName, path }),
  Schema.Struct({
    name: Schema.String.check(Schema.isMaxCodePoints(1024)),
    failed: Schema.Literal(true),
  }),
]);

/** The look Matter's window is painted in: its theme's colours, the person's
 * density, and their zoom, which multiplies it. */
const windowLookSchema = Schema.Struct({
  palette: Schema.Struct({
    mode: Schema.Literals(["dark", "light"]),
    ...(Object.fromEntries(PALETTE_KEYS.map((key) => [key, Schema.String])) as {
      readonly [K in (typeof PALETTE_KEYS)[number]]: typeof Schema.String;
    }),
  }),
  density: appearanceSchema.fields.density,
  zoom: Schema.optional(zoomLevelSchema),
});
export type WindowLook = typeof windowLookSchema.Type;

/** An app document's token, as the server minted it. */
const appToken = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

/**
 * What the server asks of the desktop, the desk, and what the desk tells it:
 * the desk's contract, as `channels.ts` is the page's. Each call's arguments
 * and answer are data the door's codec carries, and a failure it gives is
 * coded; what the desktop tells is an event, a call only a desk may make of
 * the server. The desk services' types come from here (`DeskService`), so a
 * call this table doesn't hold doesn't compile. On the wire a call's path is
 * `service.member` and an event's its name (`deskEntries`).
 */
export const DESK = {
  calls: {
    /** The Dock, the system's notifications, and drawing the person to Matter's window. */
    attention: {
      badge: call([Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))], Schema.Void),
      /** Posts a notification under `id`; a click on it, or its close, is
       * an event by that id. The system may refuse it without a word, as
       * macOS does an app that isn't signed with an Apple certificate. */
      notify: call(
        [noteId, Schema.Struct({ title: Schema.String, body: Schema.String })],
        Schema.Void,
      ),
      /** Takes back the notification posted under `id`, if it is still up. */
      close: call([noteId], Schema.Void),
      /** Draws the person to Matter's window until they come to it, without a
       * banner, where the system can. */
      attend: call([], Schema.Void),
      /** Draws the person once, without a banner, where the system can. */
      nudge: call([], Schema.Void),
      /** Brings Matter's window to the front, restored and focused. */
      front: call([], Schema.Void),
    },
    /** The system's choosers, over Matter's window: what the person chose, or
     * none when they cancelled or no window is there to hold one. */
    chooser: {
      folder: call(
        [Schema.Struct({ title: chooserTitle, button: Schema.optional(Schema.String) })],
        Schema.UndefinedOr(path),
        ChooserUnavailable,
      ),
      file: call(
        [Schema.Struct({ title: chooserTitle, extensions })],
        Schema.UndefinedOr(path),
        ChooserUnavailable,
      ),
      saveAs: call(
        [
          Schema.Struct({
            title: chooserTitle,
            extensions,
            suggestedName: Schema.optional(Schema.String),
          }),
        ],
        Schema.UndefinedOr(path),
        ChooserUnavailable,
      ),
    },
    /** Files and links opened in the person's own apps. */
    open: {
      /** Opens a file in the person's app for it. */
      file: call([path], complaint),
      /** Shows a file in its folder, selected. */
      showInFolder: call([path], Schema.Void),
      /** Opens a link in the person's browser, or the system's app for it. */
      link: call([Schema.String], complaint),
    },
    /** Matter's window as the desktop draws it, and its page's storage. */
    window: {
      /** What is on screen of the window, or of one rectangle of its page, as
       * a PNG in base64; none while Matter isn't on screen. */
      capture: call([Schema.UndefinedOr(windowRectSchema)], Schema.UndefinedOr(Schema.String)),
      /** Starts recording one rectangle of the page, which follows `recordArea`;
       * one at a time, as the server asks. */
      record: call([windowRectSchema], Schema.Void, WindowRecordingUnavailable),
      /** Where the recorded rectangle is now. */
      recordArea: call([windowRectSchema], Schema.Void),
      /** Waits for the recording to end, by `stopRecording` or its bounds, and
       * answers its file in Matter's home; none when it was discarded. */
      recorded: call([], Schema.UndefinedOr(windowRecordingSchema), WindowRecordingFailed),
      /** Ends the recording: its file kept, or discarded, whether written or not. */
      stopRecording: call([Schema.Boolean], Schema.Void),
      /** What the page keeps in its storage, its drafts among it, written to disk now. */
      keepDrafts: call([], Schema.Void),
      /** Paints the window in a look: said at connect (`DESK_HELD`) and at
       * each change, and again by the shell as its page finishes loading. */
      paint: call([windowLookSchema], Schema.Void),
      /** The window's page connected and was sent its snapshot: this version
       * of Matter started well, which the loader marks. */
      startedWell: call([], Schema.Boolean),
      /** What frames under app document `token` may load: the origins it
       * declared. Matter's own frames may then load the document itself. The
       * server waits for it before it gives the page the document's address. */
      allowFrames: call([appToken, Schema.Array(Schema.String)], Schema.Void),
      /** The document closed: nothing loads in its frames any more. */
      forgetFrames: call([appToken], Schema.Void),
    },
    /** Matter's own update, as the app takes it. */
    update: {
      /** Matter quits and starts again, where the loader runs the newest
       * checked version it has. */
      restart: call([], Schema.Void),
      /** Matter quits, and the installer is opened as it ends, checked once more. */
      install: call([handoffSchema], Schema.Void),
      /** `latest.json`'s manifest once it checks with the release keys, which
       * only the loader holds; refused, UPDATE_UNTRUSTED, otherwise. */
      verify: call([Schema.String], manifestSchema, DownloadUntrusted),
    },
    /** Dictation's shell half: the key, the field and the microphone. */
    dictation: {
      /** Marks the focused field, where the key was last, for `take`: what it
       * is. A take the key didn't start (the mic) listens hands-free, so the
       * key's next press writes it. */
      mark: call([takeSchema, Schema.Boolean], fieldKindSchema),
      /** Writes text at the caret of the field `take` marked, once, if the page
       * still has the keyboard there. */
      write: call([takeSchema, heardSchema], writeResultSchema),
      /** `take`'s listening ended without the key: the key machine stops, and
       * the key's release, if it is down, is the take's. */
      ended: call([takeSchema], Schema.Void),
      /** The person's key, as last saved; none dictates until the server says. */
      keyChoice: call([dictationKeySchema], Schema.Void),
      microphone: call([], microphoneSchema),
      /** Asks the system for the microphone, where it asks: whether it was given. */
      askMicrophone: call([], Schema.Boolean),
      /** The message box's mic, pressed in Matter's window: dictation starts
       * or ends in the field the person is in. */
      toggle: call([], Schema.Void),
      /** Opens the system's microphone settings, where it has one place for them. */
      microphoneSettings: call([], Schema.Void),
    },
    /** The shell's web surfaces and agents' pages (`desk-web.ts`). */
    web: {
      /** A web request's answer is its op's, as the shell gives it, and a
       * failure is whichever of Matter's the shell met, for the quark whole. */
      request: call([webInputs.request], Schema.Unknown, anyMatterFailure),
      gone: call([webInputs.gone], Schema.Void),
      takeShortcuts: call([webInputs.takeShortcuts], Schema.Void),
      shown: call([webInputs.shown], Schema.Void),
      take: call([webInputs.take], Schema.Void),
      /** Its URL. */
      showPage: call([webInputs.showPage], pageUrlSchema),
      dropPage: call([webInputs.dropPage], Schema.Void),
      loopback: call([webInputs.loopback], Schema.Void),
      drawPage: call(
        [webInputs.drawPage],
        drawnPageSchema,
        Schema.Union([PageStopped, PageTimedOut]),
      ),
    },
  },
  events: {
    /** The person clicked a notification Matter posted, or it closed. */
    notification: event([
      Schema.Struct({ id: noteId, act: Schema.Literals(["clicked", "closed"]) }),
    ]),
    /** Matter's window was shown, hidden, minimized, restored, focused or
     * blurred, or its app hidden: its presence now. */
    presence: event([presenceSchema]),
    /** What dictation's key, or the message box's mic, did, in order. */
    dictation: event([dictationEventSchema]),
    /** What a web surface or an agent's page said, in the turn it happened. */
    web: event([webDeskEventSchema]),
    /** A copy Matter's window saved went into Downloads, or failed. */
    saved: event([pageSavedSchema]),
    /** Matter's window went full screen, or left it. */
    windowState: event([Schema.Struct({ fullScreen: Schema.Boolean })]),
    /** The person zoomed Matter's page from its menu: their zoom in Chromium's
     * levels (0 is actual size), kept beside density in `appearance.json`. */
    zoom: event([zoomLevelSchema]),
    /** A command of the dev script's, which the server acts on only in a
     * development run. */
    dev: event([Schema.Literals(["restart-quarks", "restart-agent"])]),
    /** The window's page asked for its ticket: the one-use ticket that opens
     * its connection, in place of the last. */
    ticket: event([], Schema.String),
  },
} as const satisfies {
  readonly calls: Record<string, Record<string, Call>>;
  readonly events: Record<string, Event>;
};

type Calls = typeof DESK.calls;
type Events = typeof DESK.events;

/** The calls that change what both sides hold: the look the window is
 * painted in and dictation's key. The desk's first frame holds each, as its
 * arguments now, and the desk answers them, in this order, before anything
 * else; each change after is the call itself. */
export const DESK_HELD = ["window.paint", "dictation.keyChoice"] as const;
type Held = (typeof DESK_HELD)[number];
type ArgsOf<P extends string> = P extends `${infer K extends keyof Calls}.${infer M}`
  ? M extends keyof Calls[K]
    ? Calls[K][M] extends Call<infer Args>
      ? Args["Type"]
      : never
    : never
  : never;
/** The desk's first frame: each held call's arguments now. */
export type DeskSnapshot = { readonly [P in Held]: ArgsOf<P> };

/** One call as its service member: an Effect when it takes nothing, a
 * function of its arguments otherwise, failing as the table says or `Gone`. */
type Member<C, Gone> =
  C extends Call<infer Args, infer Result, infer Failure>
    ? Args["Type"] extends readonly []
      ? Effect.Effect<Result["Type"], Failure["Type"] | Gone>
      : Args["Type"] extends infer Each extends readonly unknown[]
        ? (...args: Each) => Effect.Effect<Result["Type"], Failure["Type"] | Gone>
        : never
    : never;

/** A desk service, as its part of the table says: no member the table lacks.
 * Called over a socket, each member may also fail `Gone`: no desk answered. */
export type DeskService<K extends keyof Calls, Gone = never> = {
  readonly [M in keyof Calls[K]]: Member<Calls[K][M], Gone>;
};
/** Every desk service, by its name in the table: what a desk answers with. */
export type DeskServices = { readonly [K in keyof Calls]: DeskService<K> };

/** What the desktop tells or asks the server, each as the call that raises it. */
export type DeskRaise<E = never, R = never> = {
  readonly [K in keyof Events]: (
    ...args: Events[K]["args"]["Type"]
  ) => Effect.Effect<Events[K]["result"]["Type"], E, R>;
};
export type NotificationAct = Events["notification"]["args"]["Type"][0];

/** One of the table's calls or events, by its path on the wire. */
export type DeskEntry =
  | { readonly path: string; readonly kind: "call"; readonly entry: Call }
  | { readonly path: string; readonly kind: "event"; readonly entry: Event };

/** Every call and event of the table, by its path (`attention.notify`,
 * `notification`), for what checks or speaks the table whole. */
export const deskEntries = (): readonly DeskEntry[] => [
  ...Object.entries(DESK.calls).flatMap(([service, members]) =>
    Object.entries(members).map(([member, entry]: [string, Call]) => ({
      path: `${service}.${member}`,
      kind: "call" as const,
      entry,
    })),
  ),
  ...Object.entries(DESK.events).map(([name, entry]: [string, Event]) => ({
    path: name,
    kind: "event" as const,
    entry,
  })),
];

const byPath: ReadonlyMap<string, DeskEntry> = new Map(
  deskEntries().map((each) => [each.path, each]),
);
/** The table's call or event on `path`, or none. */
export const deskEntryAt = (path: string): DeskEntry | undefined => byPath.get(path);

/** A failure a desk gave, as the wire carries it (`failureOf`), as the call's
 * failure says: its class again, or the failure as it arrived where the call
 * gives any of Matter's; none when the call doesn't give it. */
export const deskFailure = (
  failure: Schema.Top,
  arrived: MatterFailure,
): Schema.Top["Type"] | undefined => {
  // A guard that narrows nothing: a class's `is` refuses what merely arrived.
  const given: (value: unknown) => boolean = Schema.is(failure);
  if (given(arrived)) return arrived;
  const decoded = Schema.decodeUnknownOption(Schema.toCodecJson(failure as Schema.Codec<unknown>))({
    ...arrived.detail,
    _tag: arrived.code,
  });
  return decoded._tag === "Some" ? decoded.value : undefined;
};
