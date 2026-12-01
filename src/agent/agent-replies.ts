import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { matterFailureOf } from "../sdk/coded-error.ts";
import { failureOf, type Problem, problemOf } from "../sdk/errors.ts";
import { log } from "./agent-wire.ts";
import { EngineFailure } from "./drivers/engine.ts";
import type { FromAgent } from "./protocol.ts";

/** A mixed cause remains unexpected; only typed failures become coded replies. */
function problem(
  cause: Cause.Cause<unknown>,
): Problem & { detail?: import("../sdk/json.ts").JsonValue } {
  if (Cause.hasDies(cause) || Cause.hasInterrupts(cause)) {
    log.write("Unexpected failure", Cause.pretty(cause));
    return problemOf(new Error("Matter couldn't finish this request"));
  }
  const error = engineFailure(Cause.squash(cause));
  return { ...problemOf(error), ...failureOf(error) };
}

/** The IPC edge keeps its existing success/value and coded Problem shapes. */
export function replyOf(
  exit: Exit.Exit<unknown, unknown>,
): Extract<FromAgent, { type: "quark-agent-done" }>["reply"] {
  return Exit.isSuccess(exit)
    ? { ok: true, ...(exit.value === undefined ? {} : { value: exit.value }) }
    : { ok: false, problem: problem(exit.cause) };
}

/** A request nobody waits on still leaves its failure in the log: an expected
 * refusal by its code, anything else as unexpected (`problem` logs a defect). */
export function logUnanswered(exit: Exit.Exit<unknown, unknown>): void {
  if (Exit.isSuccess(exit)) return;
  const reply = replyOf(exit);
  if (reply.ok) return;
  if (reply.problem.code) log.write(reply.problem.code, reply.problem.message);
  else if (!Cause.hasDies(exit.cause) && !Cause.hasInterrupts(exit.cause))
    log.write("Unexpected failure", Cause.pretty(exit.cause));
}

/** Only typed engine failures become coded failures at the agent process
 * edge: a driver's failure, worded where it happened, raised again as
 * Matter's with its tag as its code. */
export function engineFailure(error: unknown): unknown {
  if (!Schema.is(EngineFailure)(error)) return error;
  return matterFailureOf({
    code: error._tag,
    message: error.message,
    guidance: error.guidance,
    agentGuidance: "agentGuidance" in error ? error.agentGuidance : undefined,
    detail: error.detail,
  });
}
