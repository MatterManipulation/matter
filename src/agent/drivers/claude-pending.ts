import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { CallFailure, SteerOutcome, TurnEnd } from "./engine.ts";
import { EngineEnded } from "./engine.ts";

/** Pending acknowledgements belong to the session, including while its SDK
 * stream is blocked. Closing settles every caller before releasing the SDK. */
export const claudePending = Effect.fn("Claude.pending")(function* () {
  const prompts = yield* Ref.make(new Map<string, Deferred.Deferred<void, CallFailure>>());
  const steers = yield* Ref.make(new Map<string, Deferred.Deferred<SteerOutcome>>());
  const commands = yield* Ref.make(new Map<string, Deferred.Deferred<TurnEnd>>());
  const proposal = yield* Ref.make<
    | {
        id: string;
        turn: string | null;
        input: Record<string, unknown>;
        answer: Deferred.Deferred<PermissionResult>;
      }
    | undefined
  >(undefined);
  const answerPlan = Effect.fn("Claude.pending.answerPlan")(function* (
    result: PermissionResult,
    id?: string,
  ) {
    const offered = yield* Ref.modify(proposal, (current) =>
      current && (id === undefined || current.id === id)
        ? [current, undefined]
        : [undefined, current],
    );
    if (!offered) return false;
    yield* Deferred.succeed(
      offered.answer,
      result.behavior === "allow" ? { ...result, updatedInput: offered.input } : result,
    );
    return true;
  });
  const closed = yield* Ref.make(false);
  const ended = yield* Deferred.make<void>();
  const register = <A, E>(ref: Ref.Ref<Map<string, Deferred.Deferred<A, E>>>, id: string) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<A, E>();
      yield* Ref.update(ref, (entries) => new Map(entries).set(id, done));
      return done;
    });
  const settle = <A, E>(
    ref: Ref.Ref<Map<string, Deferred.Deferred<A, E>>>,
    id: string,
    result: Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const done = yield* Ref.modify(ref, (entries) => {
        const next = new Map(entries);
        next.delete(id);
        return [entries.get(id), next];
      });
      if (done) yield* Deferred.complete(done, result);
    });
  const close = Effect.fn("Claude.pending.close")(function* (reason: string) {
    const first = yield* Ref.getAndSet(closed, true);
    if (first) return false;
    for (const done of (yield* Ref.getAndSet(prompts, new Map())).values())
      yield* Deferred.fail(done, new EngineEnded({ message: reason }));
    for (const done of (yield* Ref.getAndSet(steers, new Map())).values())
      yield* Deferred.succeed(done, { kind: "unknown" });
    for (const done of (yield* Ref.getAndSet(commands, new Map())).values())
      yield* Deferred.succeed(done, { outcome: "failed", ended: true });
    return true;
  });
  return {
    closed,
    ended,
    close,
    proposal,
    answerPlan,
    prompt: (id: string) => register(prompts, id),
    steer: (id: string) => register(steers, id),
    command: (id: string) => register(commands, id),
    started: (id: string) => settle(prompts, id, Effect.void),
    dropped: (id: string, error: CallFailure) => settle(prompts, id, Effect.fail(error)),
    steered: (id: string, outcome: SteerOutcome) => settle(steers, id, Effect.succeed(outcome)),
    commanded: (id: string, end: TurnEnd) => settle(commands, id, Effect.succeed(end)),
  };
});
