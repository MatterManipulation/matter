import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { InstalledQuark } from "../home/registry.ts";
import type { MatterState } from "../sdk/contracts.ts";
import {
  type DependencyConnection,
  dependencyUnavailable,
  type ProviderName,
} from "../sdk/dependency-unavailable.ts";
import { binds, misfit, misfitRefusal, routesOf } from "./dependencies.ts";
import type { QuarkProcess } from "./process-handle.ts";
import { type ProviderState, undeclaredInterface } from "./process-protocol.ts";
import type { QuarkPhase } from "./quark-slot.ts";
import { QuarkSlots } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";

/** Who binds whom, as the running set and each quark's phase leave it. */
interface Bound {
  /** Provider -> the consumers whose bindings it takes once it is ready. */
  readonly dependents: ReadonlyMap<string, ReadonlySet<string>>;
  /** Consumer -> provider -> its binding's state, title and refusal, as its process has them. */
  readonly connections: ReadonlyMap<string, Readonly<Record<string, ProviderState>>>;
  /** The plan's warnings for each quark, as the running set was planned. */
  readonly planWarnings: ReadonlyMap<string, readonly string[]>;
}

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};

/**
 * Consumers and the providers they use: whom each provider binds once it is
 * ready, and each binding's state, as a consumer's process is told it. It
 * changes only as a quark's phase changes (`changed`) and as the running set
 * is planned; a consumer's process hears its providers for as long as its
 * run lasts (`hear`).
 */
export class Bindings extends Context.Service<
  Bindings,
  {
    /** What a consumer's process is told of each provider it declared, as it
     * starts, and the consumers each compatible provider binds once it is
     * ready. A running provider that doesn't offer what it was built for is
     * never bound for this run, and the consumer's calls through it say why. */
    readonly providersFor: (
      quark: InstalledQuark,
    ) => Effect.Effect<Readonly<Record<string, ProviderState>>>;
    /** A consumer's process hears its providers for the scope it is asked in. */
    readonly hear: (
      consumer: string,
      process: QuarkProcess,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** What a change of a quark's phase means for its bindings, as a
     * provider and as a consumer. */
    readonly changed: (id: string, from: QuarkPhase, to: QuarkPhase) => Effect.Effect<void>;
    /** A provider stopped or failed: its consumers read it unavailable. */
    readonly providerGone: (provider: string) => Effect.Effect<void>;
    /** A provider is ready: every running consumer waiting for it reads it connected. */
    readonly connectDependents: (provider: string) => Effect.Effect<void>;
    /** The running set was planned again: its warnings, and each consumer's
     * providers by their titles and refusals as they are now. */
    readonly planned: (warnings: ReadonlyMap<string, readonly string[]>) => Effect.Effect<void>;
    /** The warnings each quark shows: the plan's, and a provider that failed. */
    readonly refreshWarnings: Effect.Effect<void>;
    /** Tells each running consumer what changed of its providers' titles and refusals. */
    readonly refreshProviderWords: Effect.Effect<void>;
    /** The interface route a consumer may reach at `provider`: one its
     * manifest declares it uses, of a provider it can bind. Its process is
     * the quark's code, so what it names is checked here. */
    readonly usedRoute: (
      consumer: InstalledQuark,
      provider: string,
      service: string,
    ) => Effect.Effect<void, Error>;
    /** Why a consumer can't reach `provider` now, as its calls through it are told. */
    readonly unavailable: (
      consumer: string,
      provider: string,
      mayHaveRun: boolean,
    ) => Effect.Effect<Error>;
  }
>()("@matter/Bindings") {
  static readonly layer: Layer.Layer<Bindings, never, QuarkStates | QuarkSlots> = Layer.effect(
    Bindings,
    Effect.gen(function* () {
      const states = yield* QuarkStates;
      const slots = yield* QuarkSlots;
      const bound = yield* Ref.make<Bound>({
        dependents: new Map(),
        connections: new Map(),
        planWarnings: new Map(),
      });
      /** Each consumer's process, while its run lasts. */
      const hearing = yield* Ref.make<ReadonlyMap<string, QuarkProcess>>(new Map());
      const installed = Ref.get(states.installed);
      const statusIn = (state: MatterState, id: string) =>
        state.quarks.find((quark) => quark.manifest.id === id)?.status;
      /** A quark by its ID, and by its title while it is installed. */
      const providerName = (all: readonly InstalledQuark[], id: string): ProviderName => {
        const title = all.find((quark) => quark.manifest.id === id)?.manifest.title;
        return title === undefined ? { id } : { id, title };
      };
      /** How a consumer's process names a provider, and why Matter won't bind
       * it this run, if it won't, by the quarks as installed now. */
      const providerWord = (
        all: readonly InstalledQuark[],
        consumer: InstalledQuark,
        providerId: string,
      ): Omit<ProviderState, "connection"> => {
        const provider = all.find((candidate) => candidate.manifest.id === providerId);
        if (!provider) return {};
        const wrong =
          provider.enabled && !provider.error
            ? misfit(consumer.manifest, provider.manifest)
            : undefined;
        const refused =
          wrong && misfitRefusal(wrong, consumer.manifest.title, provider.manifest.title);
        return {
          title: provider.manifest.title,
          ...(refused
            ? { refused: { message: refused.message, agentGuidance: refused.agentGuidance } }
            : {}),
        };
      };
      const tell = (consumer: string, record: Readonly<Record<string, ProviderState>>) =>
        Effect.map(Ref.get(hearing), (all) => all.get(consumer)?.tell.providers({ ...record }));
      const setConnection = (consumer: string, provider: string, state: DependencyConnection) =>
        Effect.gen(function* () {
          const record = (yield* Ref.get(bound)).connections.get(consumer);
          const now = record?.[provider];
          if (!record || !now || now.connection === state) return;
          const next = { ...record, [provider]: { ...now, connection: state } };
          yield* Ref.update(bound, (all) => ({
            ...all,
            connections: new Map(all.connections).set(consumer, next),
          }));
          yield* tell(consumer, next);
        });
      const consumersOf = (provider: string) =>
        Effect.map(Ref.get(bound), (all) => [...(all.dependents.get(provider) ?? [])]);
      const providerGone = (provider: string) =>
        Effect.flatMap(consumersOf(provider), (consumers) =>
          Effect.forEach(
            consumers,
            (consumer) => setConnection(consumer, provider, "unavailable"),
            {
              discard: true,
            },
          ),
        );
      const refreshWarnings = Effect.gen(function* () {
        const all = yield* installed;
        const { planWarnings } = yield* Ref.get(bound);
        const raw = yield* states.raw;
        const failed = (id: string) => statusIn(raw, id) === "failed";
        // Shown to the person: each provider by its title.
        const named = (id: string) => providerName(all, id).title ?? `the ${id} quark`;
        let changed = false;
        const quarks = raw.quarks.map((descriptor) => {
          const quark = all.find((candidate) => candidate.manifest.id === descriptor.manifest.id);
          const warnings = new Set(planWarnings.get(descriptor.manifest.id) ?? []);
          for (const providerId of Object.keys(quark?.manifest.optionalDependencies ?? {}))
            if (failed(providerId))
              warnings.add(`Optional quark failed to start: ${named(providerId)}`);
          const next = warnings.size ? [...warnings] : undefined;
          if (JSON.stringify(next) === JSON.stringify(descriptor.warnings)) return descriptor;
          changed = true;
          return next ? { ...descriptor, warnings: next } : { ...descriptor, warnings: undefined };
        });
        if (changed) yield* states.update((state) => ({ ...state, quarks }));
      });
      const refreshProviderWords = Effect.gen(function* () {
        const all = yield* installed;
        for (const [consumerId, record] of (yield* Ref.get(bound)).connections) {
          const consumer = all.find((quark) => quark.manifest.id === consumerId);
          if (!consumer) continue;
          const next = Object.fromEntries(
            Object.entries(record).map(([id, { connection }]) => [
              id,
              { connection, ...providerWord(all, consumer, id) },
            ]),
          );
          if (isDeepStrictEqual(next, record)) continue;
          yield* Ref.update(bound, (now) => ({
            ...now,
            connections: new Map(now.connections).set(consumerId, next),
          }));
          yield* tell(consumerId, next);
        }
      });
      return Bindings.of({
        providersFor: (quark) =>
          Effect.gen(function* () {
            const all = yield* installed;
            const raw = yield* states.raw;
            const consumer = quark.manifest.id;
            const declared = Object.keys(quark.manifest.optionalDependencies ?? {});
            const connections: Record<string, ProviderState> = {};
            const binding: string[] = [];
            for (const providerId of declared) {
              const provider = all.find((candidate) => candidate.manifest.id === providerId);
              const compatible = binds(quark.manifest, provider);
              const status = statusIn(raw, providerId);
              const available = compatible && status !== "failed" && status !== "unavailable";
              const ready = available && (yield* slots.callable(providerId, false)) !== undefined;
              connections[providerId] = {
                connection: ready ? "connected" : available ? "connecting" : "unavailable",
                ...providerWord(all, quark, providerId),
              };
              // A provider that failed stays registered: a replacement package binds it.
              if (compatible) binding.push(providerId);
            }
            yield* Ref.update(bound, (now) => {
              const dependents = new Map(now.dependents);
              for (const providerId of binding)
                dependents.set(
                  providerId,
                  new Set([...(dependents.get(providerId) ?? []), consumer]),
                );
              return {
                ...now,
                dependents,
                connections: new Map(now.connections).set(consumer, connections),
              };
            });
            return connections;
          }),
        hear: (consumer, process) =>
          Effect.acquireRelease(
            Ref.update(hearing, (all) => new Map(all).set(consumer, process)),
            () =>
              Ref.update(hearing, (all) =>
                all.get(consumer) === process ? without(all, consumer) : all,
              ),
          ),
        changed: (id, from, to) =>
          Effect.gen(function* () {
            // Consumers that outlived its last process wait for this one.
            if (to.kind === "starting")
              for (const consumer of yield* consumersOf(id))
                yield* setConnection(consumer, id, "connecting");
            if (!("process" in from) || from.kind === "failed") return;
            if (to.kind !== "failed" && "process" in to) return;
            // A provider that stopped let its consumers go first; one that
            // ended without asking does so now, and one that never started
            // leaves them unavailable.
            if (from.kind === "starting")
              for (const consumer of yield* consumersOf(id))
                yield* setConnection(consumer, id, "unavailable");
            else if (from.kind !== "stopping") yield* providerGone(id);
            // A consumer that went binds nothing.
            yield* Ref.update(bound, (now) => ({
              ...now,
              dependents: new Map(
                [...now.dependents].map(([provider, consumers]) => [
                  provider,
                  new Set([...consumers].filter((consumer) => consumer !== id)),
                ]),
              ),
              connections: without(now.connections, id),
            }));
            yield* refreshWarnings;
          }),
        providerGone,
        connectDependents: (provider) =>
          Effect.gen(function* () {
            const live = yield* Ref.get(hearing);
            for (const consumer of yield* consumersOf(provider)) {
              const process = live.get(consumer);
              if (!process || (yield* Deferred.isDone(process.ended))) continue;
              yield* setConnection(consumer, provider, "connected");
            }
            yield* refreshWarnings;
          }),
        planned: (planWarnings) => Ref.update(bound, (now) => ({ ...now, planWarnings })),
        refreshWarnings,
        refreshProviderWords,
        usedRoute: (consumer, provider, service) =>
          Effect.gen(function* () {
            const consumerId = consumer.manifest.id;
            const declared = consumer.manifest.optionalDependencies?.[provider];
            if (!declared || !routesOf(declared).includes(service))
              return yield* Effect.fail(undeclaredInterface(provider, service));
            const now = yield* Ref.get(bound);
            // One that doesn't offer what the consumer was built for isn't bound.
            if (!now.dependents.get(provider)?.has(consumerId))
              return yield* Effect.fail(
                dependencyUnavailable(
                  providerName(yield* installed, provider),
                  "unavailable",
                  false,
                  now.connections.get(consumerId)?.[provider]?.refused,
                ),
              );
          }),
        unavailable: (consumer, provider, mayHaveRun) =>
          Effect.gen(function* () {
            const now = yield* Ref.get(bound);
            return dependencyUnavailable(
              providerName(yield* installed, provider),
              now.connections.get(consumer)?.[provider]?.connection === "connecting"
                ? "connecting"
                : "unavailable",
              mayHaveRun,
            );
          }),
      });
    }),
  );
}
