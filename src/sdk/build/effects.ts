// Native reads used to decide whether a build input is present. Recovery
// belongs to the build; every callback here performs exactly one native call.
import { writeFile } from "node:fs/promises";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { isCodedFailure } from "../coded-error.ts";
import { missingFile } from "../files.ts";
import { jsonText } from "./build-json.ts";

export class ReadFailed extends Data.TaggedError("BuildReadFailed")<{
  readonly cause: unknown;
}> {
  /** The cause's own words, also once a test runner has replaced it with a
   * plain copy, which is no `Error` and turns into no string. */
  override get message() {
    const { cause } = this;
    return typeof cause === "object" && cause !== null && "message" in cause
      ? String(cause.message)
      : String(cause);
  }
  get code() {
    return typeof this.cause === "object" && this.cause !== null && "code" in this.cause
      ? this.cause.code
      : undefined;
  }
}

export const reading = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: (cause) => new ReadFailed({ cause }) });

const absent = (error: ReadFailed, codes: readonly string[]) =>
  (codes.includes("ENOENT") && missingFile(error.cause)) ||
  (typeof error.cause === "object" &&
    error.cause !== null &&
    "code" in error.cause &&
    error.cause.code !== "ENOENT" &&
    codes.includes(String(error.cause.code)));

export const optional = <A>(read: () => Promise<A>, codes: readonly string[] = ["ENOENT"]) =>
  reading(read).pipe(
    Effect.catchIf(
      (error) => absent(error, codes),
      () => Effect.succeed(undefined),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );

/** A probe deliberately treats an unreadable input as absent, as before. */
export const probe = <A, B>(read: () => Promise<A>, fallback: B) =>
  reading(read).pipe(Effect.catch(() => Effect.succeed(fallback)));

/** Existing synchronous validators throw their coded refusals. Keep those
 * in the typed channel; an unexpected throw remains a defect. */
export const checked = <A>(read: () => A) =>
  Effect.sync(read).pipe(
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      return isCodedFailure(error) ? Effect.fail(error) : Effect.failCause(cause);
    }),
  );

export const present = (read: () => Promise<unknown>) =>
  reading(read).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** A native write must settle before its caller removes the build folder. */
export const writing = <A>(write: () => Promise<A>) =>
  Effect.uninterruptible(Effect.promise(write));

export const writeJson = (file: string, value: unknown) =>
  writing(() => writeFile(file, `${jsonText(value, null, 2)}\n`));

/** Promise recovery never meant that cancellation was an answer. */
export const recover =
  <B, E2, R2>(handle: (cause: Cause.Cause<unknown>) => Effect.Effect<B, E2, R2>) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A | B, E2, R | R2> =>
    work.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause as Cause.Cause<never>)
          : handle(cause),
      ),
    );

/** A cleanup defect wins over a refusal that happened before it. */
export const errorOf = (cause: Cause.Cause<unknown>): unknown => {
  const defect = cause.reasons.findLast(Cause.isDieReason);
  return defect ? defect.defect : Cause.squash(cause);
};
