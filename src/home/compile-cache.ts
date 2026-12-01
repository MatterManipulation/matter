import { FileError, missingFile } from "../sdk/files.ts";
// Node's compile cache for Matter's processes: the V8 code of the server's
// program, of quark-process.mjs, the shared Effect and each quark's own
// bundle, kept between starts so the next process can reuse it. The server
// writes it as it exits in order; a quark's process flushes it before Start
// answers, since main ends its group without Node's normal exit. Node checks every entry against
// its source and Node version and compiles afresh where one doesn't match,
// so a stale entry is only space: the folder may be deleted at any time.

import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { compileCacheOf } from "./home-path.ts";

/** Past this, the cache is trimmed as the host starts: each quark revision
 * adds entries at paths of its own, which no later start reads. */
const COMPILE_CACHE_MAX_BYTES = 64 * 1024 * 1024;

/** The cache's files, each with its size and when it was last read. Where
 * the system doesn't record reads (a volume mounted so, most Windows disks),
 * that is when it was compiled. */
const entriesOf = Effect.fn(function* (folder: string) {
  const listed = yield* Effect.tryPromise({
    try: () => readdir(folder, { withFileTypes: true, recursive: true }),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed([]),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );
  return yield* Effect.forEach(
    listed.filter((entry) => entry.isFile()),
    (entry) => {
      const path = join(entry.parentPath, entry.name);
      return Effect.promise(() => stat(path)).pipe(
        Effect.map(({ size, atimeMs, mtimeMs }) => ({
          path,
          size,
          read: Math.max(atimeMs, mtimeMs),
        })),
      );
    },
    { concurrency: 16 },
  );
});

/** Trims a cache that holds more than `most`, before any quark process reads
 * it: the entries read longest ago go, until half of `most` is left, so the
 * quarks in use keep theirs and start as fast as before. Where reads aren't
 * recorded the kit's own modules, compiled first, are among those that go,
 * and each quark's next start compiles them again. */
export const trimCompileCache = Effect.fn("trimCompileCache")(function* (
  home: string,
  most = COMPILE_CACHE_MAX_BYTES,
) {
  const entries = yield* entriesOf(compileCacheOf(home));
  let bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (bytes <= most) return;
  for (const entry of entries.sort((a, b) => a.read - b.read)) {
    if (bytes <= most / 2) break;
    yield* Effect.promise(() => rm(entry.path, { force: true }));
    bytes -= entry.size;
  }
});
