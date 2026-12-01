import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { ArchiveCheck } from "./manifest.ts";

/** A file operation Node refused. Why is Matter's log's; the person reads
 * only which step it stopped, or that the disk is full. */
export class FileFailed extends Data.TaggedError("FileFailed")<{ readonly cause: unknown }> {}

/** One of Node's file operations, its refusal declared. */
export const files = <A>(work: () => Promise<A>): Effect.Effect<A, FileFailed> =>
  Effect.tryPromise({ try: work, catch: (cause) => new FileFailed({ cause }) });

/** One of the app folder's synchronous reads (`app-folder.ts`), its refusal declared. */
export const reads = <A>(work: () => A): Effect.Effect<A, FileFailed> =>
  Effect.try({ try: work, catch: (cause) => new FileFailed({ cause }) });

/** No space on the disk: the one refusal the person can act on. */
export const diskFull = (cause: unknown): boolean =>
  (cause as NodeJS.ErrnoException | undefined)?.code === "ENOSPC";

/** Every byte of `source` through `check`, in order, once. Interrupted, the
 * source is closed: nothing goes on reading it. */
export const checked = (source: NodeJS.ReadableStream, check: ArchiveCheck) =>
  Effect.tryPromise({
    try: (signal) =>
      pipeline(
        source,
        new Writable({
          write(chunk: Buffer, _encoding, done) {
            check.update(chunk);
            done();
          },
        }),
        { signal },
      ),
    catch: (cause) => new FileFailed({ cause }),
  });
