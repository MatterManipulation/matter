import * as Effect from "effect/Effect";

/**
 * `Effect.tryPromise`, for a promise that writes into what a release removes
 * or a record names: given up, it waits for the promise to settle before it
 * answers, where `tryPromise` answers at once and the promise goes on. `try`
 * is told to stop by its signal; what it leaves of its last file closes first.
 */
export const tryPromiseToEnd = <A, E>(options: {
  readonly try: (signal: AbortSignal) => PromiseLike<A>;
  readonly catch: (error: unknown) => E;
}): Effect.Effect<A, E> =>
  Effect.callback<A, E>((resume, signal) => {
    const running = Promise.resolve().then(() => options.try(signal));
    running.then(
      (value) => resume(Effect.succeed(value)),
      (error) => resume(Effect.fail(options.catch(error))),
    );
    return Effect.promise(() => running.then(noop, noop));
  });

const noop = () => {};
