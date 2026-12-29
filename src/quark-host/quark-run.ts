import { quarkConfirm } from "./quark-confirm.ts";
// What a quark's run provides its `start` and handlers: Matter's parts as
// services, over the channel's native requests. The quark's process builds
// it for each run, and `@matter/testing`'s startQuark builds the same over a
// recording stand-in for main, so a test's quark meets the services Matter's does.

import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Implementation, QuarkDefinition } from "../sdk/backend/quark.ts";
import { Agents, Poller, Processes, Quark, Settings, State, Web } from "../sdk/backend/services.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { AnyContractVersion } from "../sdk/public-interface.ts";
import type { AnyService } from "../sdk/service.ts";
import { agentsOf } from "./agents-service.ts";
import { pollerOf } from "./poller.ts";
import { processesOf } from "./processes.ts";
import { agentsTell, type Native, nativesOf, type World } from "./quark-natives.ts";
import { quarkSettings } from "./quark-settings.ts";
import { quarkState } from "./quark-state.ts";
import { usesOf } from "./quark-uses.ts";

/** The defects already in a quark's log: one a parent joins and dies of
 * too is written once. */
const written = new WeakSet<object>();

// Effect keeps a joined Die reason, even when it annotates a new cause.
const defectKey = (reason: Cause.Die) =>
  typeof reason.defect === "object" && reason.defect !== null ? reason.defect : reason;

const writtenDefect = (reason: Cause.Reason<unknown>) =>
  Cause.isDieReason(reason) && written.has(defectKey(reason));

/** Whether the quark's log has `cause` already: each of its defects was
 * written as a fiber's, and it holds nothing else but interrupts. A call or
 * start that answers it then writes its own line without the cause again. */
export const inLogAlready = (cause: Cause.Cause<unknown>) =>
  Cause.hasDies(cause) &&
  cause.reasons.every((reason) => writtenDefect(reason) || Cause.isInterruptReason(reason));

/** Hears the end of every fiber the run's work starts, however it was forked
 * (Effect reads this from each fiber's context at its end, and a fork
 * inherits it): one that died is written to the quark's log with its cause,
 * at the first fiber the defect ends. Effect keeps no record of whether
 * anyone joins a fiber, so a defect a parent joins is written here too, once.
 * An interrupt, or a failure the quark declared, is no defect. */
const deathsLogged: Metric.FiberRuntimeMetricsService = {
  recordFiberStart: () => {},
  recordFiberEnd: (context, exit) => {
    if (Exit.isSuccess(exit)) return;
    const unwritten = exit.cause.reasons.filter(
      (reason) => Cause.isDieReason(reason) && !writtenDefect(reason),
    );
    if (!unwritten.length) return;
    for (const reason of unwritten) written.add(defectKey(reason as Cause.Die));
    // At once, in the fiber's own context, whose logger is the quark's.
    Effect.runForkWith(context)(Effect.logError("A fiber of the quark's died", exit.cause));
  },
};

export const runLayer = (run: {
  readonly id: string;
  readonly dataDir: string;
  readonly native: Native;
  readonly world: World;
  readonly web: Web["Service"];
  readonly uses: readonly AnyContractVersion[];
  /** The run's scope, which ends the run's forks. */
  readonly scope: Scope.Scope;
}) =>
  Layer.mergeAll(
    Layer.succeedContext(nativesOf(run.native, run.world)),
    Layer.succeedContext(usesOf(run.native, run.world, run.uses)),
    Layer.succeed(Processes, processesOf(run.native)),
    Layer.succeed(Web, run.web),
    Layer.succeed(State, quarkState(run.dataDir)),
    Layer.succeed(Poller, pollerOf(run.world.seen)),
    Layer.succeed(Metric.FiberRuntimeMetrics, deathsLogged),
    Layer.effect(
      Agents,
      Effect.map(agentsOf(run.native, run.world), (own) => ({
        ...own,
        tell: agentsTell(run.native),
        changes: Stream.fromPubSub(run.world.callAgents),
      })),
    ),
    Layer.succeed(Quark, {
      ...quarkConfirm(run.native),
      id: run.id,
      dataDir: run.dataDir,
      // Work for the run, in the run's scope, which its end interrupts.
      // Nothing waits on it, so a failure no one would hear goes to the
      // quark's log; a defect is written as any fiber's (`deathsLogged`).
      background: (work) =>
        work.pipe(
          Effect.tapCause((cause) =>
            Cause.hasInterruptsOnly(cause) || Cause.hasDies(cause)
              ? Effect.void
              : Effect.logError("Work the quark forked failed", cause),
          ),
          Effect.provideService(Scope.Scope, run.scope),
          Effect.forkIn(run.scope),
        ),
      allowed: (permission) =>
        Effect.map(SubscriptionRef.get(run.world.grants), (grants) => grants[permission] === true),
    }),
  );

/** A run of `definition`'s own on `run`'s services, in `scope`: its settings
 * and its layer, with `over` in place of any of either, then its `start`. */
export const startIn = Effect.fnUntraced(function* (
  run: Layer.Layer<never>,
  definition: QuarkDefinition,
  scope: Scope.Scope,
  over?: Layer.Any,
) {
  const services = (yield* Layer.buildWithScope(run, scope)) as Context.Context<never>;
  const settings = yield* quarkSettings(definition).pipe(
    Effect.provideContext(services as Context.Context<State>),
    Effect.provideService(Scope.Scope, scope),
  );
  // What the quark's layer and `start` need is what the run provides, and
  // they fail only with CodedFailure: `defineQuark` checks both. The SDK
  // declares what they need as any (QuarkSpec), erased for every quark.
  let layers = Layer.mergeAll(
    Layer.succeedContext(services),
    Layer.succeed(Settings, settings.settings),
  ) as Layer.Layer<never, CodedFailure>;
  for (const layer of [definition.provide, over])
    if (layer) layers = Layer.provideMerge(layer as Layer.Layer<never, CodedFailure>, layers);
  const context = yield* Layer.buildWithScope(layers, scope);
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off
  const implemented = (yield* (definition.start as Effect.Effect<unknown, CodedFailure>).pipe(
    Effect.provideContext(context),
    Effect.provideService(Scope.Scope, scope),
  )) as readonly Implementation<AnyService, unknown>[];
  return {
    context,
    implemented: settings.implementation ? [...implemented, settings.implementation] : implemented,
  };
});
