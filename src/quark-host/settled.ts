// What a quark's work answers once it has ended in a failure, by Matter's one
// rule: the quark's process answers main with it, and the in-process test
// runner (`startQuark`) answers a test with it.

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type CodedFailure,
  isCodedFailure,
  isMatterFailure,
  matterFailure,
} from "../sdk/coded-error.ts";
import { WIRE_TEXT_MAX } from "../sdk/limits.ts";
import { INTERRUPTED } from "../sdk/problems.ts";
import type { Failure } from "./rpc.ts";

/** Text as long as Matter reads (`rpc.ts`): a longer one would fail its
 * message whole. */
export const clip = (text: string) =>
  text.length > WIRE_TEXT_MAX ? `${text.slice(0, WIRE_TEXT_MAX - 1)}…` : text;

/** A coded failure as it crosses to main: its code, words and fields. The
 * process's own refusals are made as they cross, where its handlers answer
 * main in the wire's own form. */
export function crossed(failure: CodedFailure): Failure {
  const { _tag, message, guidance, agentGuidance, detail } = failure;
  return {
    code: _tag,
    message: clip(message),
    ...(guidance !== undefined ? { guidance: clip(guidance) } : {}),
    ...(agentGuidance !== undefined ? { agentGuidance: clip(agentGuidance) } : {}),
    // Its fields but its cause, which its log has and nothing sends.
    ...(detail && Object.keys(detail).length ? { detail } : {}),
  };
}

/** One of the process's own refusals, already as it crosses. */
const isWireFailure = (value: unknown): value is Failure =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { message?: unknown }).message === "string" &&
  !("_tag" in value);

/**
 * The failure `cause` answers when it is one someone expected: its coded
 * failure, or Matter's own code for work that was only stopped. None for a
 * bug, which a cause holding a defect is even beside a declared failure.
 * What a coded failure wrapped (its `cause` field) is written to the log on
 * the way, since nothing sends it: the log is the one place it can be read.
 */
export function expectedFailure(
  cause: Cause.Cause<unknown>,
  what: string,
): Effect.Effect<Failure | undefined> {
  if (Cause.hasDies(cause)) return Effect.succeed(undefined);
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure) && isCodedFailure(failure.value)) {
    const sent = crossed(failure.value);
    const wrapped = (failure.value as { readonly cause?: unknown }).cause;
    return wrapped === undefined
      ? Effect.succeed(sent)
      : Effect.as(Effect.logWarning(`${what} failed ${sent.code}`, Cause.fail(wrapped)), sent);
  }
  if (Option.isSome(failure) && isWireFailure(failure.value)) return Effect.succeed(failure.value);
  return Effect.succeed(Cause.hasInterruptsOnly(cause) ? INTERRUPTED : undefined);
}

class QuarkHasNoRun extends matterFailure<QuarkHasNoRun>()("QUARK_NOT_RUNNING", {
  fields: { notNow: Schema.Literal(true) },
  message: "The quark isn't running.",
}) {}
/** What a call or a watch of a quark with no run is answered: surely not
 * run, and it can go once it runs (`notNow`). */
export const NOT_RUNNING = crossed(new QuarkHasNoRun({ notNow: true }));

/** What a call's handler ended with, as it crosses: a failure of Matter's
 * out of the handler (one it met, or the call stopped under it) may have
 * run, and says so (`mayHaveRun`), as every failure raised once a call could
 * reach its handler does. The quark's own failure is its answer, and a bug
 * reads as Matter's unexpected failure, which says the same. */
export function ranInHandler(failure: Failure, cause: Cause.Cause<unknown>): Failure {
  if (failure.code === undefined) return failure;
  const raised = Cause.findErrorOption(cause);
  if (Option.isSome(raised) && isCodedFailure(raised.value) && !isMatterFailure(raised.value))
    return failure;
  const detail =
    typeof failure.detail === "object" && failure.detail !== null && !Array.isArray(failure.detail)
      ? failure.detail
      : {};
  // What the handler met may itself say "not now" (a provider between runs):
  // the handler ran until then, so this call can't go again by itself.
  const { notNow: _, ...met } = detail as { readonly [key: string]: unknown };
  return { ...failure, detail: { ...met, mayHaveRun: true } };
}
