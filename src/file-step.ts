import * as Effect from "effect/Effect";
import { FileError, missingFile } from "./sdk/files.ts";

/** One native call on files, its refusal kept as it is for the caller to read. */
export const fileStep = <A>(work: () => Promise<A>): Effect.Effect<A, FileError> =>
  Effect.tryPromise({ try: work, catch: (cause) => new FileError({ cause }) });

/** Answers `none` where the file isn't there; every other failure stays one.
 * It goes right after the native step: any later failure whose cause is a
 * missing file would read as `none` too. */
export const ifMissing =
  <B>(none: B) =>
  <A, E extends { readonly cause?: unknown }, R>(
    step: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | B, E, R> =>
    Effect.catchIf(
      step,
      (failure) => missingFile(failure.cause),
      () => Effect.succeed(none),
    );
