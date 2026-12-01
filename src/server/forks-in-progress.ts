import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/**
 * The forks of quarks' agents main is making, by installation and key: from
 * the moment a quark's fork hook names the key until main's fork of it
 * settles, and past that for one that failed, until a get of its key hears
 * so. A get of that key waits for it and finds the fork, or no agent, never
 * one it would make afresh; a get of any other key, the hook's own included,
 * never waits.
 */
export class ForksInProgress extends Context.Service<
  ForksInProgress,
  {
    /** Holds `key` of `installation` until what it answers is told whether
     * the fork was made. */
    readonly hold: (
      installation: string,
      key: string,
    ) => Effect.Effect<(made: boolean) => Effect.Effect<void>>;
    /** Whether a get of `key` may go on, once no fork of it is in progress:
     * false for a fork that failed, which the first get to hear lets go. */
    readonly made: (installation: string, key: string) => Effect.Effect<boolean>;
  }
>()("@matter/ForksInProgress") {
  static readonly layer = Layer.effect(
    ForksInProgress,
    Effect.gen(function* () {
      const held = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<boolean>>>(new Map());
      /** Lets go of `name` while it is still `outcome`'s. */
      const letGo = (name: string, outcome: Deferred.Deferred<boolean>) =>
        Ref.update(held, (now) =>
          now.get(name) === outcome ? new Map([...now].filter(([each]) => each !== name)) : now,
        );
      return ForksInProgress.of({
        hold: (installation, key) =>
          Effect.gen(function* () {
            const name = `${installation}/${key}`;
            const outcome = yield* Deferred.make<boolean>();
            yield* Ref.update(held, (now) => new Map(now).set(name, outcome));
            return (made: boolean) =>
              Effect.andThen(
                made ? letGo(name, outcome) : Effect.void,
                Deferred.succeed(outcome, made),
              );
          }),
        made: (installation, key) =>
          Effect.gen(function* () {
            const name = `${installation}/${key}`;
            const outcome = (yield* Ref.get(held)).get(name);
            if (!outcome) return true;
            const made = yield* Deferred.await(outcome);
            if (!made) yield* letGo(name, outcome);
            return made;
          }),
      });
    }),
  );
}
