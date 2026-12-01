import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { afterEach, expect, test } from "vitest";
import { ChooserUnavailable } from "../src/contract/desk.ts";
import { Connection } from "../src/door/connection.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Permissions } from "../src/home/permissions.ts";
import { processRecords } from "../src/home/processes.ts";
import { type InstalledQuark, InstalledQuarks } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { Installer } from "../src/installer/installer.ts";
import { Repositories } from "../src/installer/repositories.ts";
import { InstallProgress } from "../src/installer/status.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { HostPorts } from "../src/quark-host/ports.ts";
import { hostLayer, QuarkHost } from "../src/quark-host/quark-host.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Router } from "../src/quark-host/router.ts";
import { Poller } from "../src/sdk/backend/services.ts";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import type { QuarkChange, QuarkReviewResult } from "../src/sdk/desktop.ts";
import { Agent } from "../src/server/agent.ts";
import { agentInstalls } from "../src/server/agent-installs.ts";
import { AgentSecrets } from "../src/server/agent-secrets.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { installerLayer, MatterSite } from "../src/server/installer-layers.ts";
import { Kit } from "../src/server/kit.ts";
import { QuarkChanges } from "../src/server/quark-changes.ts";
import { registerQuarkIpc } from "../src/server/quark-handlers.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { QuarkSet } from "../src/server/quarks.ts";
import { Rebuilds } from "../src/server/rebuilds.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { ServedPackages } from "../src/server/served-packages.ts";
import { Looks } from "../src/server/themes.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { doorCalls } from "./door-calls.ts";
import { buildEnvironment, launch } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { quarkIpcWorld } from "./quark-ipc-world.ts";
import { loadedOn, snapshotOn } from "./quarks-snapshot.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

type World = Awaited<ReturnType<typeof quarkIpcWorld>>;
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("installing, accepting and removing reach the registry, the host and the quark's data", async () => {
  const root = await tempFolder("ipc");
  const work = join(root, "work");
  const url = join(root, "quarks.git");
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  await cp(resolve("tests/fixtures/greeter"), join(work, "greeter"), {
    recursive: true,
    filter: sourceOnly,
  });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  git("add", "-A");
  git("commit", "-q", "-m", "Greeter");
  git("push", "-q", url, "HEAD:refs/heads/main");

  const home = join(root, "home");
  let world: World | undefined;
  const installer = installerOn({
    home,
    ...buildEnvironment,
    keptBuilds: true,
    installed: async () => (await loadedOn(home)).quarks,
    commit: (write) => (world as World).commit(write),
  });
  cleanups.push(() => installer.leave());
  const data = join(home, "quarks", "greeter");
  const files = () => readdir(data).catch(() => undefined);
  /** The quark's data as each change reached the host, before it stopped what the change took. */
  const dataWhenApplied: (string[] | undefined)[] = [];
  world = await quarkIpcWorld(home, installer, {
    applying: async () => void dataWhenApplied.push(await files()),
  });
  const { call, runs, logged } = world;
  const switches = (use: (switches: Permissions["Service"]) => Effect.Effect<unknown, unknown>) =>
    (world as World).runtime.runPromise(Effect.orDie(Permissions.use(use)));
  const registry = async () =>
    JSON.parse(await readFile(join(home, "installed.json"), "utf8").catch(() => "{}"));

  // Settings never names a Git source: a quark from Git comes through the
  // Marketplace window's review, prepared here by the installer itself.
  const prepared = await installer.prepare({ url, path: "greeter" });
  expect(await registry()).toEqual({});
  const accepted = await call<QuarkChange>("matter.quarks.accept", prepared.id);
  expect(accepted).toMatchObject({ ok: true, quarks: { installed: [{ id: "greeter" }] } });
  // Accepted, it runs at once.
  expect(runs()).toEqual(["greeter"]);

  // An update is asked for by the quark's ID; main reads where it came from.
  await writeFile(join(work, "greeter", "CHANGES.md"), "Greets louder.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "Louder");
  git("push", "-q", url, "HEAD:refs/heads/main");
  const update = await call<QuarkReviewResult>("matter.quarks.prepareUpdate", "greeter");
  expect(update).toMatchObject({
    ok: true,
    review: { kind: "update", source: { url, path: "greeter" } },
  });
  if (update.ok) await call("matter.quarks.discard", update.review.id);
  expect(await call<QuarkReviewResult>("matter.quarks.prepareUpdate", "nobody")).toMatchObject({
    ok: false,
    problem: { code: "QUARK_CHANGED" },
  });
  // The person reads its plain line; Matter's log keeps all of it, its code too.
  expect(logged.some((line) => line.includes("QUARK_CHANGED"))).toBe(true);
  const { hash, installation } = (await registry()).greeter;

  // A switch the person turned on goes with the quark it belongs to.
  await switches((each) => each.set("greeter", "greet", true));
  const switched = async () =>
    JSON.parse(await readFile(join(home, "permissions.json"), "utf8").catch(() => "{}"));
  expect(await switched()).toEqual({
    installations: { greeter: { greet: true } },
    seeWindows: true,
  });

  expect((await registry()).greeter.hash).toBe(hash);
  // What the quark wrote stays when it is removed, for whatever installs next with its ID.
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "greetings.json"), "[]");
  expect(
    await call(
      "matter.quarks.remove",
      { id: "greeter", revision: hash, installation },
      { data: "keep" },
    ),
  ).toMatchObject({ ok: true });
  expect(await registry()).toEqual({});
  expect(runs()).toEqual([]);
  expect(await switched()).toEqual({ installations: {}, seeWindows: true });
  expect(await files()).toEqual(["greetings.json"]);

  // Its next install says so first, naming the quark that left it, and takes it.
  const again = await installer.prepare({ url, path: "greeter" });
  expect(again.kept).toEqual({ id: "greeter" });
  await call("matter.quarks.accept", again.id);
  expect(await files()).toEqual(["greetings.json"]);

  // Removed with its data, the data goes once the host no longer runs it.
  const reinstalled = (await registry()).greeter;
  dataWhenApplied.length = 0;
  expect(
    await call(
      "matter.quarks.remove",
      { id: "greeter", revision: reinstalled.hash, installation: reinstalled.installation },
      { data: "delete" },
    ),
  ).toMatchObject({ ok: true });
  expect(dataWhenApplied).toEqual([["greetings.json"]]);
  expect(await files()).toBeUndefined();
  expect((await installer.prepare({ url, path: "greeter" })).kept).toBeUndefined();
});

test("while an install builds, turning a quark off and restarting the quarks answer at once", async () => {
  const root = await tempFolder("ipc");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  // A build waits here, before it builds, while `held` is.
  let held: Promise<void> | undefined;
  let reached = () => {};
  let world: World | undefined;
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: async () => (await loadedOn(home)).quarks,
    packages: async () => {
      reached();
      await held;
      return buildEnvironment.packages;
    },
    // As main has it: only storing the built package is a change.
    commit: (write) => (world as World).commit(write),
  });
  cleanups.push(() => installer.stop());
  world = await quarkIpcWorld(home, installer, { pickFolder: () => folder });
  const answered: string[] = [];
  const call = async (channel: string, ...args: unknown[]) => {
    const change = await (world as World).call<QuarkChange>(channel, ...args);
    answered.push(channel);
    return change;
  };
  expect(await call("matter.quarks.installFolder")).toMatchObject({ ok: true });

  let release = () => {};
  held = new Promise((resolve) => {
    release = resolve;
  });
  // Whatever fails below, the build is let go before the installer stops.
  cleanups.push(async () => release());
  const building = new Promise<void>((resolve) => {
    reached = resolve;
  });
  answered.length = 0;
  const update = call("matter.quarks.installFolder");
  await building;
  // An agent's install waiting behind that build ends as soon as its call is cancelled.
  const cancelling = new AbortController();
  const waiting = installer.installFolder(folder, { by: "agent", signal: cancelling.signal });
  cancelling.abort();
  await expect(waiting).rejects.toMatchObject({ code: "QUARK_INSTALL_CANCELLED" });
  const off = call("matter.quarks.setEnabled", "greeter", false);
  const restart = call("matter.quarks.restart");
  // Both answer while the build is still held: if either waited for it, this
  // would never settle.
  await Promise.all([off, restart]);
  release();
  await update;
  expect(answered).toEqual([
    "matter.quarks.setEnabled",
    "matter.quarks.restart",
    "matter.quarks.installFolder",
  ]);
  expect(await off).toMatchObject({
    ok: true,
    quarks: { installed: [{ id: "greeter", enabled: false }] },
  });
  expect(await restart).toMatchObject({ ok: true });
  // The update installs once built, and the quark stays off.
  expect(await update).toMatchObject({
    ok: true,
    quarks: { installed: [{ id: "greeter", enabled: false }] },
  });
});

test("an install that fails stays in the quarks, by whoever started it, until that quark builds again; a cancelled one doesn't", async () => {
  const root = await tempFolder("ipc");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(folder));
  let building: unknown;
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: async () => (await loadedOn(home)).quarks,
    changed: () => {
      const [now] = installer.progress;
      building ??= now;
    },
  });
  cleanups.push(() => installer.stop());
  const failed = async () => (await snapshotOn(home, [], installer.status())).failed;
  const backend = join(folder, "src/index.ts");
  const code = await readFile(backend, "utf8");
  await writeFile(backend, `${code}\nexport const wrong: number = "words";\n`);

  // The person's install answers through the changes, naming the failure the
  // quarks now hold, so the page shows it once.
  const world = await quarkIpcWorld(home, installer);
  const reply = await world.runtime.runPromise(
    QuarkChanges.use((changes) =>
      changes.install(Effect.promise(() => installer.installFolder(folder, { by: "person" }))),
    ),
  );
  expect(reply).toMatchObject({ ok: false, problem: { code: "QUARK_BUILD_FAILED" } });
  expect(reply.ok ? undefined : reply.failureId).toBe((await failed())[0]?.id);

  // The person's own is kept too, for agents, said where they started it.
  const theirs = await failed();
  expect(theirs).toMatchObject([
    { quark: "greeter", by: "person", problem: { code: "QUARK_BUILD_FAILED" } },
  ]);
  // A cancelled one fails nothing, and leaves what failed before.
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(
    installer.installFolder(folder, { by: "agent", signal: cancelled.signal }),
  ).rejects.toMatchObject({ code: "QUARK_INSTALL_CANCELLED" });
  expect(await failed()).toEqual(theirs);

  building = undefined;
  await expect(installer.installFolder(folder, { by: "agent" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
  });
  expect(building).toMatchObject({ quark: "greeter", kind: "install", by: "agent" });
  const first = await failed();
  expect(first).toMatchObject([
    {
      quark: "greeter",
      title: "Greeter",
      kind: "install",
      by: "agent",
      problem: { code: "QUARK_BUILD_FAILED" },
    },
  ]);

  // Another install leaves it; Greeter's next, failing the same way, is the same failure.
  await expect(
    installer.installFolder(join(root, "nowhere"), { by: "agent" }),
  ).rejects.toMatchObject({ code: "NO_SUCH_FOLDER" });
  expect(await failed()).toEqual(first);

  await expect(installer.installFolder(folder, { by: "agent" })).rejects.toMatchObject({
    code: "QUARK_BUILD_FAILED",
  });
  expect(await failed()).toEqual(first);
  await writeFile(backend, code);
  await installer.installFolder(folder, { by: "agent" });
  expect(await failed()).toEqual([]);
});

test("a quark using a provider that isn't here is refused for that, naming the provider", async () => {
  const root = await tempFolder("ipc-provider");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: async () => (await loadedOn(home)).quarks,
  });
  cleanups.push(() => installer.stop());
  const backend = join(folder, "src/index.ts");
  const code = await readFile(backend, "utf8");
  await writeFile(
    backend,
    `import { ledger } from "@matter/ledger/books";\n${code}\nexport const uses = ledger;\n`,
  );

  await expect(installer.installFolder(folder, { by: "person" })).rejects.toMatchObject({
    code: "PROVIDER_MISSING",
    detail: { providers: ["ledger"] },
  });
});

test("a chooser that can't open says so in Settings, as a failure the person reads", async () => {
  const root = await tempFolder("ipc-chooser");
  const home = join(root, "home");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: async () => (await loadedOn(home)).quarks,
  });
  cleanups.push(() => installer.stop());
  const { call, runs } = await quarkIpcWorld(home, installer, {
    pickFolder: () => new ChooserUnavailable(),
  });
  expect(await call("matter.quarks.installFolder")).toMatchObject({
    ok: false,
    problem: { code: "CHOOSER_UNAVAILABLE", message: "Matter couldn't open the file picker." },
  });
  expect(runs()).toEqual([]);
});

test("a folder whose quark takes up the data a removed one left asks the person first", async () => {
  const root = await tempFolder("ipc");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  await mkdir(join(home, "quarks", "greeter"), { recursive: true });
  await writeFile(join(home, "quarks", "greeter", "greetings.json"), "[]");
  // Removing the last quark leaves an empty list.
  await writeFile(join(home, "installed.json"), "{}\n");
  let world: World | undefined;
  const installer = installerOn({
    home,
    ...buildEnvironment,
    keptBuilds: true,
    installed: async () => (await loadedOn(home)).quarks,
    commit: (write) => (world as World).commit(write),
  });
  cleanups.push(() => installer.stop());
  const queue = confirmationQueue();
  world = await quarkIpcWorld(home, installer, {
    pickFolder: () => folder,
    confirmations: queue.service,
  });
  const { call, runs } = world;
  const install = async (decision: "confirmed" | "cancelled") => {
    const installed = call("matter.quarks.installFolder");
    await expect.poll(() => queue.snapshot()).toHaveLength(1);
    const [question] = queue.snapshot();
    queue.resolve({ id: question?.id ?? "", decision });
    return { question, installed: await installed };
  };
  const declined = await install("cancelled");
  expect(declined.installed).toBeNull();
  expect(runs()).toEqual([]);
  expect(declined.question?.rows[0]).toMatchObject({
    label: "Data",
    value: expect.stringMatching(/greeter/i),
    warn: true,
  });
  // The person's own install: theirs to answer now.
  expect(declined.question?.caller).toEqual({ kind: "person" });
  expect((await install("confirmed")).installed).toMatchObject({
    ok: true,
    quarks: { installed: [{ id: "greeter" }] },
  });
});

test("a folder asked about, which holds another quark by the time the person says yes, installs nothing", async () => {
  const root = await tempFolder("ipc-drift");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  // A removed greeter left its data.
  await mkdir(join(home, "quarks", "greeter"), { recursive: true });
  await writeFile(join(home, "quarks", "greeter", "greetings.json"), "[]");
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: async () => (await loadedOn(home)).quarks,
  });
  cleanups.push(() => installer.stop());
  const prepared = await installer.prepareFolder(folder, { by: "person" });
  expect(prepared.kept).toBeDefined();
  // While the person reads the card, the folder becomes another quark.
  const manifest = JSON.parse(await readFile(join(folder, "quark.json"), "utf8"));
  await writeFile(join(folder, "quark.json"), JSON.stringify({ ...manifest, id: "other" }));
  await expect(prepared.install(new AbortController().signal)).rejects.toMatchObject({
    code: "QUARK_CHANGED",
  });
  expect((await loadedOn(home)).quarks).toEqual([]);
});

test("Start again builds again one whose build failed, and starts any other", async () => {
  const failed = {
    manifest: { id: "offline" },
    rebuild: { failed: { code: "QUARK_BUILD_FAILED", message: "npm is offline" } },
  } as unknown as InstalledQuark;
  const other = { manifest: { id: "stopped" } } as unknown as InstalledQuark;
  const asked: string[] = [];
  const changed = { ok: true as const, quarks: {} as never };
  // The registry's set holds both; building again and starting again say they were asked.
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Layer.succeed(QuarkSet, {
        initial: { quarks: [] },
        load: Effect.succeed({ quarks: [failed, other] }),
        preinstalledProblems: [],
      }),
      Layer.succeed(QuarkChanges, {
        startAgain: (id: string) =>
          Effect.sync(() => {
            asked.push(`started ${id}`);
            return changed;
          }),
        change: () => Effect.succeed(changed),
        install: () => Effect.succeed(changed),
      } as unknown as QuarkChanges["Service"]),
      Layer.succeed(Rebuilds, {
        again: (quark: InstalledQuark) =>
          Effect.sync(() => {
            asked.push(`built ${quark.manifest.id}`);
            return changed;
          }),
      } as unknown as Rebuilds["Service"]),
      Layer.succeed(Installer, {} as Installer["Service"]),
      Layer.succeed(QuarkStates, {} as QuarkStates["Service"]),
      Layer.succeed(Looks, {} as Looks["Service"]),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const answering = await runtime.runPromise(
    doorCalls<QuarkSet | QuarkChanges | Rebuilds | Installer | QuarkStates | Looks>(() => {}).pipe(
      Scope.provide(Effect.runSync(Scope.make())),
    ),
  );
  registerQuarkIpc(answering.answer as never);
  await answering.call("matter.quarks.startAgain", "offline");
  await answering.call("matter.quarks.startAgain", "stopped");
  expect(asked).toEqual(["built offline", "started stopped"]);
});

function liveInstallRuntime(home: string) {
  const records = processRecords(home);
  const homeOwners = Layer.mergeAll(
    InstalledQuarks.layer,
    Permissions.layer,
    QuarkSecrets.layer,
    Layer.succeed(
      ProcessLedger,
      ledgerOf((pid) => records.track(pid)),
    ),
  ).pipe(Layer.provideMerge(HomeFiles.layer), Layer.provideMerge(Home.layerTest(home)));
  const base = Layer.mergeAll(
    QuarkStates.layer({ installed: [] }),
    QuarkLogs.layer,
    HostPorts.layerNone,
    InstallProgress.layer,
    ServedPackages.layer,
    Confirmations.layer,
    MatterSite.layer,
    Layer.succeed(
      Poller,
      Poller.of({ every: (_gap, check) => Effect.succeed(Effect.scoped(check)) }),
    ),
    Layer.effect(
      Kit,
      Effect.gen(function* () {
        return {
          packages: Effect.succeed(buildEnvironment.packages),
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
    Layer.succeed(Agent, { quarksInstalled: () => Effect.void } as unknown as Agent["Service"]),
    Layer.succeed(Scheduler, { collect: Effect.void } as unknown as Scheduler["Service"]),
    Layer.succeed(QuarkNotices, {
      collect: () => Effect.void,
    } as unknown as QuarkNotices["Service"]),
  ).pipe(Layer.provideMerge(homeOwners));
  const setLayer = Layer.effect(
    QuarkSet,
    Effect.map(InstalledQuarks, (installed) => ({
      initial: { quarks: [] },
      load: installed.loadForMatter,
      preinstalledProblems: [],
    })),
  );
  const layer = installerLayer(process.execPath).pipe(
    Layer.provideMerge(QuarkChanges.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        hostLayer({ launch, processes: records }),
        Layer.unwrap(Effect.map(MatterSite, (site) => Repositories.layer(site))),
      ),
    ),
    Layer.provideMerge(setLayer),
    Layer.provideMerge(base),
  );
  const runtime = ManagedRuntime.make(layer);
  cleanups.push(() => runtime.dispose());
  return runtime;
}

test("an install whose replacement fails to start reports QUARK_START_FAILED through the install notice while keeping the installed package and data", async () => {
  const root = await tempFolder("ipc-start-failed");
  const home = join(root, "home");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(folder));
  const runtime = liveInstallRuntime(home);
  await runtime.runPromise(QuarkHost.use((host) => host.start));
  const install = () =>
    runtime.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const prepared = yield* (yield* Installer).prepareFolder(folder, { by: "person" });
          return yield* (yield* QuarkChanges).install(prepared.install);
        }),
      ),
    );

  // 1. Install greeter v1 and save data via greet.
  const first = await install();
  expect(first).toMatchObject({ ok: true, quarks: { installed: [{ id: "greeter" }] } });
  await expect(
    runtime.runPromise(
      Router.use((router) =>
        router.call("greeter", {
          service: "greeter.greeter",
          member: "greet",
          input: { name: "Ada" },
        }),
      ),
    ),
  ).resolves.toBe("Hello, Ada!");

  // 2. Update to version 2 with a migration that keeps the existing data.
  const index = join(folder, "src/index.ts");
  const original = await readFile(index, "utf8");
  await writeFile(
    index,
    original.replace(
      'file: "greeter.json",',
      'file: "greeter.json", version: 2, migrate: (data) => data as { greeting: string; greeted: string[] },',
    ),
  );
  const upgraded = await install();
  expect(upgraded).toMatchObject({ ok: true });
  const dataFile = join(home, "quarks", "greeter", "greeter.json");
  const v2Bytes = await readFile(dataFile);
  expect(JSON.parse(v2Bytes.toString("utf8"))).toMatchObject({
    version: 2,
    data: { greeted: ["Ada"] },
  });

  // 3. Restore and install the original v1 source: v1 cannot read v2 data.
  await writeFile(index, original);
  const downgraded = await install();
  expect(downgraded).toMatchObject({
    ok: false,
    failureId: expect.any(String),
    problem: {
      code: "QUARK_START_FAILED",
      message: expect.stringContaining("Greeter installed, but didn't start:"),
      guidance: expect.stringContaining("Update the quark"),
    },
  });
  if (downgraded.ok) throw new Error("Expected QUARK_START_FAILED");
  expect(downgraded.problem.message).toContain("version 2");
  expect(downgraded.problem.message).not.toContain("STATE_UNREADABLE");

  // The install notice holds the failure, the v1 package stays installed, the
  // v2 data is byte-for-byte untouched, and the quark stands failed with why.
  const snapshot = await runtime.runPromise(QuarkChanges.use((changes) => changes.read));
  expect(snapshot.failed).toEqual([
    expect.objectContaining({
      id: downgraded.failureId,
      quark: "greeter",
      title: "Greeter",
      kind: "update",
      by: "person",
      reason: downgraded.problem.message,
      problem: downgraded.problem,
    }),
  ]);
  expect(snapshot.installed.map((entry) => entry.id)).toEqual(["greeter"]);
  expect(await readFile(dataFile)).toEqual(v2Bytes);
  const descriptor = (
    await runtime.runPromise(QuarkStates.use((states) => states.raw))
  ).quarks.find((entry) => entry.manifest.id === "greeter");
  expect(descriptor).toMatchObject({
    status: "failed",
    error: expect.stringContaining("version 2"),
  });

  // An agent installing the same failing folder gets the quark's own specific
  // guidance rather than the generic fallback.
  const agentReply = await runtime.runPromise(
    Effect.gen(function* () {
      const installer = yield* Installer;
      const changes = yield* QuarkChanges;
      const host = yield* QuarkHost;
      const states = yield* QuarkStates;
      const ask = agentInstalls({
        installer,
        change: (work) => changes.install(work),
        running: host.quarks,
        state: states.raw,
      });
      return yield* ask({ folder, replace: false }, {});
    }),
  );
  expect(agentReply).toMatchObject({
    ok: false,
    code: "QUARK_START_FAILED",
    message: expect.stringContaining("Greeter installed, but didn't start:"),
    guidance: "Update the quark, and it opens the file again.",
    report: expect.stringContaining("STATE_UNREADABLE"),
  });
});

test("a Git update that installs but fails to start still caches its source and drops the offered update", async () => {
  const root = await tempFolder("ipc-git-start-failed");
  const home = join(root, "home");
  const work = join(root, "work");
  const url = join(root, "stored.git");
  const runGit = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  await cp(resolve("templates/examples/stored"), work, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(work));
  const push = (message: string) => {
    runGit("add", "-A");
    runGit("commit", "-q", "-m", message);
    runGit("push", "-q", url, "HEAD:refs/heads/main");
    return { commit: runGit("rev-parse", "HEAD"), tree: runGit("rev-parse", "HEAD^{tree}") };
  };
  push("Version 3 notes");

  const runtime = liveInstallRuntime(home);
  await runtime.runPromise(QuarkHost.use((host) => host.start));
  const connScope = await runtime.runPromise(Scope.make());
  cleanups.push(() => runtime.runPromise(Scope.close(connScope, Exit.void)));
  const connection = await runtime.runPromise(
    Connection.make({ device: "a-device" }, testSides().sides).pipe(Scope.provide(connScope)),
  );

  // 1. Install from the local Git branch at version 3 and save a note.
  const review1 = await runtime.runPromise(
    Installer.use((installer) => installer.prepare({ url })).pipe(
      Effect.provideService(Connection, connection),
    ),
  );
  const first = await runtime.runPromise(
    Effect.gen(function* () {
      const installer = yield* Installer;
      const changes = yield* QuarkChanges;
      return yield* changes.install(installer.accept(review1.id));
    }),
  );
  expect(first).toMatchObject({ ok: true, quarks: { installed: [{ id: "example-stored" }] } });
  await expect(
    runtime.runPromise(
      Router.use((router) =>
        router.call("example-stored", {
          service: "example-stored.notes",
          member: "add",
          input: { text: "Keep this note" },
        }),
      ),
    ),
  ).resolves.toMatchObject({ text: "Keep this note", pinned: false });
  const dataFile = join(home, "quarks", "example-stored", "notes.json");
  const v3Bytes = await readFile(dataFile);
  expect(JSON.parse(v3Bytes.toString("utf8"))).toMatchObject({ version: 3 });

  // 2. Move the branch to a commit whose stored version (1) cannot read version 3 data.
  const manifest = JSON.parse(await readFile(join(work, "quark.json"), "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(join(work, "quark.json"), JSON.stringify({ ...manifest, version: "0.2.0" }));
  await writeFile(
    join(work, "src/index.ts"),
    (await readFile(join(work, "src/index.ts"), "utf8")).replace(
      /version:\s*3,\s*migrate:[\s\S]*?\n\s*\}\);/,
      "version: 1,\n    });",
    ),
  );
  const next = push("Incompatible stored version 1");

  // 3. Check for updates: the new commit is offered.
  await runtime.runPromise(Installer.use((installer) => installer.check));
  const offered = await runtime.runPromise(QuarkChanges.use((changes) => changes.read));
  expect(offered.installed.find((entry) => entry.id === "example-stored")?.update).toMatchObject({
    commit: next.commit,
  });

  // 4. Prepare and accept the update: it installs and records the new commit,
  // reports QUARK_START_FAILED, caches the new tree's tarball, and drops the offer.
  const review2 = await runtime.runPromise(
    Installer.use((installer) => installer.prepareUpdate("example-stored")).pipe(
      Effect.provideService(Connection, connection),
    ),
  );
  const updated = await runtime.runPromise(
    Effect.gen(function* () {
      const installer = yield* Installer;
      const changes = yield* QuarkChanges;
      return yield* changes.install(installer.accept(review2.id));
    }),
  );
  expect(updated).toMatchObject({
    ok: false,
    failureId: expect.any(String),
    problem: {
      code: "QUARK_START_FAILED",
      message: expect.stringContaining("Notes kept installed, but didn't start:"),
      guidance: "Update the quark, and it opens the file again.",
    },
  });

  // The snapshot published at the end of the update already drops the offered
  // update and keeps the install notice, and the new commit + tarball are kept.
  const snapshot = await runtime.runPromise(
    QuarkChanges.use((changes) => SubscriptionRef.get(changes.snapshot)),
  );
  const entry = snapshot.installed.find((each) => each.id === "example-stored");
  expect(entry?.source).toMatchObject({ kind: "git", commit: next.commit, tree: next.tree });
  expect(entry?.update).toBeUndefined();
  expect(snapshot.failed).toEqual([
    expect.objectContaining({
      quark: "example-stored",
      problem: expect.objectContaining({ code: "QUARK_START_FAILED" }),
    }),
  ]);
  await expect(stat(join(home, "cache", "installed", `${next.tree}.tar`))).resolves.toBeDefined();
  expect(await readFile(dataFile)).toEqual(v3Bytes);
});
