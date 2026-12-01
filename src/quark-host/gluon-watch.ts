import type { GluonState } from "../sdk/gluons.ts";

/** Whether a gluon's owner can describe it now: it runs (`up`), it doesn't
 * (`down`: off, starting, stopped, failed), or its installation, or the
 * kind, is no longer installed (`gone`), which needs no asking. */
export type OwnerState = "up" | "down" | "gone";

/** One gluon as main watches it, once for everyone who does. */
export interface GluonWatch {
  owner: OwnerState;
  /** What its owner last answered; null before its first answer, while its
   * owner isn't running, and while the person's asking again waits. */
  state: GluonState | null;
  /** The describe in flight, by its number, and whether the item changed
   * meanwhile, which asks again once it answers; none while nothing is asked. */
  asking?: { ask: number; stale: boolean };
  /** How many describes it has asked, which numbers each. */
  asks: number;
}

/** One step of a watch: the watch after it, the describe it asks or the one
 * it cancels, by number, and whether its watchers hear its state anew. */
export interface WatchStep {
  watch: GluonWatch;
  ask?: number;
  cancel?: number;
  told: boolean;
}

export type WatchInput =
  /** The owner said the item changed. */
  | { type: "changed" }
  /** A describe answered: a late answer to one no longer in flight is dropped. */
  | { type: "answered"; ask: number; state: GluonState }
  | { type: "owner"; owner: OwnerState }
  /** The person asked again for a gluon its owner failed to describe. */
  | { type: "retry" };

const asked = (watch: GluonWatch, told: boolean): WatchStep => {
  const ask = watch.asks + 1;
  return { watch: { ...watch, asking: { ask, stale: false }, asks: ask }, ask, told };
};
const same = (one: GluonState | null, other: GluonState | null) =>
  JSON.stringify(one) === JSON.stringify(other);

/** A gluon's first watcher came: it is described at once while its owner runs. */
export function startWatch(owner: OwnerState): WatchStep {
  const watch: GluonWatch = {
    owner,
    state: owner === "gone" ? { type: "gone" } : null,
    asks: 0,
  };
  return owner === "up" ? asked(watch, false) : { watch, told: false };
}

/** What a watch does with one input: one describe in flight at a time, a
 * change during it asking once more after it, an owner that stops clearing
 * what it said, and the person's asking again clearing its failure. */
export function stepWatch(watch: GluonWatch, input: WatchInput): WatchStep {
  const { asking } = watch;
  switch (input.type) {
    case "changed":
      if (watch.owner !== "up") return { watch, told: false };
      if (asking) return { watch: { ...watch, asking: { ...asking, stale: true } }, told: false };
      return asked(watch, false);
    case "answered": {
      if (input.ask !== asking?.ask) return { watch, told: false };
      // An answer to a describe asked before a change is still newer than
      // what was shown: it shows, and the describe after the change replaces it.
      const told = !same(watch.state, input.state);
      const next: GluonWatch = { owner: watch.owner, state: input.state, asks: watch.asks };
      return asking.stale ? asked(next, told) : { watch: next, told };
    }
    case "owner": {
      if (input.owner === watch.owner) return { watch, told: false };
      const cancel = asking ? { cancel: asking.ask } : {};
      const state: GluonState | null = input.owner === "gone" ? { type: "gone" } : null;
      const next: GluonWatch = { owner: input.owner, state, asks: watch.asks };
      const told = !same(watch.state, state);
      if (input.owner === "up") return asked(next, told);
      return { watch: next, ...cancel, told };
    }
    case "retry": {
      if (watch.owner !== "up" || watch.state?.type !== "failed") return { watch, told: false };
      // It shows asking at once; a describe in flight answers for it.
      const next: GluonWatch = { ...watch, state: null };
      return asking ? { watch: next, told: true } : asked(next, true);
    }
  }
}
