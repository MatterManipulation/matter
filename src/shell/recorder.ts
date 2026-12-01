import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import { BrowserWindow, session, type WebContents, type WebFrameMain } from "electron";
import { type RecorderBounds, recorderScript } from "./web-recorder.ts";

/** The session recorders draw in: nothing loads in it but a recorder's own
 * document, and it grants only the capture of the frame it was given. */
const RECORDER_PARTITION = "matter-recorder";
/** How long a recorder has to start. */
const START_MS = 10_000;

/** A recorder that didn't start: its window, its document or its capture. */
export class RecorderUnavailable extends Data.TaggedError("RecorderUnavailable") {}
/** A recording that ended without a file: past its size, or its encoder's failure. */
class RecorderFailed extends Data.TaggedError("RecorderFailed")<{
  readonly why: "bytes" | "encoder";
}> {}

/** What a recorder made: its WebM bytes and how long it ran. */
interface Recorded {
  readonly bytes: Buffer;
  readonly durationMs: number;
}

/**
 * The hidden recorders of frames Matter shows, web pages' and Matter's own
 * page alike, and the one session they draw in, set up once for Matter's
 * process: Electron gives no way to remove a partition's handlers. A
 * recorder's capture is granted only for its own document's frame, video
 * alone, of the frame it was given, once.
 */
export class Recorders extends Context.Service<
  Recorders,
  {
    /** A hidden recorder of `source`, its document a file of its own; both
     * go with the scope it is asked in. */
    readonly recorderOf: (
      source: WebFrameMain,
    ) => Effect.Effect<WebContents, RecorderUnavailable, Scope.Scope>;
  }
>()("@matter/Recorders") {
  static readonly layer: Layer.Layer<Recorders> = Layer.effect(
    Recorders,
    Effect.gen(function* () {
      /** Each recorder's frame, and the frame it captures. */
      const sources = yield* Ref.make<ReadonlyMap<WebFrameMain, WebFrameMain>>(new Map());
      recorderSession(Effect.runSyncWith(yield* Effect.context<never>()), sources);
      return Recorders.of({ recorderOf: (source) => recorderFor(sources, source) });
    }),
  );
}

function recorderSession(
  now: <A>(effect: Effect.Effect<A>) => A,
  sources: Ref.Ref<ReadonlyMap<WebFrameMain, WebFrameMain>>,
) {
  const recorders = session.fromPartition(RECORDER_PARTITION);
  recorders.setPermissionRequestHandler((_contents, permission, allow) =>
    allow(permission === "display-capture"),
  );
  recorders.setPermissionCheckHandler(() => false);
  recorders.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !details.url.startsWith(pathToFileURL(tmpdir()).href) }),
  );
  recorders.setDisplayMediaRequestHandler(
    (request, callback) => {
      const source = request.frame && now(Ref.get(sources)).get(request.frame);
      // Refused with nothing: `{}` refuses too, but leaves Electron a rejection.
      if (!source || !request.videoRequested || request.audioRequested)
        return callback(null as unknown as Electron.Streams);
      // Once: a second request of the same recorder captures nothing.
      now(
        Ref.update(sources, (all) => {
          const rest = new Map(all);
          if (request.frame) rest.delete(request.frame);
          return rest;
        }),
      );
      callback({ video: source });
    },
    { useSystemPicker: false },
  );
}

const recorderFor = (
  sources: Ref.Ref<ReadonlyMap<WebFrameMain, WebFrameMain>>,
  source: WebFrameMain,
) =>
  Effect.gen(function* () {
    const folder = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => mkdtemp(join(tmpdir(), "matter-recorder-")),
        catch: () => new RecorderUnavailable(),
      }),
      (made) => Effect.ignore(Effect.tryPromise(() => rm(made, { recursive: true, force: true }))),
    );
    const document = join(folder, "recorder.html");
    yield* Effect.tryPromise({
      try: () =>
        writeFile(
          document,
          `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-eval'">`,
        ),
      catch: () => new RecorderUnavailable(),
    });
    const window = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new BrowserWindow({
            show: false,
            webPreferences: {
              partition: RECORDER_PARTITION,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              spellcheck: false,
              backgroundThrottling: false,
            },
          }),
      ),
      (made) => Effect.sync(() => made.destroy()),
    );
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    yield* Effect.acquireRelease(
      Ref.update(sources, (all) => new Map(all).set(window.webContents.mainFrame, source)),
      () =>
        Ref.update(sources, (all) => {
          const rest = new Map(all);
          rest.delete(window.webContents.mainFrame);
          return rest;
        }),
    );
    yield* Effect.tryPromise({
      try: () => window.loadFile(document),
      catch: () => new RecorderUnavailable(),
    });
    return window.webContents;
  });

/** Its encoder started within `START_MS`, on the Clock. */
export const startRecorder = (recorder: WebContents, bounds: RecorderBounds) =>
  Effect.tryPromise({
    try: () => recorder.executeJavaScript(recorderScript(bounds), true),
    catch: () => new RecorderUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: START_MS,
      orElse: () => Effect.fail(new RecorderUnavailable()),
    }),
  );

/** Asks its encoder to end; the answer is `recorded`'s. One already ended
 * changes nothing. */
export const stopRecorder = (recorder: WebContents) =>
  Effect.ignore(Effect.tryPromise(() => recorder.executeJavaScript("window.stopRecording(); 1")));

/** Waits for its encoder to end, by a stop or its own bounds, and answers
 * what it made, never more than `bytes`. */
export const recorded = (recorder: WebContents, bytes: number) =>
  Effect.gen(function* () {
    const result = yield* Effect.tryPromise({
      try: () =>
        recorder.executeJavaScript("window.recordingResult") as Promise<{
          data: ArrayBuffer;
          durationMs: number;
        }>,
      catch: (error) =>
        new RecorderFailed({
          why: error instanceof Error && error.message.includes("bytes") ? "bytes" : "encoder",
        }),
    });
    const made = Buffer.from(result.data);
    if (!made.length || made.length > bytes) return yield* new RecorderFailed({ why: "bytes" });
    return { bytes: made, durationMs: Math.max(0, result.durationMs) } satisfies Recorded;
  });

/** Writes a recording's bytes to `path`, a file only it makes. */
export const writeRecording = (path: string, bytes: Buffer) => {
  const write = <A>(step: () => Promise<A>) =>
    Effect.tryPromise({ try: step, catch: () => new RecorderFailed({ why: "encoder" }) });
  return Effect.acquireUseRelease(
    write(() => open(path, "wx")),
    (file) => write(() => file.writeFile(bytes)),
    (file) => write(() => file.close()).pipe(Effect.orDie),
  ).pipe(
    Effect.catchDefect((error) =>
      error instanceof RecorderFailed ? Effect.fail(error) : Effect.die(error),
    ),
  );
};
