import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { isDiskPath } from "../sdk/disk.ts";
import { IMAGE_MAX_BYTES, rasterType } from "../sdk/images.ts";

/** The image types an answer draws beyond a call's pictures (`rasterType`),
 * by their files' first bytes: what a file is, not what its name says. */
const KINDS: { type: string; is(head: Buffer): boolean }[] = [
  {
    type: "image/avif",
    is: (head) =>
      head.subarray(4, 8).toString("latin1") === "ftyp" &&
      /^avi[fs]$/.test(head.subarray(8, 12).toString("latin1")),
  },
  // An SVG is text: one whose first element is <svg>, after any XML prologue.
  {
    type: "image/svg+xml",
    is: (head) =>
      /^﻿?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(
        head.toString("utf8"),
      ),
  },
];

/** Where an answer's local image is on the disk: a `file:` address, an
 * absolute path, or a path relative to the conversation's folder. Never a
 * network share's, which would hand the share the person's credentials. */
export function answerImagePath(
  src: string,
  folder: string | undefined,
  platform: string,
): string | undefined {
  // Read as the system the person runs reads paths, whichever this is.
  const paths = platform === "win32" ? win32 : posix;
  let path: string;
  if (/^file:/i.test(src)) {
    try {
      path = fileURLToPath(src, { windows: platform === "win32" });
    } catch {
      return undefined;
    }
  } else if (paths.isAbsolute(src)) path = src;
  else if (folder !== undefined) path = paths.resolve(folder, src);
  else return undefined;
  return isDiskPath(path, platform) ? path : undefined;
}

/**
 * An image an answer shows from the disk, read by main for Matter's page,
 * which never loads a path itself: its type and bytes when the file is one of
 * the image types answers draw and no larger than `IMAGE_MAX_BYTES`, or
 * nothing, and the page shows the image's words instead.
 */
export const readAnswerImage = (
  request: { src: string; folder?: string | undefined },
  platform: string,
) =>
  Effect.suspend(() => {
    const path = answerImagePath(request.src, request.folder, platform);
    return path ? readImageFile(path) : Effect.succeed(undefined);
  });

/** The image file at `path`, read whole and then checked, so what was read is
 * what is shown: its type and bytes when it is one of the types answers draw
 * and no larger than `IMAGE_MAX_BYTES`; nothing otherwise. */
export const readImageFile = (path: string) =>
  Effect.acquireUseRelease(
    // Acquisition cannot be interrupted: don't wait for a FIFO's writer.
    // The handle's stat below refuses every non-regular file.
    Effect.option(Effect.tryPromise(() => open(path, constants.O_RDONLY | constants.O_NONBLOCK))),
    (opened) =>
      Effect.gen(function* () {
        if (Option.isNone(opened)) return undefined;
        const file = opened.value;
        const stats = yield* Effect.promise(() => file.stat());
        if (!stats.isFile() || stats.size > IMAGE_MAX_BYTES) return undefined;
        const bytes = yield* Effect.promise(() => file.readFile());
        if (bytes.length > IMAGE_MAX_BYTES) return undefined;
        const head = bytes.subarray(0, 512);
        const type = rasterType(head) ?? KINDS.find((each) => each.is(head))?.type;
        return type ? { type, bytes: new Uint8Array(bytes) } : undefined;
      }),
    (opened) => (Option.isSome(opened) ? Effect.promise(() => opened.value.close()) : Effect.void),
  );
