import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { onTestFinished } from "vitest";
import { ChooserUnavailable } from "../src/contract/desk.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Permissions } from "../src/home/permissions.ts";
import { type InstalledQuark, InstalledQuarks } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { Installer } from "../src/installer/installer.ts";
import { packageRuntime } from "../src/installer/package-runtime.ts";
import { Repositories } from "../src/installer/repositories.ts";
import { InstallProgress } from "../src/installer/status.ts";
import { QuarkHost } from "../src/quark-host/quark-host.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Agent } from "../src/server/agent.ts";
import { AgentSecrets } from "../src/server/agent-secrets.ts";
import { ChooserDesk } from "../src/server/choosers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Kit } from "../src/server/kit.ts";
import { QuarkChanges } from "../src/server/quark-changes.ts";
import { registerQuarkIpc } from "../src/server/quark-handlers.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { QuarkSet } from "../src/server/quarks.ts";
import { Rebuilds } from "../src/server/rebuilds.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { ServedPackages } from "../src/server/served-packages.ts";
import { Looks } from "../src/server/themes.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { doorCalls } from "./door-calls.ts";
import type { TestInstaller } from "./installer-services.ts";

/** What the world's host does as a change reaches it, before it takes the set. */
export type Applying = (quarks: readonly InstalledQuark[]) => Promise<void>;

/**
 * Settings → Quarks' requests over `home`, as main answers them: `installer`
 * (the test's, whose status and failures they read), the changes of the set
 * on the registry, the switches, secrets and cards the home and main keep,
 * and a host that only takes each set, after `applying`. What a change logs
 * is `logged`; the person's cards are `confirmations`'s.
 */
export async function quarkIpcWorld(
  home: string,
  installer: TestInstaller,
  options: {
    readonly applying?: Applying;
    /** The folder the person picks; a failure when the chooser can't open. */
    readonly pickFolder?: () => string | undefined | ChooserUnavailable;
    readonly confirmations?: Confirmations["Service"];
  } = {},
) {
  const logged: string[] = [];
  const running = Effect.runSync(Ref.make<readonly InstalledQuark[]>([]));
  const host = Layer.succeed(QuarkHost, {
    apply: (quarks: readonly InstalledQuark[]) =>
      Effect.promise(async () => {
        await options.applying?.(quarks);
        Effect.runSync(Ref.set(running, quarks));
        return true;
      }),
    restart: (quarks?: readonly InstalledQuark[]) =>
      quarks ? Ref.set(running, quarks) : Effect.void,
    startAgain: () => Effect.succeed(true),
    stop: () => Effect.void,
    failed: () => Effect.void,
    quarks: Ref.get(running),
    heldInstallations: Effect.succeed([]),
    checkStopped: Effect.void,
  } as unknown as QuarkHost["Service"]);
  const progress = await installer.run(InstallProgress);
  const service = await installer.service();
  const standIns = Layer.mergeAll(
    Layer.effect(
      QuarkSet,
      Effect.map(InstalledQuarks, (registry) => ({
        initial: { quarks: [], error: "Not read in this test" },
        load: registry.loadForMatter,
        preinstalledProblems: [],
      })),
    ),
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
    Layer.effect(
      Looks,
      Effect.gen(function* () {
        return {
          painted: yield* SubscriptionRef.make(appearanceSnapshot()),
          refresh: () => Effect.void,
        } as unknown as Looks["Service"];
      }),
    ),
    Layer.succeed(AgentSecrets, {
      across: (_quarks: unknown, take: Effect.Effect<unknown>) => take,
      changed: () => Effect.void,
    } as unknown as AgentSecrets["Service"]),
    Layer.succeed(Repositories, { collect: Effect.void } as unknown as Repositories["Service"]),
    Layer.succeed(Agent, { quarksInstalled: () => Effect.void } as unknown as Agent["Service"]),
    Layer.succeed(Scheduler, { collect: Effect.void } as unknown as Scheduler["Service"]),
    Layer.succeed(QuarkNotices, {
      collect: () => Effect.void,
    } as unknown as QuarkNotices["Service"]),
    Layer.succeed(InstallProgress, progress),
    Layer.succeed(Installer, service),
    Layer.succeed(ChooserDesk, {
      folder: () =>
        Effect.suspend(() => {
          const picked = options.pickFolder?.();
          return picked instanceof ChooserUnavailable
            ? Effect.fail(picked)
            : Effect.succeed(picked);
        }),
    } as unknown as ChooserDesk["Service"]),
  );
  const window = options.confirmations
    ? Layer.succeed(Confirmations, options.confirmations)
    : Confirmations.layer;
  const layer = QuarkChanges.layer.pipe(
    Layer.provideMerge(host),
    Layer.provideMerge(
      Layer.mergeAll(
        Rebuilds.layer(packageRuntime(), 1).pipe(Layer.provideMerge(standIns)),
        ServedPackages.layer,
        QuarkStates.layer({ installed: [] }),
        window,
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(InstalledQuarks.layer, Permissions.layer, QuarkSecrets.layer).pipe(
        Layer.provideMerge(HomeFiles.layer),
        Layer.provideMerge(Home.layerTest(home)),
      ),
    ),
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
  const answering = await runtime.runPromise(
    doorCalls<Layer.Success<typeof layer>>(
      (why, detail) => void logged.push(detail ? `${why}\n${detail}` : why),
    ).pipe(Scope.provide(Effect.runSync(Scope.make()))),
  );
  registerQuarkIpc(answering.answer);
  /** A request of Matter's page. */
  const call = <T>(channel: string, ...args: unknown[]) =>
    answering.call(channel, ...args) as Promise<T>;
  return {
    runtime,
    call,
    logged,
    /** The quarks the host runs, by ID. */
    runs: () => Effect.runSync(Ref.get(running)).map((quark) => quark.manifest.id),
    /** Stores a built package as one change, as the installer's commit does. */
    commit: <T>(write: () => Promise<T>) =>
      runtime.runPromise(
        QuarkChanges.use((changes) =>
          Effect.map(changes.commit(Effect.promise(write)), ({ value }) => value),
        ),
      ),
  };
}
