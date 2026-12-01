import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { failureAccount } from "../sdk/errors.ts";
import { missingFile } from "../sdk/files.ts";

/**
 * The recordings agents make of Matter's windows (`matter_record`): WebM
 * videos in `<home>/window-recordings/`, each named for when it was made, in
 * UTC, so their names sort as they were made. The newest
 * `WINDOW_RECORDINGS_KEPT` are kept, older ones removed as a new one is
 * written; a file of any other name there is the person's and stays.
 */

/** How many recordings are kept. */
export const WINDOW_RECORDINGS_KEPT = 20;

const NAMED = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.webm$/;

/** The folder of a home's window recordings. */
export const windowRecordingsOf = (home: string) => join(home, "window-recordings");

/** A recording's file, named for when it was made, `at` in milliseconds:
 * a name every system takes, with no colon. */
export const windowRecordingPath = (home: string, at: number) =>
  join(windowRecordingsOf(home), `${new Date(at).toISOString().replaceAll(":", "-")}.webm`);

/** Of the names in the folder, the recordings past the newest `kept`. */
export const pastKept = (names: readonly string[], kept = WINDOW_RECORDINGS_KEPT) =>
  names
    .filter((name) => NAMED.test(name))
    .sort()
    .reverse()
    .slice(kept);

/** Removes the recordings past the newest kept. One it can't remove stays,
 * and the log says why; none of it fails the recording just written. */
export const keepNewest = Effect.fn("keepNewest")(function* (home: string) {
  const folder = windowRecordingsOf(home);
  const names = yield* Effect.tryPromise(() => readdir(folder)).pipe(
    Effect.catch(({ cause }) =>
      missingFile(cause)
        ? Effect.succeed([])
        : Effect.as(
            Effect.logWarning(`Window recordings couldn't be listed: ${failureAccount(cause)}`),
            [],
          ),
    ),
  );
  for (const name of pastKept(names))
    yield* Effect.tryPromise(() => rm(join(folder, name), { force: true })).pipe(
      Effect.catch(({ cause }) =>
        Effect.logWarning(`A window recording couldn't be removed: ${failureAccount(cause)}`),
      ),
    );
});
