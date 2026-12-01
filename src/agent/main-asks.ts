import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

/** One kind of ask the agent makes of main, each answered under its own id.
 * None times out; an interrupted ask runs its `cancel`, if it has one, which
 * may still wait for the answer, and only then removes its waiter. */
export const makeMainAsk = <A>() =>
  Effect.map(Ref.make(new Map<string, Deferred.Deferred<A>>()), (waiting) => ({
    ask: (
      send: (id: string) => void,
      cancel?: (id: string, answered: Effect.Effect<A>) => Effect.Effect<unknown>,
    ) =>
      Effect.gen(function* () {
        const id = randomUUID();
        const done = yield* Deferred.make<A>();
        const asked = Effect.sync(() => send(id)).pipe(Effect.andThen(Deferred.await(done)));
        return yield* Effect.acquireUseRelease(
          Ref.update(waiting, (all) => new Map(all).set(id, done)),
          () =>
            cancel ? asked.pipe(Effect.onInterrupt(() => cancel(id, Deferred.await(done)))) : asked,
          () => Ref.update(waiting, (all) => new Map([...all].filter(([each]) => each !== id))),
        );
      }),
    answer: (id: string, value: A) =>
      Effect.flatMap(Ref.get(waiting), (all) => {
        const done = all.get(id);
        return done ? Effect.asVoid(Deferred.succeed(done, value)) : Effect.void;
      }),
  }));
