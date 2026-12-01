import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/** Those who must have acted on a change before it returns, as a quark's
 * process must hold a grant taken back before the switch says it is off.
 * What is only shown follows a `SubscriptionRef` instead. */
export interface Listeners<A> {
  /** Calls each listener in this turn, in the order they came. */
  readonly tell: (value: A) => Effect.Effect<void>;
  /** `tell` from a callback that must not wait for an Effect, as a frame
   * read off a process's channel is passed on in the turn it arrives. */
  readonly tellNow: (value: A) => void;
  /** Hears what is told for the scope it is asked in. */
  readonly heard: (listener: (value: A) => void) => Effect.Effect<void, never, Scope.Scope>;
}

export function listeners<A>(): Listeners<A> {
  const hearing = new Set<(value: A) => void>();
  const tellNow = (value: A) => {
    for (const listener of hearing) listener(value);
  };
  return {
    tell: (value) => Effect.sync(() => tellNow(value)),
    tellNow,
    heard: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          // Its own entry, so one listener heard twice is released once each.
          const entry = (value: A) => listener(value);
          hearing.add(entry);
          return entry;
        }),
        (entry) => Effect.sync(() => hearing.delete(entry)),
      ).pipe(Effect.asVoid),
  };
}

/** Listeners by key: what is told under a key reaches only those who hear
 * under it, as a quark's run hears what main has for its identity alone. */
export interface KeyedListeners<A> {
  /** Calls each listener of `key` in this turn, in the order they came. */
  readonly tell: (key: string, value: A) => Effect.Effect<void>;
  /** `tell` from a callback that must not wait for an Effect. */
  readonly tellNow: (key: string, value: A) => void;
  /** Hears what is told under `key` for the scope it is asked in. */
  readonly heard: (
    key: string,
    listener: (value: A) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export function keyedListeners<A>(): KeyedListeners<A> {
  const hearing = new Map<string, Set<(value: A) => void>>();
  const tellNow = (key: string, value: A) => {
    for (const listener of hearing.get(key) ?? []) listener(value);
  };
  return {
    tell: (key, value) => Effect.sync(() => tellNow(key, value)),
    tellNow,
    heard: (key, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const entry = (value: A) => listener(value);
          hearing.set(key, new Set([...(hearing.get(key) ?? []), entry]));
          return entry;
        }),
        (entry) =>
          Effect.sync(() => {
            const left = new Set(hearing.get(key));
            left.delete(entry);
            if (left.size) hearing.set(key, left);
            else hearing.delete(key);
          }),
      ).pipe(Effect.asVoid),
  };
}
