import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { matterFailure } from "../../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../../sdk/confirmations.ts";
import type { CodedEnvelope } from "../../sdk/errors.ts";
import { failureContent, jsonContent } from "../../sdk/mcp-results.ts";
import { refusal } from "../../sdk/problems.ts";
import type { DeadlineWheel } from "../deadline-wheel.ts";
import type { PersonTurns } from "../person-turns.ts";
import { type AskContext, MainRequests } from "../ports.ts";
import { Tasks, toolResult } from "../tasks.ts";
import type { McpRequest, ToolKit } from "./table.ts";

/** What main says when one of its requests answers nothing in time. */
const SILENT = "Matter did not answer";

/** Main said nothing within a request's bound of its own work: `description`
 * is the request's own sentence for that. */
export class MainSilent extends matterFailure<MainSilent>()("MATTER_SILENT", {
  fields: { description: Schema.String },
  unsent: ["description"],
  message: ({ description }) => description,
  agentGuidance:
    "The outcome is unknown. Inspect the affected state before retrying; use matter_log for any recorded failure.",
  guidance: "Check whether it happened before trying again.",
}) {}

/** Main answered a request with a reply of another kind than it asked for:
 * a bug of Matter's, which the agent reads as an unexpected failure. */
export const answeredOtherwise = (what: string) => Effect.die(new Error(what));

/** A refusal main answered with, as the agent reads it: data, not a failure
 * of the tool's. */
export const refusedContent = (reply: CodedEnvelope) => failureContent(refusal(reply));

/** What one kind of request of main's is bounded by. */
interface Bound<Reply> {
  readonly wheel: DeadlineWheel;
  readonly ms: number;
  /** What the agent reads when main says nothing in time. */
  readonly silent: string;
  /** The reply's shape, checked strictly. */
  readonly reply: Schema.Codec<Reply, unknown>;
}

/**
 * A request Matter's tools make of main: answered within `ms` of main's own
 * work, the time the person is asked not counted however long they take,
 * and its reply checked against its schema. The bound is a deadline on the
 * wheel, held from a turn asking the person to their answer, which the
 * caller's own `turns` hears once the hold is on, in order.
 */
export const boundedAsk =
  <Reply>({ wheel, ms, silent, reply }: Bound<Reply>) =>
  <E, R>(work: (context: AskContext) => Effect.Effect<unknown, E, R>, context: AskContext) =>
    Effect.scoped(
      Effect.gen(function* () {
        const expired = yield* Deferred.make<void>();
        const deadline = yield* wheel.deadline(ms, Deferred.done(expired, Exit.void));
        // Back-to-back turns asking are one hold. No turn is heard once the
        // request has answered, so its last ones are heard before its answer:
        // whether the person declined says how a failure after it ended.
        let end: (() => void) | undefined;
        let answered = false;
        const turns: PersonTurns = (turn, toRead) => {
          if (answered) return;
          if (turn === "asking") end ??= deadline.hold();
          context.turns?.(turn, toRead);
          if (turn === "asking") return;
          end?.();
          end = undefined;
        };
        const got = yield* Effect.raceFirst(
          work({ ...context, turns }),
          Effect.andThen(
            Deferred.await(expired),
            Effect.fail(new MainSilent({ description: silent })),
          ),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              answered = true;
            }),
          ),
        );
        return yield* Schema.decodeUnknownEffect(reply, { onExcessProperty: "error" })(got);
      }),
    );

/** One of main's requests from Matter's tools, answered within `ms` of
 * main's own work: its reply, checked. */
export const askMain = <Reply, E>(
  kit: ToolKit,
  ms: number,
  reply: Schema.Codec<Reply, unknown>,
  ask: (main: MainRequests["Service"], context: AskContext) => Effect.Effect<unknown, E>,
  context: AskContext = {},
) =>
  Effect.flatMap(MainRequests, (main) =>
    boundedAsk({ wheel: kit.wheel, ms, silent: SILENT, reply })(
      (asked) => ask(main, asked),
      context,
    ),
  );

/** Main's reply as the agent reads it: what it answered but `ok`, or its refusal. */
export const answeredMain = (reply: { readonly ok: true } | CodedEnvelope): CallToolResult => {
  if (!reply.ok) return refusedContent(reply);
  const { ok: _ok, ...answered } = reply;
  return jsonContent(answered);
};

/** Main's answer to one of an agent's asks that may wait for the person, as
 * the agent reads it: a task once it does, then its reply (`answered`, or
 * all of it but `ok`) or refusal. Main answers within `ms` of its own work. */
export const asTask =
  <Reply extends { ok: boolean }>(tool: string, ms: number, reply: Schema.Codec<Reply, unknown>) =>
  <E>(
    { caller, asker, becameTask }: McpRequest,
    kit: ToolKit,
    ask: (main: MainRequests["Service"], context: AskContext) => Effect.Effect<unknown, E>,
    answered: (reply: Extract<Reply, { ok: true }>) => CallToolResult = answeredMain,
  ) =>
    Effect.gen(function* () {
      const outcome = yield* (yield* Tasks).answer(
        { owner: MATTER_REQUESTER, tool, caller, effect: "write" },
        (turns) =>
          askMain(kit, ms, reply, ask, { turns, ...(asker ? { asker } : {}) }).pipe(
            Effect.map((got) =>
              got.ok
                ? answered(got as Extract<Reply, { ok: true }>)
                : refusedContent(got as unknown as CodedEnvelope),
            ),
          ),
        ms,
      );
      if (
        outcome.kind === "task" &&
        becameTask &&
        (outcome.task.status === "running" || outcome.task.status === "waiting")
      )
        yield* becameTask({ id: outcome.task.id, status: outcome.task.status });
      return toolResult(outcome);
    });
