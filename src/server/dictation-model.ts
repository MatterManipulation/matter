import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { dictationFolder } from "../home/dictation.ts";
import { DICTATION_MODEL_BYTES } from "../sdk/dictation.ts";
import { problemText } from "../sdk/errors.ts";
import { DownloadFailed, ModelUnreadable } from "./dictation-failures.ts";

/** The speech model: Moondream's `parakeet-ultra`, NVIDIA Parakeet TDT 0.6B v3
 * post-trained (CC-BY-4.0), as transcribe.cpp's authors convert it, pinned to
 * one commit of its repository and checked by its hash. */
export const MODEL = {
  file: "parakeet-ultra-Q4_K_M.gguf",
  url: "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/a1539be1b849ea7463b88343e5277b373d0c4ea9/parakeet-ultra-Q4_K_M.gguf",
  bytes: DICTATION_MODEL_BYTES,
  sha256: "c69b7a5f9071a7afd8a1818ef7ae542c386c4b01ed0cac380c19a99947646bf9",
} as const;

/** A download that receives nothing this long has failed. */
export const STALL_MS = 30_000;
/** How often progress is told, at most. */
const PROGRESS_MS = 250;

export const modelPath = (home: string) => join(dictationFolder(home), MODEL.file);

/** Whether the model is in place: only a whole, checked download is renamed
 * there, so its size is enough. */
export const modelPresent = (home: string): Effect.Effect<boolean, ModelUnreadable> =>
  Effect.tryPromise(() => stat(modelPath(home))).pipe(
    Effect.map((found) => found.size === MODEL.bytes),
    Effect.catch(({ cause }) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? Effect.succeed(false)
        : Effect.fail(new ModelUnreadable({ report: problemText(cause) })),
    ),
  );

const failed = (report: string) => new DownloadFailed({ report });

/** Reads the next chunk of `body`, failing once nothing arrived for `STALL_MS`. */
const nextChunk = (body: ReadableStreamDefaultReader<Uint8Array>, url: string) =>
  Effect.tryPromise({
    try: () => body.read(),
    catch: (error) => failed(`${url}: ${problemText(error)}`),
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(STALL_MS),
      orElse: () => Effect.fail(failed(`nothing arrived for ${STALL_MS / 1000} s`)),
    }),
  );

/** Writes `chunk` to `out`, waiting while its buffer drains. */
const written = (out: WriteStream, chunk: Uint8Array) =>
  out.write(chunk)
    ? Effect.void
    : Effect.tryPromise({
        try: () => once(out, "drain"),
        catch: (error) => failed(problemText(error)),
      });

/**
 * Downloads `model` to `path` through a `.part` beside it, hashing as it goes,
 * and renames it into place only when its size and hash are the model's: a
 * stall, a failure, a mismatch or an interruption removes the part and
 * leaves nothing. `progress` hears the bytes received so far.
 */
export const downloadModel = (
  path: string,
  progress: (received: number) => Effect.Effect<void>,
  model: { url: string; bytes: number; sha256: string } = MODEL,
  get: typeof fetch = fetch,
): Effect.Effect<void, DownloadFailed> => {
  // A part of its own: a cancelled attempt still closing never removes a retry's.
  const part = `${path}.${randomUUID()}.part`;
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(join(path, ".."), { recursive: true }),
      catch: (error) => failed(problemText(error)),
    });
    const response = yield* Effect.tryPromise({
      try: (signal) => get(model.url, { signal, redirect: "follow" }),
      catch: (error) => failed(`${model.url}: ${problemText(error)}`),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(STALL_MS),
        orElse: () => Effect.fail(failed(`nothing arrived for ${STALL_MS / 1000} s`)),
      }),
    );
    if (!response.ok || !response.body)
      return yield* failed(`${model.url} answered ${response.status}`);
    const body = response.body.getReader();
    const hash = createHash("sha256");
    const received = yield* Effect.acquireUseRelease(
      Effect.sync(() => createWriteStream(part)),
      (out) =>
        Effect.gen(function* () {
          let count = 0;
          let told = 0;
          for (;;) {
            const chunk = yield* nextChunk(body, model.url);
            if (chunk.done) return count;
            count += chunk.value.byteLength;
            if (count > model.bytes)
              return yield* failed(`more than the model's ${model.bytes} bytes`);
            hash.update(chunk.value);
            yield* written(out, chunk.value);
            const now = yield* Clock.currentTimeMillis;
            if (now - told >= PROGRESS_MS) {
              told = now;
              yield* progress(count);
            }
          }
        }),
      (out) =>
        Effect.promise(
          () =>
            new Promise<void>((closed) => {
              out.once("close", () => closed());
              out.once("error", () => closed());
              out.end();
            }),
        ).pipe(Effect.andThen(Effect.sync(() => void body.cancel().catch(() => {})))),
    );
    if (received !== model.bytes)
      return yield* failed(`${received} bytes arrived of the model's ${model.bytes}`);
    if (hash.digest("hex") !== model.sha256) return yield* failed("what arrived isn't the model");
    yield* progress(received);
    yield* Effect.tryPromise({
      try: () => rename(part, path),
      catch: (error) => failed(problemText(error)),
    });
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.tryPromise({
            try: () => rm(part, { force: true }),
            catch: (error) => failed(problemText(error)),
          }).pipe(Effect.ignore),
    ),
  );
};

/** Removes the model, and any part a download left. */
export const removeModel = (home: string) =>
  Effect.promise(() => rm(modelPath(home), { force: true })).pipe(
    Effect.andThen(removeParts(home)),
  );

/** Removes what downloads left of the model: cancelled, failed or cut short. */
export const removeParts = (home: string) =>
  Effect.gen(function* () {
    const folder = dictationFolder(home);
    const left = yield* Effect.tryPromise(() => readdir(folder)).pipe(
      Effect.orElseSucceed(() => [] as string[]),
    );
    yield* Effect.forEach(
      left.filter((name) => name.startsWith(MODEL.file) && name.endsWith(".part")),
      (name) => Effect.promise(() => rm(join(folder, name), { force: true })),
      { concurrency: left.length || 1, discard: true },
    );
  });
