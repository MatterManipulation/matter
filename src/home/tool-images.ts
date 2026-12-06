import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { isDiskPath } from "../sdk/disk.ts";
import { failureAccount } from "../sdk/errors.ts";
import { fileCause, missingFile, replace, syncFolder } from "../sdk/files.ts";
import {
  IMAGE_MAX_BYTES,
  rasterType,
  TOOL_IMAGES_PER_CALL,
  type ToolImage,
  toolImageName,
} from "../sdk/images.ts";
import { fileFailure, writeFailure } from "./file.ts";

/** A picture a call made or returned, as its engine hands it over: its bytes
 * in base64, or the file on the disk it showed the model. What it is comes
 * from its bytes, never from what the engine says; `made` when the engine
 * says the call generated it. */
export type ReportedImage = ({ base64: string } | { path: string }) & { made?: true };

/**
 * The pictures a conversation's tool calls made or returned, each a copy
 * Matter keeps in the conversation's own folder (`conversation-files.ts`),
 * `images/<sha256>.<ext>`, which the call's record names (`ToolImage`) and
 * the page reads through main. The copies go with that folder: deleting a
 * quark's agent, or removing its installation, takes them.
 */

/** Where a kept copy is, in the conversation's `folder`. */
export const toolImagePath = (folder: string, image: ToolImage): string =>
  join(folder, "images", toolImageName(image));

/** Keeps the pictures a call reported, in order, each one once and at most
 * `TOOL_IMAGES_PER_CALL`: a copy in `folder` unless it is there already.
 * One that isn't a PNG, JPEG, GIF or WebP, is larger than `IMAGE_MAX_BYTES`,
 * or can't be read or written is left out, and `log` says why. One whose ID
 * is `withheld`, its answer's for the agent alone, is left out unsaid. */
export const keepToolImages = Effect.fn("keepToolImages")(function* (
  folder: string,
  images: readonly ReportedImage[],
  log: (text: string) => void,
  withheld: ReadonlySet<string> = new Set(),
  platform: string = process.platform,
) {
  const kept: ToolImage[] = [];
  for (const image of images) {
    if (kept.length === TOOL_IMAGES_PER_CALL) {
      log(`a call's pictures past the first ${TOOL_IMAGES_PER_CALL} were left out`);
      break;
    }
    yield* Effect.gen(function* () {
      const read = yield* bytesOf(image, platform);
      if (typeof read === "string") {
        log(`a call's picture was left out: ${read}`);
        return;
      }
      const type = rasterType(read);
      if (!type) {
        log("a call's picture was left out: it isn't a PNG, JPEG, GIF or WebP");
        return;
      }
      const id = createHash("sha256").update(read).digest("hex");
      if (withheld.has(id)) return;
      const one: ToolImage = {
        id,
        type,
        ...(image.made ? { made: true } : {}),
      };
      if (kept.some((each) => each.id === one.id)) return;
      yield* write(toolImagePath(folder, one), read);
      kept.push(one);
    }).pipe(
      Effect.catch(({ cause }) =>
        Effect.sync(() => {
          log(`a call's picture couldn't be kept: ${failureAccount(cause)}`);
        }),
      ),
    );
  }
  return kept;
});

/** Copies a kept picture into another conversation's folder, for a fork that
 * takes its record. One the first folder lost stays missing in the copy, as
 * it is drawn there; any other failure is the copy's, and coded. */
export const copyToolImage = Effect.fn("copyToolImage")(function* (
  from: string,
  to: string,
  image: ToolImage,
) {
  const source = toolImagePath(from, image);
  const bytes = yield* Effect.tryPromise({
    try: () => readFile(source),
    catch: (error) => fileFailure(source, error),
  }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed(undefined),
    ),
  );
  if (!bytes) return;
  const copy = toolImagePath(to, image);
  yield* write(copy, bytes).pipe(Effect.mapError(({ cause }) => writeFailure(copy, cause)));
});

/** A reported picture's bytes, within the cap, or why there are none. */
class ImageIoFailed extends Data.TaggedError("ImageIoFailed")<{ cause: unknown }> {}
const imageIoFailed = (cause: unknown) => new ImageIoFailed({ cause });
const bytesOf = Effect.fn(function* (image: ReportedImage, platform: string) {
  const tooLarge = `it is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB`;
  if ("base64" in image) {
    // Four characters carry three bytes: what's past the cap isn't decoded.
    if (image.base64.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4) return tooLarge;
    const bytes = Buffer.from(image.base64, "base64");
    return bytes.length > IMAGE_MAX_BYTES ? tooLarge : bytes;
  }
  // Never a network share's, which would hand the share the person's credentials.
  if (!isDiskPath(image.path, platform)) return `${image.path} isn't a file on this computer`;
  // Acquisition cannot wait for a FIFO's writer; stat refuses it once open.
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => open(image.path, constants.O_RDONLY | constants.O_NONBLOCK),
      catch: imageIoFailed,
    }),
    Effect.fn(function* (file) {
      const stats = yield* Effect.tryPromise({ try: () => file.stat(), catch: imageIoFailed });
      if (!stats.isFile()) return `${image.path} isn't a file`;
      if (stats.size > IMAGE_MAX_BYTES) return tooLarge;
      const bytes = yield* Effect.tryPromise({ try: () => file.readFile(), catch: imageIoFailed });
      return bytes.length > IMAGE_MAX_BYTES ? tooLarge : bytes;
    }),
    (file) => Effect.tryPromise({ try: () => file.close(), catch: imageIoFailed }),
  );
});

/** Writes a copy whole, beside its place then renamed onto it, unless one is
 * there: a copy's name is its bytes', so one there is the same picture. */
const write = Effect.fn(function* (path: string, bytes: Uint8Array) {
  const found = yield* Effect.tryPromise({ try: () => stat(path), catch: imageIoFailed }).pipe(
    Effect.catch(() => Effect.succeed(undefined)),
  );
  if (found?.isFile()) return;
  const folder = dirname(path);
  yield* Effect.tryPromise({
    try: () => mkdir(folder, { recursive: true, mode: 0o700 }),
    catch: imageIoFailed,
  });
  const temporary = join(folder, `.${randomUUID()}`);
  yield* Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: async () => {
        const handle = await open(temporary, "wx", 0o600);
        try {
          await handle.writeFile(bytes);
          if (process.platform !== "win32") await handle.chmod(0o600);
          await handle.sync();
        } finally {
          await handle.close();
        }
      },
      catch: imageIoFailed,
    });
    yield* replace(temporary, path).pipe(
      Effect.andThen(syncFolder(folder)),
      Effect.mapError((failure) => imageIoFailed(fileCause(failure))),
    );
  }).pipe(
    Effect.catch((failure) =>
      Effect.andThen(
        Effect.tryPromise({ try: () => rm(temporary, { force: true }), catch: imageIoFailed }),
        Effect.fail(failure),
      ),
    ),
    Effect.uninterruptible,
  );
});
