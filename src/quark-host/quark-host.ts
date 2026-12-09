import { mkdir } from "node:fs/promises";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf } from "../contract/quark-identity.ts";
import { trimCompileCache } from "../home/compile-cache.ts";
import { Home } from "../home/home.ts";
import type { InstalledQuark } from "../home/registry.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { failureAccount } from "../sdk/errors.ts";
import { AgentTools } from "./agent-tools.ts";
import { Bindings } from "./bindings.ts";
import { CallAgents } from "./call-agents.ts";
import { changeOf } from "./change-plan.ts";
import { HostDeadlineWheel } from "./deadline-wheel.ts";
import { dependencyPlan } from "./dependencies.ts";
import { HELD, type StopFollows, stillHeld } from "./failures.ts";
import { Gluons } from "./gluon-hub.ts";
import { HostJsonCheck } from "./json-check.ts";
import type { HostPorts } from "./ports.ts";
import { type QuarkHostOptions, QuarkLaunch } from "./quark-launch.ts";
import { QuarkLogs } from "./quark-log.ts";
import { type QuarkPhase, QuarkSlots } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";
import { Router } from "./router.ts";
import { SetupNeeds } from "./setup-needs.ts";
import { makeSlotLifecycle } from "./slot-lifecycle.ts";

export { type QuarkHostOptions, QuarkLaunch } from "./quark-launch.ts";

import { initialState } from "./state.ts";

/**
 * Runs each enabled quark in a process of its own: each quark's slot, the
 * set it runs and the order they start in, and one lane that starting,
 * applying a change, starting one again, restarting and stopping take in
 * turn. A slot's start and stop are uninterruptible under its own lane; a
 * process that ends unasked moves its slot (its watcher). "Restart quarks" is
 * stop all, then start all, here: no host is replaced. It is plain Node:
 * Matter's main process runs it, and so do `@matter/testing` and the tests.
 */
export class QuarkHost extends Context.Service<
  QuarkHost,
  {
    readonly start: Effect.Effect<void>;
    /** Moves the running set to `next` one quark at a time while the rest
     * keep running; answers once each started quark is ready or failed, and
     * false only when the host stops meanwhile. */
    readonly apply: (next: readonly InstalledQuark[]) => Effect.Effect<boolean>;
    /** Starts quark `id` again when it failed, every other as it is. */
    readonly startAgain: (id: string) => Effect.Effect<boolean>;
    /** Stops every quark, consumers before their providers, within the
     * shutdown bounds: one still starting is asked to stop at once.
     * `follows`, what comes after, which their reads in flight are told:
     * Matter stopping its quarks unless said (`again`, a restart of them all).
     * A second stop waits for the first, whose word stands. */
    readonly stop: (follows?: StopFollows) => Effect.Effect<void>;
    /** Stops every quark and starts them again on `quarks`, by default the
     * set it runs: refused while a quark that didn't stop may still write. */
    readonly restart: (quarks?: readonly InstalledQuark[]) => Effect.Effect<void, CodedFailure>;
    /** Says why quarks can't be relied on, which the host never knows of
     * itself (its endpoint didn't start, a change to it threw). */
    readonly failed: (error: unknown) => Effect.Effect<void>;
    /** The set it runs: during a change, the next one from before its quarks start. */
    readonly quarks: Effect.Effect<readonly InstalledQuark[]>;
    /** The installations whose process may still write: every one a slot
     * holds, but one whose exit is verified. */
    readonly heldInstallations: Effect.Effect<readonly string[]>;
    /** Refuses a replacement while a quark may still write, logging the cleanup that failed. */
    readonly checkStopped: Effect.Effect<void, CodedFailure>;
  }
>()("@matter/QuarkHost") {
  static layer<E = never>(
    options: {
      /** What a Matter that died on this home left, which ends before the
       * first quark starts; how it failed is its own to say. */
      readonly reap?: Effect.Effect<void, E>;
    } = {},
  ): Layer.Layer<
    QuarkHost,
    never,
    | Home
    | QuarkStates
    | QuarkLogs
    | QuarkSlots
    | Bindings
    | Router
    | CallAgents
    | SetupNeeds
    | Gluons
    | QuarkLaunch
    | AgentTools
    | HostJsonCheck
    | HostPorts
  > {
    return Layer.effect(QuarkHost, makeHost(options.reap));
  }
}

const makeHost = <E>(reap: Effect.Effect<void, E> | undefined) =>
  Effect.gen(function* () {
    const { path: home } = yield* Home;
    const states = yield* QuarkStates;
    const logs = yield* QuarkLogs;
    const slots = yield* QuarkSlots;
    const bindings = yield* Bindings;
    const router = yield* Router;
    const setupNeeds = yield* SetupNeeds;
    /** Starting, each apply, a restart and the stop, one after another. */
    const lane = yield* Semaphore.make(1);
    /** Providers precede their consumers; a stop walks it in reverse. */
    const order = yield* Ref.make<readonly string[]>([]);
    const patch = setupNeeds.patch;
    const { startSlot, stopSlot, statusOf, stopping, cleanup } = yield* makeSlotLifecycle;

    /** Starts a quark on its package. Nothing of a quark without a backend
     * runs: its UI or themes are ready as installed. */
    const startOne = (quark: InstalledQuark) =>
      Effect.gen(function* () {
        const id = quark.manifest.id;
        // Stopping: it doesn't start, and says so rather than "starting".
        if (yield* stopping) return yield* patch(id, { status: "stopping" });
        if (!quark.manifest.backend)
          return yield* patch(id, {
            status: "ready",
            run: "none",
            error: undefined,
            detail: undefined,
          });
        yield* startSlot(yield* slots.ensure(quark), quark);
      });
    /** Each quark that has a slot, consumers before their providers; one the
     * plan doesn't order, such as one it refuses, comes first. */
    const stopOrder = Effect.gen(function* () {
      const ordered = [...(yield* Ref.get(order))].reverse();
      const ids = (yield* slots.all).map((slot) => slot.id);
      return [...ids.filter((id) => !ordered.includes(id)), ...ordered];
    });

    const startAll = Effect.gen(function* () {
      const installed = yield* Ref.get(states.installed);
      yield* Effect.forEach(installed, (quark) => setupNeeds.refresh(identityOf(quark)), {
        concurrency: "unbounded",
        discard: true,
      });
      yield* Effect.promise(() => mkdir(home, { recursive: true, mode: 0o700 }));
      // A cache: one that can't be trimmed is only bigger, so the host goes on.
      yield* trimCompileCache(home).pipe(
        Effect.catchDefect((error) =>
          logs.matter("The quarks' compile cache couldn't be trimmed", String(error)),
        ),
        Effect.ignoreCause,
      );
      if (yield* stopping) return;
      const plan = dependencyPlan([...installed]);
      yield* Ref.set(
        order,
        plan.ordered.map((quark) => quark.manifest.id),
      );
      for (const [id, failure] of plan.errors) yield* patch(id, failure);
      for (const [id, lines] of plan.logged) for (const line of lines) yield* logs.known(id, line);
      yield* bindings.planned(plan.warnings);
      yield* bindings.refreshWarnings;
      // Consumers start alongside their providers. Their bindings stay unbound
      // until the provider is ready, exactly as they would after a provider loss.
      yield* Effect.forEach(plan.ordered, startOne, { concurrency: "unbounded", discard: true });
      if (!(yield* stopping)) yield* states.update((state) => ({ ...state, hostStatus: "ready" }));
    });

    /** `only`, when given, is the one failed quark that starts again. */
    const applyNow = (next: readonly InstalledQuark[], only?: string) =>
      Effect.gen(function* () {
        if (yield* stopping) return false;
        const current = yield* Ref.get(states.installed);
        const failed = new Set<string>();
        for (const quark of next)
          if ((yield* statusOf(quark.manifest.id)) === "failed") failed.add(quark.manifest.id);
        const { after, running, changedIds, staying, rebinding } = changeOf(
          current,
          next,
          failed,
          only,
        );
        // The plan the next set runs by: a quark it refuses doesn't run, however it ran before.
        const plan = dependencyPlan([...next]);
        const allowed = (id: string) =>
          running(after.get(id)) !== undefined && !plan.errors.has(id);
        const restarting = (id: string) => changedIds.has(id) || rebinding.has(id);
        for (const id of (yield* stopOrder).filter(restarting)) {
          const slot = yield* slots.find(id);
          if (slot) yield* stopSlot(slot, { quark: after.get(id) });
        }
        if (yield* stopping) return false;
        yield* Ref.set(states.installed, next);
        yield* Ref.set(
          order,
          plan.ordered.map((quark) => quark.manifest.id),
        );
        yield* bindings.planned(plan.warnings);
        for (const [id, lines] of plan.logged)
          if (restarting(id)) for (const line of lines) yield* logs.known(id, line);
        // A removed quark whose cleanup threw has already logged its failure;
        // once its process's exit is verified, drop its slot so published
        // state does not keep a dead descriptor around.
        for (const slot of yield* slots.all) {
          const phase = yield* SubscriptionRef.get(slot.phase);
          if (
            (running(after.get(slot.id)) === undefined && phase.kind === "off") ||
            (!after.has(slot.id) && phase.kind === "failed" && (yield* phase.process.exitVerified))
          )
            yield* slots.drop(slot.id);
        }
        const raw = yield* states.raw;
        const kept = new Map(raw.quarks.map((quark) => [quark.manifest.id, quark]));
        const phases = new Map<string, QuarkPhase>();
        for (const slot of yield* slots.all)
          phases.set(slot.id, yield* SubscriptionRef.get(slot.phase));
        const quarks: QuarkDescriptor[] = initialState([...next], raw.permissions).quarks.map(
          (descriptor) => {
            const id = descriptor.manifest.id;
            const phase = phases.get(id);
            if (phase?.kind === "failed")
              return { ...descriptor, status: "failed", error: phase.reason, detail: phase.detail };
            // One that starts again on a set that refuses it says why.
            const planned = restarting(id) ? plan.errors.get(id) : undefined;
            if (planned && descriptor.status !== "disabled") return { ...descriptor, ...planned };
            const before = kept.get(id);
            // Its run stays, and where it came from is the registry's now: a
            // package built the same from another source changes only that.
            return before && staying.some((quark) => quark.manifest.id === id) && !rebinding.has(id)
              ? { ...before, source: descriptor.source }
              : descriptor;
          },
        );
        for (const [id, phase] of phases) {
          const previous = kept.get(id);
          if (!after.has(id) && phase.kind === "failed" && previous)
            quarks.push({
              ...previous,
              status: "failed",
              error: phase.reason,
              detail: phase.detail,
            });
        }
        yield* states.update((state) => ({ ...state, quarks }));
        yield* bindings.refreshWarnings;
        yield* bindings.refreshProviderWords;
        yield* Effect.forEach(
          plan.ordered.filter(
            (quark) => restarting(quark.manifest.id) && allowed(quark.manifest.id),
          ),
          startOne,
          { concurrency: "unbounded", discard: true },
        );
        return true;
      });

    const heldProcesses = Effect.gen(function* () {
      const held: { installation: string; failure: string | undefined }[] = [];
      for (const slot of yield* slots.all) {
        const phase = yield* SubscriptionRef.get(slot.phase);
        if ("process" in phase && !(yield* phase.process.exitVerified)) {
          const closed = yield* Deferred.poll(phase.process.closed);
          const failure = Option.isSome(closed)
            ? yield* Effect.match(closed.value, {
                onFailure: ({ step, cause }) => `${step}: ${failureAccount(cause)}`,
                onSuccess: () => undefined,
              })
            : undefined;
          held.push({ installation: phase.process.identity.installation, failure });
        }
      }
      return held;
    });
    const heldInstallations = Effect.map(heldProcesses, (held) =>
      held.map(({ installation }) => installation),
    );
    const checkStopped = Effect.gen(function* () {
      const held = yield* heldProcesses;
      if (!held.length) return;
      const description = held
        .map(
          ({ installation, failure }) =>
            `${installation}: ${failure ?? "Cleanup hasn't finished."}`,
        )
        .join("\n");
      const error = stillHeld(description);
      yield* logs.matter(failureAccount(error), description);
      return yield* Effect.fail(error);
    });

    /** Stops every quark: `follows` is what comes after, which their reads
     * in flight are told (`again` for a restart of them all). */
    const stopAll = Effect.fnUntraced(function* (follows: StopFollows) {
      // A second stop waits for the one in flight, and starts nothing.
      if (yield* stopping) return yield* lane.withPermit(Effect.void);
      yield* states.update((state) => ({
        ...state,
        hostStatus: "stopping",
        quarks: state.quarks.map((quark) =>
          quark.status === "ready" ? { ...quark, status: "stopping" } : quark,
        ),
      }));
      // Nothing starts again, and a quark still starting has nothing ready to
      // clean up: it is asked to stop at once, and its group ends with it.
      const starting: Effect.Effect<string | undefined>[] = [];
      for (const slot of yield* slots.all) {
        const phase = yield* SubscriptionRef.get(slot.phase);
        if (phase.kind === "starting")
          starting.push(Effect.map(cleanup(slot, phase.process), (result) => result.failure));
      }
      // Beside the lane: the start that holds it ends once they are asked.
      const interrupted = yield* Deferred.make<readonly (string | undefined)[]>();
      const asked = Effect.flatMap(Effect.all(starting, { concurrency: "unbounded" }), (failed) =>
        Deferred.succeed(interrupted, failed),
      );
      const stopped = lane.withPermit(
        Effect.gen(function* () {
          yield* router.unwatchAll;
          const failures = (yield* Deferred.await(interrupted)).filter(
            (failure): failure is string => failure !== undefined,
          );
          // Consumers follow their providers in `order`, so walking it in
          // reverse makes each consumer's stop before its provider waits for
          // it: providers run while their consumers let go of what they hold.
          // Skip a wait that reaches back to `id`, so a dependency cycle made
          // by a live update never stalls a stop or restart.
          const installed = yield* Ref.get(states.installed);
          const stops = new Map<string, Deferred.Deferred<void>>();
          const ids = yield* stopOrder;
          for (const id of ids) stops.set(id, yield* Deferred.make<void>());
          const consumersOf = (id: string) =>
            installed
              .filter(
                (quark) =>
                  stops.has(quark.manifest.id) && quark.manifest.optionalDependencies?.[id],
              )
              .map((quark) => quark.manifest.id);
          const waitsOn = (from: string, target: string, seen = new Set<string>()): boolean => {
            if (from === target) return true;
            if (seen.has(from)) return false;
            seen.add(from);
            return consumersOf(from).some((next) => waitsOn(next, target, seen));
          };
          yield* Effect.forEach(
            ids,
            (id) =>
              Effect.gen(function* () {
                for (const consumer of consumersOf(id)) {
                  if (waitsOn(consumer, id)) continue;
                  const done = stops.get(consumer);
                  if (done) yield* Deferred.await(done);
                }
                const slot = yield* slots.find(id);
                const failure = slot ? yield* stopSlot(slot, undefined, follows) : undefined;
                if (failure) failures.push(failure);
              }).pipe(
                Effect.ensuring(
                  Deferred.succeed(stops.get(id) as Deferred.Deferred<void>, undefined),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          );
          const hostError = "One or more quarks failed to clean up";
          yield* states.update((state) => ({
            ...state,
            hostStatus: failures.length ? "failed" : "stopped",
            ...(failures.length ? { hostError } : {}),
          }));
          // A cleanup that failed is said; a process that may still write is held too.
          if ((yield* heldInstallations).length)
            yield* states.fail(`${HELD.message} ${HELD.guidance}`);
          else if (failures.length) yield* states.fail(hostError);
        }),
      );
      yield* Effect.all([asked, stopped], { concurrency: "unbounded", discard: true });
    });
    // Matter's end stops every quark, consumers before their providers.
    yield* Effect.addFinalizer(() => stopAll("quarks"));

    const start = lane.withPermit(
      Effect.gen(function* () {
        // What a Matter that died on this home left, blocked quarks among
        // them, ends before the first quark starts. What won't end is
        // logged, and quarks start beside it: that beats no quarks at all.
        if (reap) yield* Effect.ignore(reap);
        yield* startAll;
      }),
    );
    return QuarkHost.of({
      start,
      apply: (next) => lane.withPermit(applyNow(next)),
      startAgain: (id) =>
        lane.withPermit(Effect.flatMap(Ref.get(states.installed), (all) => applyNow(all, id))),
      stop: (follows = "quarks") => stopAll(follows),
      restart: (quarks) =>
        Effect.gen(function* () {
          yield* stopAll("again");
          yield* checkStopped;
          const next = quarks ?? (yield* Ref.get(states.installed));
          yield* Ref.set(states.installed, next);
          const { permissions } = yield* states.raw;
          yield* states.update(() => initialState([...next], permissions));
          yield* states.fail(undefined);
          yield* start;
        }),
      failed: (error) =>
        states.fail(error instanceof Error ? error.message : "The quark host failed"),
      quarks: Ref.get(states.installed),
      heldInstallations,
      checkStopped,
    });
  });

/** The host's whole family, over what its tier is given: Matter's home, its
 * process ledger, what it publishes (`QuarkStates`, which main builds first)
 * and the ports main provides (`HostPorts.layerNone` where main gives nothing). */
export const hostLayer = <E = never>(
  options: QuarkHostOptions & { readonly reap?: Effect.Effect<void, E> },
) =>
  QuarkHost.layer(options.reap ? { reap: options.reap } : {}).pipe(
    Layer.provideMerge(Gluons.layer),
    Layer.provideMerge(AgentTools.layer),
    Layer.provideMerge(Router.layer),
    Layer.provideMerge(Layer.mergeAll(Bindings.layer, CallAgents.layer, SetupNeeds.layer)),
    Layer.provideMerge(Layer.mergeAll(QuarkSlots.layer, QuarkLaunch.layer(options))),
    Layer.provideMerge(Layer.mergeAll(HostDeadlineWheel.layer, HostJsonCheck.layer)),
  );

/** What the host's family provides, with what it publishes and the logs it writes. */
export type HostServices = Layer.Success<ReturnType<typeof hostLayer>> | QuarkStates | QuarkLogs;
