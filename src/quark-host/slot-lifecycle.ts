import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf } from "../contract/quark-identity.ts";
import { Home } from "../home/home.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { failureAccount, failureOf } from "../sdk/errors.ts";
import { Bindings } from "./bindings.ts";
import { CallAgents } from "./call-agents.ts";
import { followsStop, type StopFollows } from "./failures.ts";
import { JsonCheck } from "./json-check.ts";
import { OwnAgents, SecretRequests } from "./ports.ts";
import { type Ended, type QuarkProcess, StartEnded } from "./process-handle.ts";
import { QuarkLaunch } from "./quark-launch.ts";
import { QuarkLogs } from "./quark-log.ts";
import { type QuarkPhase, QuarkSlots, type Slot } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";
import { hostStops, Router } from "./router.ts";
import { type AgentNotes, makeRunEvents } from "./run-events.ts";
import { SetupNeeds } from "./setup-needs.ts";

/** Starts of quarks a millisecond of the host's time makes room for: more than any host makes.
 * A run stays a number, as the wire's `run` is (`Schema.Int`), and stays a safe integer for
 * millisecond stamps until the year 2255. */
const RUNS_PER_MS = 1000;

/** What a process that died printed, or the stack it reported. */
const traceOf = (ended: Ended | undefined) => (ended?.kind === "died" ? ended.trace : undefined);

/**
 * Each slot's start and stop, for the host (`quark-host.ts`): a slot's start
 * and stop are uninterruptible under its own lane, each from the phase the
 * one before left; a process that ends unasked moves its slot (its watcher).
 * Every phase change says what it means at once (`changed`): its log line,
 * the quark's status, and its bindings.
 */
export const makeSlotLifecycle = Effect.gen(function* () {
  const { path: home } = yield* Home;
  const states = yield* QuarkStates;
  const logs = yield* QuarkLogs;
  const slots = yield* QuarkSlots;
  const bindings = yield* Bindings;
  const router = yield* Router;
  const setupNeeds = yield* SetupNeeds;
  const callAgents = yield* CallAgents;
  const launch = yield* QuarkLaunch;
  const secrets = yield* SecretRequests;
  const agents = yield* OwnAgents;
  /** Where each run's scope lives: forked now, before the host registers
   * its ordered stop, so it closes after that stop has asked each quark to
   * end, as quitting releases what came last first. */
  const runScopes = yield* Scope.fork(yield* Effect.scope);
  const watchers = yield* FiberSet.make<void>();
  /** Every start of a quark's process takes the next number, so a window tells a restart from it.
   * They count on from this start of the host's time, so a page that outlives a start of Matter
   * meets no number twice (`RUNS_PER_MS`). */
  const runs = yield* Ref.make((yield* Clock.currentTimeMillis) * RUNS_PER_MS);
  const notes: AgentNotes = yield* Ref.make<ReadonlyMap<string, readonly number[]>>(new Map());
  const eventsOf = yield* makeRunEvents;
  const inputs = new JsonCheck();
  const stopping = Effect.map(states.raw, hostStops);
  const patch = setupNeeds.patch;
  const statusOf = (id: string) =>
    Effect.map(states.raw, (raw) => raw.quarks.find((quark) => quark.manifest.id === id)?.status);
  const endOf = (process: QuarkProcess) =>
    Effect.flatMap(Deferred.poll(process.ended), (done) =>
      Option.isSome(done) ? Effect.map(done.value, Option.some) : Effect.succeedNone,
    ).pipe(Effect.map(Option.getOrUndefined));

  /** What each change of a quark's phase means: its log line, its status,
   * and its bindings, as a provider and as a consumer. */
  const changed = (slot: Slot, from: QuarkPhase, to: QuarkPhase) =>
    Effect.gen(function* () {
      const { id } = slot;
      const quark = yield* Ref.get(slot.quark);
      const version = `${quark.manifest.version} (${quark.revision.slice(0, 12)})`;
      const stops = yield* stopping;
      switch (to.kind) {
        case "starting":
          yield* logs.known(id, `starting ${version}`);
          // What a process needs set up is its own: a new one says again.
          yield* patch(id, {
            status: "starting",
            run: yield* Ref.updateAndGet(runs, (run) => run + 1),
            error: undefined,
            detail: undefined,
            setup: undefined,
          });
          break;
        case "ready":
          yield* logs.known(id, "ready");
          yield* patch(id, {
            status: stops ? "stopping" : "ready",
            error: undefined,
            detail: undefined,
          });
          if (!stops && agents.ready) {
            const running = to.process;
            yield* FiberSet.run(
              watchers,
              Effect.raceFirst(
                agents
                  .ready(identityOf(quark), quark.manifest.title)
                  .pipe(
                    Effect.catchCause((cause) =>
                      Cause.hasInterruptsOnly(cause)
                        ? Effect.void
                        : Effect.logWarning(
                            `${quark.manifest.title}'s agents couldn't reopen: ${failureAccount(Cause.squash(cause))}`,
                          ),
                    ),
                  ),
                Effect.asVoid(Deferred.await(running.ended)),
              ),
            );
          }
          break;
        case "stopping":
          yield* logs.known(id, "stopping");
          yield* patch(id, { status: "stopping", setup: undefined });
          break;
        case "off":
          // Outside a stop its status is what comes next: disabled, removed,
          // or starting again. In a stop it is stopping, as every quark is.
          yield* logs.known(id, "stopped");
          if (stops) yield* patch(id, { status: "stopping", setup: undefined });
          else if ((yield* states.raw).quarks.some((each) => each.manifest.id === id && each.setup))
            yield* patch(id, { setup: undefined });
          break;
        case "failed":
          yield* logs.known(
            id,
            `failed: ${to.detail}`,
            "process" in from ? traceOf(yield* endOf(from.process)) : undefined,
          );
          yield* patch(id, {
            status: "failed",
            error: to.reason,
            detail: to.detail,
            setup: undefined,
          });
          break;
      }
      yield* bindings.changed(id, from, to);
    });
  const set = (slot: Slot, next: QuarkPhase) =>
    Effect.flatMap(SubscriptionRef.getAndSet(slot.phase, next), (from) =>
      changed(slot, from, next),
    );
  const fail = (slot: Slot, failed: Extract<QuarkPhase, { kind: "failed" }>) =>
    Effect.flatMap(SubscriptionRef.get(slot.phase), (phase) =>
      phase.kind === "failed" ? Effect.void : set(slot, failed),
    );
  /** Asks the process to stop: whether its end is verified, and why its
   * cleanup failed, if it did. `follows`: what comes after, for its calls in
   * flight; a failed process or one whose start ended has none. */
  const cleanup = (slot: Slot, process: QuarkProcess, follows: StopFollows = "quarks") =>
    process.stop(follows).pipe(
      Effect.map((failure) => ({ verified: true as const, failure })),
      Effect.catch((error) => {
        const failure = failureAccount(error);
        return Effect.as(
          fail(slot, {
            kind: "failed",
            reason: "It didn't stop cleanly",
            detail: failure,
            process,
          }),
          {
            verified: false as const,
            failure,
          },
        );
      }),
    );
  /** Where a stop leaves the slot, given why its cleanup failed, if it did. */
  const stopped = (
    failure: string | undefined,
    process: QuarkProcess,
    next?: { readonly quark: InstalledQuark | undefined },
  ): QuarkPhase =>
    failure
      ? {
          kind: "failed",
          reason: "It didn't stop cleanly",
          detail: `Cleanup failed: ${failure}`,
          process,
        }
      : { kind: "off", ...(next ? { next } : {}) };

  /** A process for a slot's quark, routing through the host: it hears, for
   * as long as its run lasts, what is its own to hear. */
  const spawn = (slot: Slot, quark: InstalledQuark) =>
    Effect.gen(function* () {
      const { id } = slot;
      const identity = identityOf(quark);
      // The slot holds the run, its process and what it hears, in its own scope.
      const run = yield* Scope.fork(runScopes);
      const self = yield* Deferred.make<QuarkProcess>();
      const events = eventsOf(slot, quark, self, inputs, notes);
      const process = yield* launch
        .open(quark, events, (permission) => router.notAllowed(quark, permission))
        .pipe(
          // What it sets or deletes is a need it may no longer have.
          Effect.provideService(
            SecretRequests,
            SecretRequests.of({
              request: (asker, request) =>
                secrets
                  .request(asker, request)
                  .pipe(
                    Effect.tap(() =>
                      request.action === "get" ? Effect.void : setupNeeds.refresh(asker),
                    ),
                  ),
              hear: secrets.hear,
            }),
          ),
          Scope.provide(run),
        );
      yield* Deferred.succeed(self, process);
      let seen = (yield* SubscriptionRef.get(states.seen)).has(id);
      yield* Effect.all(
        [
          bindings.hear(id, process),
          callAgents.hear(id, process),
          states.grantsHeard((grants) =>
            process.tell.permissions(grants.installations[quark.installation] ?? {}),
          ),
          states.seenHeard((ids) => {
            if (ids.has(id) === seen) return;
            seen = ids.has(id);
            process.tell.seen(seen);
          }),
          secrets.hear(identity, (key) => process.tell.secretSet(key)),
          agents.hear(identity, (event) => process.tell.agentsNews(event)),
        ],
        { discard: true },
      ).pipe(Scope.provide(run));
      // Its end without Matter asking moves its slot; its run closed, its scope goes.
      yield* FiberSet.run(
        watchers,
        Effect.flatMap(Deferred.await(process.ended), (how) =>
          how.kind === "stopped" ? Effect.void : endedUnasked(slot, process, how.reason),
        ),
      );
      yield* FiberSet.run(
        watchers,
        Effect.andThen(Effect.exit(Deferred.await(process.closed)), Scope.close(run, Exit.void)),
      );
      return process;
    });
  /** An unexpected death stays owned and visible: the person reads that it
   * stopped, its log why. */
  const endedUnasked = (slot: Slot, process: QuarkProcess, detail: string) =>
    Effect.gen(function* () {
      const failed: QuarkPhase = {
        kind: "failed",
        reason: "It stopped unexpectedly",
        detail,
        process,
      };
      const from = yield* SubscriptionRef.modify(slot.phase, (phase) =>
        phase.kind === "ready" && phase.process === process ? [phase, failed] : [undefined, phase],
      );
      if (!from) return;
      yield* changed(slot, from, failed);
      yield* router.providerGone(slot.id);
    });
  /** Starts the process with the host's plan for the quark: answers it started. */
  const begin = (slot: Slot, quark: InstalledQuark, process: QuarkProcess) =>
    Effect.gen(function* () {
      yield* setupNeeds.refresh(process.identity);
      // Before its package loads, and before its grants are read. Main routes
      // a consumer's calls by them; the quark reads them as they stand.
      const connections = yield* bindings.providersFor(quark);
      const raw = yield* states.raw;
      return yield* process.ready({
        home,
        connections,
        grants: raw.permissions.installations[quark.installation] ?? {},
        seen: (yield* SubscriptionRef.get(states.seen)).has(slot.id),
        activationMs: launch.activationMs,
      });
    });

  /** Starts `quark` in its slot unless a process already runs there; answers once it is ready or failed. */
  const startSlot = (slot: Slot, quark: InstalledQuark) =>
    slot.lane
      .withPermit(
        Effect.gen(function* () {
          if (yield* stopping) return;
          const phase = yield* SubscriptionRef.get(slot.phase);
          // A failed process still owns its writers until their exit is verified.
          if (phase.kind === "failed") {
            const result = yield* cleanup(slot, phase.process);
            if (!result.verified) return;
          } else if ("process" in phase) return;
          if (yield* stopping) return;
          yield* Ref.set(slot.quark, quark);
          const process = yield* spawn(slot, quark);
          yield* set(slot, { kind: "starting", process });
          const started = yield* Effect.exit(begin(slot, quark, process));
          const asked = yield* Deferred.isDone(process.stopAsked);
          if (Exit.isSuccess(started) && !asked) {
            yield* set(slot, { kind: "ready", process: started.value });
            // What waits for it binds, before the start answers.
            if ((yield* slots.callable(slot.id, false)) === started.value)
              yield* bindings.connectDependents(slot.id);
            return;
          }
          if (Exit.isFailure(started) && !asked) {
            const raised = Cause.squash(started.cause);
            const failure = failureOf(raised);
            // A coded failure is the quark's own words for the person;
            // anything else it threw is for its log.
            const reason = failure.code
              ? [failure.message, failure.guidance].filter(Boolean).join("\n")
              : "It couldn't start";
            const killed = yield* Effect.exit(process.kill());
            const account = raised instanceof StartEnded ? raised.reason : failureAccount(raised);
            const detail = `${account}${Exit.isFailure(killed) ? `; ${failureAccount(Cause.squash(killed.cause))}` : ""}`;
            const { code } = failure;
            yield* fail(slot, {
              kind: "failed",
              reason,
              detail,
              process,
              ...(code ? { cause: { ...failure, code } } : {}),
            });
            return;
          }
          const result = yield* cleanup(slot, process);
          if (result.verified) yield* set(slot, stopped(result.failure, process));
        }),
      )
      .pipe(Effect.uninterruptible);
  /** Stops the slot's process, after whatever runs there now; answers why
   * its cleanup failed, if it did. `next`, for a change of the running set;
   * `follows`, what comes after, by `next` unless the host's stop says. */
  const stopSlot = (
    slot: Slot,
    next?: { readonly quark: InstalledQuark | undefined },
    follows: StopFollows = followsStop(next),
  ) =>
    slot.lane
      .withPermit(
        Effect.gen(function* () {
          const phase = yield* SubscriptionRef.get(slot.phase);
          if (phase.kind === "failed") {
            const result = yield* cleanup(slot, phase.process);
            if (result.verified && !result.failure) yield* set(slot, { kind: "off" });
            return result.failure;
          }
          if (phase.kind !== "ready") return undefined;
          const { process } = phase;
          yield* set(slot, { kind: "stopping", process, ...(next ? { next } : {}) });
          // What uses the quark lets go of it before it is asked to stop.
          yield* router.providerGone(slot.id);
          yield* bindings.providerGone(slot.id);
          const died = yield* Deferred.isDone(process.ended);
          const result = yield* cleanup(slot, process, follows);
          if (!result.verified) return result.failure;
          const failure =
            result.failure ?? (died ? (yield* Deferred.await(process.ended)).reason : undefined);
          yield* set(slot, stopped(failure, process, next));
          return failure;
        }),
      )
      .pipe(Effect.uninterruptible);

  return { startSlot, stopSlot, statusOf, stopping, cleanup };
});
