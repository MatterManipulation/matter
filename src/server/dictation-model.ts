import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { dictationFolder } from "../home/dictation.ts";
import { DICTATION_MODEL_BYTES } from "../sdk/dictation.ts";
import { problemText } from "../sdk/errors.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import { download, UpdateDownloadFailed } from "../updates/download.ts";
import { DownloadFailed, ModelUnreadable, ModelUnsaved } from "./dictation-failures.ts";

/** The speech model: Moondream's `parakeet-ultra`, NVIDIA Parakeet TDT 0.6B v3
 * post-trained (CC-BY-4.0), as transcribe.cpp's authors convert it, pinned to
 * one commit of its repository and checked by its hash. */
export const MODEL = {
  file: "parakeet-ultra-Q4_K_M.gguf",
  url: "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/a1539be1b849ea7463b88343e5277b373d0c4ea9/parakeet-ultra-Q4_K_M.gguf",
  bytes: DICTATION_MODEL_BYTES,
  sha256: "c69b7a5f9071a7afd8a1818ef7ae542c386c4b01ed0cac380c19a99947646bf9",
} as const;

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

/** What Node refused as the model was saved. */
const unsaved = (cause: unknown) => new ModelUnsaved({ report: problemText(cause) });

/**
 * Downloads `model` to `path` through a `.part` beside it, and renames it
 * into place only when its size and hash are the model's: a stall, a
 * failure, a mismatch or an interruption removes the part and leaves
 * nothing. `progress` hears the bytes received so far.
 */
export const downloadModel = (
  path: string,
  progress: (received: number) => Effect.Effect<void>,
  model: { url: string; bytes: number; sha256: string } = MODEL,
  get: typeof fetch = fetch,
): Effect.Effect<void, DownloadFailed | ModelUnsaved> => {
  // A part of its own: a cancelled attempt still closing never removes a retry's.
  const part = `${path}.${randomUUID()}.part`;
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(dirname(path), { recursive: true }),
      catch: unsaved,
    });
    yield* download({
      url: model.url,
      file: part,
      size: model.bytes,
      what: "the speech model",
      get: (url) =>
        Effect.tryPromise({
          try: (signal) => get(url, { signal, redirect: "follow" }),
          catch: (cause) => new UpdateDownloadFailed({ report: `${url}: ${problemText(cause)}` }),
        }),
      progress,
      // A new part has nothing of an earlier try to remove.
      clear: () => Effect.succeed(false),
    }).pipe(
      Effect.mapError(({ code, report }) =>
        code === "UPDATE_NO_SPACE" || code === "DOWNLOAD_UNSAVED"
          ? new ModelUnsaved({ report })
          : new DownloadFailed({ report }),
      ),
    );
    const sha256 = yield* tryPromiseToEnd({
      try: async (signal) => {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(part, { signal })) hash.update(chunk);
        return hash.digest("hex");
      },
      catch: unsaved,
    });
    if (sha256 !== model.sha256)
      return yield* new DownloadFailed({ report: "what arrived isn't the model" });
    yield* Effect.tryPromise({ try: () => rename(part, path), catch: unsaved });
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.tryPromise({ try: () => rm(part, { force: true }), catch: unsaved }).pipe(
            Effect.ignore,
          ),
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
