import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { WebContents } from "electron";
import type { QuarkIdentity } from "../contract/desk-web.ts";
import { quarkDataDir } from "../quark-host/data-folder.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { WEB_RECORDING_LIMITS, type WebRecording } from "../sdk/web.ts";
import { Recorders, recorded, startRecorder, stopRecorder, writeRecording } from "./recorder.ts";
import { WebNotShown, WebStaleRevision } from "./web-commands.ts";
import type { World } from "./web-guard.ts";
import { liveGuest, type Surface, tell, update } from "./web-surface.ts";

/** Where a quark's recordings are made, in its data folder. */
const RECORDINGS = "web-recordings";

class WebRecordingBusy extends matterFailure<WebRecordingBusy>()("WEB_RECORDING_BUSY", {
  fields: { which: Schema.Literals(["page", "quark"]) },
  message: ({ which }) =>
    which === "page"
      ? "This page is recording already."
      : `At most ${WEB_RECORDING_LIMITS.atOnce} pages record at once.`,
  guidance: ({ which }) =>
    which === "page" ? "Stop that recording first." : "Stop one of them first.",
}) {}
class WebRecordingHidden extends matterFailure<WebRecordingHidden>()("WEB_RECORDING_HIDDEN", {
  message: "Matter isn't on screen, so the page can't be recorded.",
  guidance: "Bring Matter on screen, then record again.",
}) {}
class WebRecordingUnavailable extends matterFailure<WebRecordingUnavailable>()(
  "WEB_RECORDING_UNAVAILABLE",
  { message: "The page's recording couldn't start." },
) {}
class WebRecordingFailed extends matterFailure<WebRecordingFailed>()("WEB_RECORDING_FAILED", {
  fields: { why: Schema.Literals(["bytes", "encoder", "page-ended"]) },
  message: ({ why }) =>
    why === "bytes"
      ? "The recording grew past its size."
      : why === "page-ended"
        ? "The recording's page ended."
        : "The recording couldn't be encoded.",
}) {}
class WebRecordingGone extends matterFailure<WebRecordingGone>()("WEB_RECORDING_GONE", {
  message: "That recording isn't there any more.",
}) {}

type Reason = "stopped" | "limit" | "page-ended" | "failed";

/** One recording of a page, for as long as its scope: inside its guest's, so
 * the page closing, its guest going or its quark's process ending ends it. */
interface Recording {
  readonly id: string;
  readonly surface: Surface;
  readonly scope: Scope.Closeable;
  readonly recorder: WebContents;
  /** Its file, once the encoder ended. */
  readonly made: Deferred.Deferred<WebRecording, WebRecordingFailed>;
  /** How it ended, told as its scope closes. */
  readonly reason: Ref.Ref<Reason>;
  /** Its quark took its file: Matter removes it no longer. */
  readonly taken: Ref.Ref<boolean>;
  /** Its end, told once: when its encoder ended, or as its scope closes. */
  readonly over: Effect.Effect<void>;
}

export interface RecordOptions {
  readonly expectedRevision: string;
  readonly ms?: number | undefined;
  readonly bytes?: number | undefined;
  readonly fps?: number | undefined;
}

/** The recordings of every quark's pages, and the session they are made in. */
export const makeRecordings = (world: World, home: string) =>
  Effect.gen(function* () {
    const recordings = yield* Ref.make<ReadonlyMap<string, Recording>>(new Map());
    const recorders = yield* Recorders;
    const own = (identity: QuarkIdentity, id: string) =>
      Effect.flatMap(Ref.get(recordings), (all) => {
        const found = all.get(id);
        return found && found.surface.run.identity.installation === identity.installation
          ? Effect.succeed(found)
          : Effect.fail(new WebRecordingGone());
      });
    return {
      record: (surface: Surface, options: RecordOptions) =>
        recording(world, home, recordings, recorders, surface, options),
      stop: Effect.fn("WebRecordings.stop")(function* (identity: QuarkIdentity, id: string) {
        const found = yield* own(identity, id);
        return yield* stopping(found);
      }),
      discard: Effect.fn("WebRecordings.discard")(function* (identity: QuarkIdentity, id: string) {
        const found = (yield* Ref.get(recordings)).get(id);
        if (found?.surface.run.identity.installation !== identity.installation) return undefined;
        yield* Ref.set(found.reason, "stopped");
        yield* Scope.close(found.scope, Exit.void);
        return undefined;
      }),
    };
  });

export type Recordings = Effect.Success<ReturnType<typeof makeRecordings>>;

/** What a recording may be asked of, before anything starts. */
const checked = (
  world: World,
  recordings: Ref.Ref<ReadonlyMap<string, Recording>>,
  surface: Surface,
  expectedRevision: string,
) =>
  Effect.gen(function* () {
    const state = yield* Ref.get(surface.state);
    const guest = liveGuest(state);
    if (!guest) return yield* new WebNotShown();
    if (expectedRevision !== `${state.revision}`)
      return yield* new WebStaleRevision({ revision: `${state.revision}` });
    if (!world.window.onScreen()) return yield* new WebRecordingHidden();
    const all = [...(yield* Ref.get(recordings)).values()];
    if (all.some((each) => each.surface === surface))
      return yield* new WebRecordingBusy({ which: "page" });
    const theirs = all.filter(
      (each) => each.surface.run.identity.installation === surface.run.identity.installation,
    );
    if (theirs.length >= WEB_RECORDING_LIMITS.atOnce)
      return yield* new WebRecordingBusy({ which: "quark" });
    return guest;
  });

/** Starts recording a page, in a scope inside its guest's. */
const recording = Effect.fn("WebRecordings.record")(function* (
  world: World,
  home: string,
  recordings: Ref.Ref<ReadonlyMap<string, Recording>>,
  recorders: Recorders["Service"],
  surface: Surface,
  options: RecordOptions,
) {
  const guest = yield* checked(world, recordings, surface, options.expectedRevision);
  const id = randomUUID();
  const folder = join(quarkDataDir(home, surface.run.identity.id), RECORDINGS);
  const path = join(folder, `${id}.webm`);
  const scope = yield* Scope.fork(guest.scope);
  const reason = yield* Ref.make<Reason>("page-ended");
  const taken = yield* Ref.make(false);
  const over = yield* Effect.cached(endedFor(world, surface, id, reason));
  // Added first, so it runs last: what it made goes unless its quark took it,
  // and its quark and the person hear it ended, if they haven't.
  yield* Scope.addFinalizer(
    scope,
    Effect.gen(function* () {
      yield* Ref.update(recordings, (all) => {
        const rest = new Map(all);
        rest.delete(id);
        return rest;
      });
      if (!(yield* Ref.get(taken)))
        yield* Effect.ignore(Effect.tryPromise(() => rm(path, { force: true })));
      yield* over;
    }),
  );
  const started = yield* Effect.exit(
    Scope.provide(scope)(
      Effect.gen(function* () {
        yield* Effect.try({
          try: () => mkdirSync(folder, { recursive: true }),
          catch: () => new WebRecordingUnavailable(),
        });
        const recorder = yield* Effect.mapError(
          recorders.recorderOf(guest.contents.mainFrame),
          () => new WebRecordingUnavailable(),
        );
        const startedAt = yield* Clock.currentTimeMillis;
        const made = yield* Deferred.make<WebRecording, WebRecordingFailed>();
        const record: Recording = { id, surface, scope, recorder, made, reason, taken, over };
        yield* Ref.update(recordings, (all) => new Map(all).set(id, record));
        yield* Effect.mapError(
          startRecorder(recorder, boundsOf(options)),
          () => new WebRecordingUnavailable(),
        );
        // A new document in the page ends it: its frame is another.
        yield* endsWithDocument(world, record, guest.contents);
        yield* Effect.forkIn(finishing(record, path, options), scope);
        yield* update(surface, (now) => ({ ...now, recording: { id, startedAt } }));
        world.said({
          type: "window",
          push: "matter.web.onRecording",
          args: [surface.handle, true],
        });
        return { id };
      }),
    ),
  );
  if (Exit.isSuccess(started)) return started.value;
  yield* Ref.set(reason, "failed");
  yield* Scope.close(scope, Exit.void);
  return yield* started;
});

/** The recording's end, however it came: the page stops saying it records,
 * and its quark hears why. */
const endedFor = (world: World, surface: Surface, id: string, reason: Ref.Ref<Reason>) =>
  Effect.gen(function* () {
    yield* update(surface, ({ recording: _, ...now }) => now);
    world.said({ type: "window", push: "matter.web.onRecording", args: [surface.handle, false] });
    yield* tell(surface, {
      type: "recording-ended",
      handle: surface.handle,
      id,
      reason: yield* Ref.get(reason),
    });
  });

const boundsOf = ({ ms, bytes, fps }: RecordOptions) => ({
  ms: ms ?? WEB_RECORDING_LIMITS.ms,
  bytes: bytes ?? WEB_RECORDING_LIMITS.bytes,
  fps: fps ?? WEB_RECORDING_LIMITS.fps,
  width: WEB_RECORDING_LIMITS.width,
  height: WEB_RECORDING_LIMITS.height,
});

/** The recording's page going to another document ends it, as its page ended. */
const endsWithDocument = (world: World, record: Recording, guest: WebContents) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const moved = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (details.isMainFrame && !details.isSameDocument)
          world.start(Scope.close(record.scope, Exit.void));
      };
      guest.on("did-start-navigation", moved);
      return moved;
    }),
    (moved) =>
      Effect.sync(() => {
        if (!guest.isDestroyed()) guest.removeListener("did-start-navigation", moved);
      }),
  );

/** Waits for the encoder to end, by its quark's stop or its own limit, and
 * writes the file it made, which only this recording makes. */
const finishing = (record: Recording, path: string, options: RecordOptions) =>
  Effect.gen(function* () {
    const bounds = boundsOf(options);
    const made = yield* recorded(record.recorder, bounds.bytes);
    yield* writeRecording(path, made.bytes);
    // Ended by itself, at its limit, unless its quark stopped it.
    yield* Ref.update(record.reason, (now) => (now === "stopped" ? now : "limit"));
    const recording: WebRecording = {
      path,
      bytes: made.bytes.length,
      durationMs: Math.min(made.durationMs, bounds.ms),
      mimeType: "video/webm",
    };
    return recording;
  }).pipe(
    Effect.mapError(({ why }) => new WebRecordingFailed({ why })),
    Effect.exit,
    Effect.flatMap((exit) =>
      Exit.isSuccess(exit)
        ? Deferred.succeed(record.made, exit.value)
        : Ref.set(record.reason, "failed").pipe(Effect.andThen(Deferred.done(record.made, exit))),
    ),
    // Its encoder ended: the page records no longer, though its file waits.
    Effect.andThen(record.over),
  );

/** Its quark stops it: the encoder ends, its file is the quark's, and the
 * recording's scope closes. */
const stopping = (record: Recording) =>
  Effect.gen(function* () {
    if (!(yield* Deferred.isDone(record.made))) {
      yield* Ref.set(record.reason, "stopped");
      yield* stopRecorder(record.recorder);
    }
    const made = yield* Effect.exit(Deferred.await(record.made));
    if (Exit.isSuccess(made)) yield* Ref.set(record.taken, true);
    yield* Scope.close(record.scope, Exit.void);
    return yield* made;
  });
