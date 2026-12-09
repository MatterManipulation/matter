import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Home } from "../home/home.ts";
import { compileCacheOf } from "../home/home-path.ts";
import type { ProcessRecords } from "../home/processes.ts";
import type { InstalledQuark } from "../home/registry.ts";
import type { ProcessLedger } from "../owned-process.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { HostDeadlineWheel } from "./deadline-wheel.ts";
import { type HostPorts, SecretRequests } from "./ports.ts";
import {
  type ConfirmationRefusal,
  openQuarkProcess,
  type QuarkProcess,
  type QuarkProcessEvents,
  type QuarkProcessLaunch,
} from "./process-handle.ts";

/** How the host's quark processes start. */
export interface QuarkHostOptions {
  readonly launch: QuarkProcessLaunch;
  /** Matter's one record of the processes it starts, whose commands record theirs. */
  readonly processes: Pick<ProcessRecords, "track">;
  readonly activationMs?: number;
}

/** What a quark's process is opened with: its package, what it asks of the
 * host, and the refusal its cards check. */
export class QuarkLaunch extends Context.Service<
  QuarkLaunch,
  {
    readonly open: (
      quark: InstalledQuark,
      events: QuarkProcessEvents,
      refusal: ConfirmationRefusal,
    ) => Effect.Effect<QuarkProcess, never, Scope.Scope | SecretRequests>;
    readonly activationMs: number;
  }
>()("@matter/QuarkLaunch") {
  /** Processes as Matter starts them: each in its own group, recorded in the
   * ledger, keeping what it compiled for the next (`compile-cache.ts`). */
  static layer(
    options: QuarkHostOptions,
  ): Layer.Layer<
    QuarkLaunch,
    never,
    Home | ProcessLedger | HostDeadlineWheel | Exclude<HostPorts, SecretRequests>
  > {
    return Layer.effect(
      QuarkLaunch,
      Effect.gen(function* () {
        const { path: home } = yield* Home;
        const wheel = yield* HostDeadlineWheel;
        // Without the store, each run's own (`spawn`) being the one it asks,
        // and without this layer's scope: a run's process lives in the scope
        // its slot opens it in.
        const context = Context.omit(
          SecretRequests,
          Scope.Scope,
        )(yield* Effect.context<ProcessLedger | Exclude<HostPorts, SecretRequests>>());
        const { launch } = options;
        const env = {
          ...(launch.env ?? globalThis.process.env),
          NODE_COMPILE_CACHE: compileCacheOf(home),
        };
        return QuarkLaunch.of({
          open: (quark, events, refusal) =>
            openQuarkProcess(
              quark,
              { ...launch, env },
              events,
              refusal,
              options.processes,
              wheel,
            ).pipe(Effect.provide(context)),
          activationMs: options.activationMs ?? QUARK_LIMITS.activationMs,
        });
      }),
    );
  }
}
