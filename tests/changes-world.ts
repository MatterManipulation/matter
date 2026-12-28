import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { onTestFinished } from "vitest";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Permissions } from "../src/home/permissions.ts";
import { type InstalledQuark, InstalledQuarks } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { Repositories } from "../src/installer/repositories.ts";
import { InstallProgress } from "../src/installer/status.ts";
import type { StopFollows } from "../src/quark-host/failures.ts";
import { stillHeld } from "../src/quark-host/failures.ts";
import { QuarkHost } from "../src/quark-host/quark-host.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Agent } from "../src/server/agent.ts";
import { AgentSecrets } from "../src/server/agent-secrets.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Kit } from "../src/server/kit.ts";
import { QuarkChanges } from "../src/server/quark-changes.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { QuarkSet } from "../src/server/quarks.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { ServedPackages } from "../src/server/served-packages.ts";
import { Looks } from "../src/server/themes.ts";

/** A quark as the registry would load it, by its ID alone. */
export const quark = (id: string) =>
  ({
    manifest: { id },
    installation: id,
    enabled: true,
    revision: id.repeat(64).slice(0, 64),
    source: { kind: "folder", path: `/quarks/${id}` },
  }) as InstalledQuark;

/** What the world's host does: the set it takes, and what still holds a process. */
export interface WorldHost {
  readonly apply?: (
    quarks: readonly InstalledQuark[],
    states: QuarkStates["Service"],
  ) => Effect.Effect<boolean>;
  readonly held?: Effect.Effect<readonly string[]>;
  /** What each stop of every quark was told follows it, in order. */
  readonly stops?: StopFollows[];
}

/** The services a change only passes through: the kit is ready, and nothing
 * is painted, held or cloned. */
export const quietServices = Layer.mergeAll(
  Layer.effect(
    Kit,
    Effect.gen(function* () {
      return {
        packages: Effect.succeed(""),
        state: yield* SubscriptionRef.make({ status: "ready" as const }),
        workshopProblem: yield* SubscriptionRef.make(undefined),
        startWorkshop: () => Effect.void,
        workshopChanged: () => Effect.void,
      } as unknown as Kit["Service"];
    }),
  ),
  Layer.succeed(Looks, { refresh: () => Effect.void } as unknown as Looks["Service"]),
  Layer.succeed(AgentSecrets, {
    across: (_quarks: unknown, take: Effect.Effect<unknown>) => take,
    changed: () => Effect.void,
  } as unknown as AgentSecrets["Service"]),
  Layer.succeed(Repositories, { collect: Effect.void } as unknown as Repositories["Service"]),
);

/**
 * `QuarkChanges` over a home of the test's own, as main builds it: the
 * registry's set is `installed` (what a write leaves), the host is `host`,
 * the switches, secrets and cards are the home's and main's own, and the
 * agent's, scheduler's and notices' collects say they ran, or fail as
 * `failing` says. What it logs is `logged`.
 */
export function changesWorld(
  home: string,
  installed: Ref.Ref<readonly InstalledQuark[]>,
  options: {
    readonly host?: WorldHost;
    readonly failing?: () => Error | undefined;
    readonly collected?: string[];
  } = {},
) {
  const logged: string[] = [];
  const collected = options.collected ?? [];
  const load = Effect.map(Ref.get(installed), (quarks) => ({ quarks: [...quarks] }));
  const host = Layer.effect(
    QuarkHost,
    Effect.gen(function* () {
      const states = yield* QuarkStates;
      return {
        apply: (quarks: readonly InstalledQuark[]) =>
          Effect.andThen(
            Ref.set(states.installed, quarks),
            options.host?.apply?.(quarks, states) ?? Effect.succeed(true),
          ),
        restart: (quarks?: readonly InstalledQuark[]) =>
          quarks ? Effect.asVoid(Ref.set(states.installed, quarks)) : Effect.void,
        startAgain: () => Effect.succeed(true),
        stop: (follows: StopFollows = "quarks") =>
          Effect.sync(() => options.host?.stops?.push(follows)),
        failed: () => Effect.void,
        quarks: Ref.get(states.installed),
        heldInstallations: options.host?.held ?? Effect.succeed([]),
        checkStopped: Effect.flatMap(options.host?.held ?? Effect.succeed([]), (held) =>
          held.length ? Effect.fail(stillHeld("Test cleanup is unverified")) : Effect.void,
        ),
      } as unknown as QuarkHost["Service"];
    }),
  );
  const said = (what: string) =>
    Effect.suspend(() => {
      collected.push(what);
      const failure = options.failing?.();
      return failure ? Effect.fail(failure as never) : Effect.void;
    });
  const standIns = Layer.mergeAll(
    Layer.succeed(QuarkSet, {
      // As Matter started, what removed quarks left was collected already.
      initial: { quarks: [], error: "Not read in this test" },
      load,
      preinstalledProblems: [],
    }),
    Layer.succeed(InstalledQuarks, {
      collectPackages: () => Effect.void,
    } as unknown as InstalledQuarks["Service"]),
    quietServices,
    Layer.succeed(Agent, {
      quarksInstalled: () => said("agents"),
    } as unknown as Agent["Service"]),
    Layer.succeed(Scheduler, { collect: said("schedules") } as unknown as Scheduler["Service"]),
    Layer.succeed(QuarkNotices, {
      collect: () => said("notifications"),
    } as unknown as QuarkNotices["Service"]),
  );
  const homeOwners = Layer.mergeAll(Permissions.layer, QuarkSecrets.layer).pipe(
    Layer.provideMerge(HomeFiles.layer),
    Layer.provideMerge(Home.layerTest(home)),
  );
  const layer = QuarkChanges.layer.pipe(
    Layer.provideMerge(host),
    Layer.provideMerge(
      Layer.mergeAll(
        standIns,
        ServedPackages.layer,
        InstallProgress.layer,
        QuarkStates.layer({ installed: [] }),
        Confirmations.layer,
      ),
    ),
    Layer.provideMerge(homeOwners),
    Layer.provideMerge(
      Logger.layer([
        Logger.make(({ message }) =>
          logged.push((Array.isArray(message) ? message : [message]).join(" ")),
        ),
      ]),
    ),
  );
  const runtime = ManagedRuntime.make(layer);
  onTestFinished(() => runtime.dispose());
  return { runtime, logged, collected };
}
