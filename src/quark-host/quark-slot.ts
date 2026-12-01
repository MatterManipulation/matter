import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { InstalledQuark } from "../home/registry.ts";
import type { WireFailure } from "../sdk/errors.ts";
import type { QuarkProcess, Ready } from "./process-handle.ts";

/**
 * Where one quark's backend stands. A phase that names a process holds it:
 * no other code keeps a quark's process, so a process that isn't in its
 * slot's phase is one Matter has let go, and nothing it says is acted on.
 * One that is ready, or stopping from ready, holds the process as it started
 * (`Ready`), which takes calls.
 */
export type QuarkPhase =
  /** `next`, when a change of the running set stopped it (`stopping`). */
  | { readonly kind: "off"; readonly next?: { readonly quark: InstalledQuark | undefined } }
  | { readonly kind: "starting"; readonly process: QuarkProcess }
  | { readonly kind: "ready"; readonly process: Ready }
  /** `next`, when a change of the running set stops it: what it becomes,
   * the quark that takes its place, or none for one removed. Without it, the
   * host itself stops. */
  | {
      readonly kind: "stopping";
      readonly process: Ready;
      readonly next?: { readonly quark: InstalledQuark | undefined };
    }
  /** `reason` is what the person reads; `detail`, what went wrong as the
   * process and the tools said it, goes only to the quark's log; `cause`,
   * the coded failure its start ended with, the quark's or Matter's own
   * words of what to do, when it was one. */
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly detail: string;
      readonly process: QuarkProcess;
      readonly cause?: WireFailure & { code: string };
    };

/** One quark's backend: the package it runs, its phase, and the lane its
 * start and stop take, one at a time, each from the phase the one before left. */
export interface Slot {
  readonly id: string;
  readonly quark: Ref.Ref<InstalledQuark>;
  readonly phase: SubscriptionRef.SubscriptionRef<QuarkPhase>;
  readonly lane: Semaphore.Semaphore;
}

/** Calls reach a ready process; while the host stops, stopping providers
 * serve their consumers' cleanup too. */
const callableIn = (phase: QuarkPhase, duringStop: boolean): Ready | undefined => {
  if (phase.kind === "ready") return phase.process;
  if (duringStop && phase.kind === "stopping") return phase.process;
  return undefined;
};

/**
 * Each quark with a backend, by ID: the host's slots, which the host starts
 * and stops and the router reads to find a quark's process. A slot outlives
 * its processes; one whose quark is gone and that holds none is dropped.
 */
export class QuarkSlots extends Context.Service<
  QuarkSlots,
  {
    readonly find: (id: string) => Effect.Effect<Slot | undefined>;
    /** The slot of `quark`'s ID, made off if it has none yet. */
    readonly ensure: (quark: InstalledQuark) => Effect.Effect<Slot>;
    readonly drop: (id: string) => Effect.Effect<void>;
    readonly all: Effect.Effect<readonly Slot[]>;
    /** A quark's process, when it takes calls (`callableIn`). */
    readonly callable: (id: string, duringStop: boolean) => Effect.Effect<Ready | undefined>;
    /** A quark's phase; off for one that has no slot. */
    readonly phaseOf: (id: string) => Effect.Effect<QuarkPhase>;
  }
>()("@matter/QuarkSlots") {
  static readonly layer: Layer.Layer<QuarkSlots> = Layer.effect(
    QuarkSlots,
    Effect.gen(function* () {
      const slots = yield* Ref.make<ReadonlyMap<string, Slot>>(new Map());
      const find = (id: string) => Effect.map(Ref.get(slots), (all) => all.get(id));
      const phaseOf = (id: string) =>
        Effect.flatMap(find(id), (slot) =>
          slot ? SubscriptionRef.get(slot.phase) : Effect.succeed<QuarkPhase>({ kind: "off" }),
        );
      return QuarkSlots.of({
        find,
        ensure: (quark) =>
          Effect.gen(function* () {
            const id = quark.manifest.id;
            const found = yield* find(id);
            if (found) return found;
            const slot: Slot = {
              id,
              quark: yield* Ref.make(quark),
              phase: yield* SubscriptionRef.make<QuarkPhase>({ kind: "off" }),
              lane: yield* Semaphore.make(1),
            };
            yield* Ref.update(slots, (all) => new Map(all).set(id, slot));
            return slot;
          }),
        drop: (id) =>
          Ref.update(slots, (all) => {
            const next = new Map(all);
            next.delete(id);
            return next;
          }),
        all: Effect.map(Ref.get(slots), (all) => [...all.values()]),
        callable: (id, duringStop) =>
          Effect.map(phaseOf(id), (phase) => callableIn(phase, duringStop)),
        phaseOf,
      });
    }),
  );
}
