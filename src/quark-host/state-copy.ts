// The copy a stored state's file gets before it is migrated: never written
// over another, and on the disk before the file it copies is replaced.

import { randomUUID } from "node:crypto";
import { link, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { FileError, missingFile, syncFolder } from "../sdk/files.ts";

/** What a copy is named: `<file>.v<from>.bak`, then `<file>.v<from>.<nth>.bak`
 * from the second. Frozen, with the envelope. */
const copyName = (file: string, from: number, nth: number) =>
  nth === 1 ? `${file}.v${from}.bak` : `${file}.v${from}.${nth}.bak`;

/** A name a copy takes, which a stored file may not (`StoredOptions` refuses
 * a literal one; this, any other). */
export const isCopyName = (file: string) => /\.v\d+(?:\.\d+)?\.bak$/.test(file);

const failed = (cause: unknown) => new FileError({ cause });

/** Makes `path` hold `bytes`, only where nothing is there: false where
 * something is. Written whole under a hidden name of its own, private and on
 * the disk, then linked to `path`, which never replaces what is there; the
 * hidden name goes whatever happens. */
const madeAt = (dataDir: string, path: string, bytes: Uint8Array) =>
  Effect.gen(function* () {
    const hidden = join(dataDir, `.copy.${process.pid}.${randomUUID()}`);
    const made = yield* Effect.tryPromise({
      try: async () => {
        const handle = await open(hidden, "wx", 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        try {
          await link(hidden, path);
          return true;
        } catch (cause) {
          if (cause && typeof cause === "object" && "code" in cause && cause.code === "EEXIST")
            return false;
          throw cause;
        }
      },
      catch: failed,
    }).pipe(
      Effect.ensuring(
        Effect.promise(() =>
          rm(hidden, { force: true }).catch(() => {
            // Out of sight and harmless: it is never read as a copy.
          }),
        ),
      ),
    );
    if (made) yield* syncFolder(dataDir);
    return made;
  });

/**
 * Keeps `bytes`, `file` as version `from` saved it, as a copy beside it, and
 * answers the copy's path: the first of its names (`copyName`) that holds
 * these bytes already, or else the first free one. A name holding other bytes
 * is left as it is. The copy and its name are on the disk once it answers.
 */
export const keepCopy = (
  dataDir: string,
  file: string,
  from: number,
  bytes: Uint8Array,
): Effect.Effect<string, FileError> =>
  Effect.gen(function* () {
    // Each name passed holds other bytes, so this ends past the last of them.
    for (let nth = 1; ; ) {
      const path = join(dataDir, copyName(file, from, nth));
      const held = yield* Effect.tryPromise({ try: () => readFile(path), catch: failed }).pipe(
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(undefined),
        ),
      );
      if (held?.equals(bytes)) {
        // Made by an earlier start, whose sync of its name may not have run.
        yield* syncFolder(dataDir);
        return path;
      }
      if (held === undefined) {
        if (yield* madeAt(dataDir, path, bytes)) return path;
        // Another start took the name meanwhile: read what it holds.
        continue;
      }
      nth++;
    }
  });
