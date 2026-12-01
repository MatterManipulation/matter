import { mkdir, rm } from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type { BrowserWindow, WebContents } from "electron";
import {
  type DeskService,
  WindowRecordingFailed,
  WindowRecordingUnavailable,
} from "../contract/desk.ts";
import { keepNewest, windowRecordingPath, windowRecordingsOf } from "../home/window-recordings.ts";
import { WEB_RECORDING_LIMITS } from "../sdk/web.ts";
import type { WindowRecording, WindowRect } from "../sdk/windows.ts";
import { MainWindow } from "./main-window.ts";
import { Recorders, recorded, startRecorder, stopRecorder, writeRecording } from "./recorder.ts";
import type { Area } from "./web-recorder.ts";

/** A window's rectangle, in the page's CSS pixels, as a part of Matter's
 * frame: zoomed as the page is, over the window's content
 * size, so the recorder finds it whatever pixels its capture comes at. */
export const areaOf = (
  rect: WindowRect,
  zoom: number,
  content: { readonly width: number; readonly height: number },
): Area => ({
  x: (rect.x * zoom) / content.width,
  y: (rect.y * zoom) / content.height,
  width: (rect.width * zoom) / content.width,
  height: (rect.height * zoom) / content.height,
});

/** A window's rectangle as a part of `frame` now. */
const areaIn = (frame: BrowserWindow, rect: WindowRect) => {
  const [width = 1, height = 1] = frame.getContentSize();
  return areaOf(rect, frame.webContents.getZoomFactor(), { width, height });
};
/** What tells a recorder where its window is now in `frame`. */
const areaScript = (frame: BrowserWindow, rect: WindowRect) =>
  `window.setArea(${JSON.stringify(areaIn(frame, rect))}); 1`;

/** One recording of a rectangle of Matter's page, for as long as its scope. */
interface Recording {
  readonly scope: Scope.Closeable;
  readonly recorder: WebContents;
  readonly frame: BrowserWindow;
  /** Where its rectangle is now, in the page's CSS pixels. */
  readonly rect: Ref.Ref<WindowRect>;
  /** Whether its file is kept, until its encoder ends; a discard after that removes it. */
  readonly keep: Ref.Ref<boolean>;
  /** Its file, once written, or none, discarded. */
  readonly made: Deferred.Deferred<WindowRecording | undefined, WindowRecordingFailed>;
}

/**
 * The desktop's half of recording one of Matter's windows: the shared
 * recorder pointed at Matter's own page, cropped to the window's rectangle
 * as the server says it moves, into a video whose size its first rectangle
 * sets, within web recording's bounds (`WEB_RECORDING_LIMITS`). Its file is
 * written into Matter's home, where the newest are kept. One at a time: the
 * server asks for no other while one records.
 */
export class WindowRecorder extends Context.Service<
  WindowRecorder,
  Pick<DeskService<"window">, "record" | "recordArea" | "recorded" | "stopRecording">
>()("@matter/WindowRecorder") {
  static readonly layer = (
    home: string,
  ): Layer.Layer<WindowRecorder, never, MainWindow | Recorders> =>
    Layer.effect(
      WindowRecorder,
      Effect.gen(function* () {
        const window = yield* MainWindow;
        const recorders = yield* Recorders;
        const own = yield* Effect.scope;
        const current = yield* Ref.make<Recording | undefined>(undefined);
        const bounds = {
          ms: WEB_RECORDING_LIMITS.ms,
          bytes: WEB_RECORDING_LIMITS.bytes,
          fps: WEB_RECORDING_LIMITS.fps,
          width: WEB_RECORDING_LIMITS.width,
          height: WEB_RECORDING_LIMITS.height,
        };
        /** Its encoder's end: its file written where it is kept, or none. */
        const finishing = (recording: Recording) =>
          Effect.gen(function* () {
            const made = yield* recorded(recording.recorder, bounds.bytes);
            if (!(yield* Ref.get(recording.keep))) return undefined;
            const path = windowRecordingPath(home, yield* Clock.currentTimeMillis);
            yield* Effect.tryPromise({
              try: () => mkdir(windowRecordingsOf(home), { recursive: true }),
              catch: () => new WindowRecordingFailed({ why: "encoder" }),
            });
            yield* writeRecording(path, made.bytes);
            yield* keepNewest(home);
            return {
              path,
              durationMs: Math.min(made.durationMs, bounds.ms),
              bytes: made.bytes.length,
            } satisfies WindowRecording;
          }).pipe(
            Effect.catchTag("RecorderFailed", ({ why }) =>
              Effect.fail(new WindowRecordingFailed({ why })),
            ),
            Effect.exit,
            Effect.flatMap((exit) => Deferred.done(recording.made, exit)),
            // Its recorder goes once its file is written, from outside its scope.
            Effect.andThen(Effect.forkIn(Scope.close(recording.scope, Exit.void), own)),
          );
        return WindowRecorder.of({
          record: Effect.fn("WindowRecorder.record")(function* (rect) {
            const frame = window.current();
            if (!frame) return yield* new WindowRecordingUnavailable();
            const before = yield* Ref.get(current);
            if (before && !(yield* Deferred.isDone(before.made)))
              return yield* Effect.die(new Error("A window recording runs already"));
            const scope = yield* Scope.fork(own);
            const started = yield* Effect.exit(
              Scope.provide(scope)(
                Effect.gen(function* () {
                  const recorder = yield* recorders.recorderOf(frame.webContents.mainFrame);
                  const recording: Recording = {
                    scope,
                    recorder,
                    frame,
                    rect: yield* Ref.make(rect),
                    keep: yield* Ref.make(true),
                    made: yield* Deferred.make<
                      WindowRecording | undefined,
                      WindowRecordingFailed
                    >(),
                  };
                  yield* startRecorder(recorder, { ...bounds, crop: areaIn(frame, rect) });
                  // Matter's window resized moves the rectangle within its frame,
                  // where the page may have nothing to say.
                  yield* Effect.acquireRelease(
                    Effect.sync(() => {
                      const resized = () => {
                        if (!frame.isDestroyed())
                          void recorder
                            .executeJavaScript(areaScript(frame, Ref.getUnsafe(recording.rect)))
                            .catch(() => {});
                      };
                      frame.on("resize", resized);
                      return resized;
                    }),
                    (resized) =>
                      Effect.sync(() => {
                        if (!frame.isDestroyed()) frame.removeListener("resize", resized);
                      }),
                  );
                  yield* Ref.set(current, recording);
                  yield* Effect.forkIn(finishing(recording), scope);
                }),
              ),
            );
            if (Exit.isSuccess(started)) return;
            yield* Scope.close(scope, Exit.void);
            return yield* new WindowRecordingUnavailable();
          }),
          recordArea: Effect.fn("WindowRecorder.recordArea")(function* (rect) {
            const recording = yield* Ref.get(current);
            if (!recording || (yield* Deferred.isDone(recording.made))) return;
            yield* Ref.set(recording.rect, rect);
            const script = areaScript(recording.frame, rect);
            // An encoder that ended meanwhile takes no area.
            yield* Effect.ignore(
              Effect.tryPromise(() => recording.recorder.executeJavaScript(script)),
            );
          }),
          recorded: Effect.flatMap(Ref.get(current), (recording) =>
            recording ? Deferred.await(recording.made) : Effect.succeed(undefined),
          ),
          stopRecording: Effect.fn("WindowRecorder.stopRecording")(function* (keep) {
            const recording = yield* Ref.get(current);
            if (!recording) return;
            if (!keep) yield* Ref.set(recording.keep, false);
            if (!(yield* Deferred.isDone(recording.made))) yield* stopRecorder(recording.recorder);
            if (keep) return;
            // A file written before the discard came, or while it came, goes.
            const made = yield* Effect.exit(Deferred.await(recording.made));
            if (Exit.isSuccess(made) && made.value) {
              const { path } = made.value;
              yield* Effect.tryPromise(() => rm(path, { force: true })).pipe(
                Effect.catch(() =>
                  Effect.logWarning("A discarded window recording couldn't be removed"),
                ),
              );
            }
          }),
        });
      }),
    );
}
