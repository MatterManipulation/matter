import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { identityOf } from "../src/contract/quark-identity.ts";
import { Connections } from "../src/door/connections.ts";
import { NotificationAnswers } from "../src/home/notifications.ts";
import { Permissions } from "../src/home/permissions.ts";
import { processRecords } from "../src/home/processes.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { fixture } from "./fixture.ts";
import { holdRename, renames } from "./held-rename.ts";
import { loadInstalledQuarks, removeQuark, runOnHome } from "./home.ts";
import type { Supervisor } from "./host-fixture.ts";
import { installedQuark, quarkLogsInto, quarkStates, quietAttention } from "./main-parts.ts";

vi.mock("node:fs/promises", async (original) =>
  (await import("./held-rename.ts")).renaming(await original()),
);
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

/** The secrets of `home`, whose first write waits at its rename, where it
 * can no longer be called back, until `release`. */
function heldSecrets(home: string) {
  const rename = holdRename((to) => to.startsWith(join(home, "secrets")));
  const run = runOnHome(home, QuarkSecrets.layer);
  return { run, entered: { promise: rename.entered }, release: { resolve: rename.release } };
}
const first = { id: "vault", installation: "original", revision: "r1" };
const second = { id: "vault", installation: "reinstalled", revision: "r1" };

test("collecting a removed installation waits for a write it was asked, refuses it from then on and never touches the reinstallation", async () => {
  const home = await tempFolder("installation-secrets");
  const { run, entered, release } = heldSecrets(home);
  const set = (installation: string, key: string, value: string) =>
    run(QuarkSecrets.use((secrets) => secrets.set(installation, key, value)));
  const get = (installation: string, key: string) =>
    run(QuarkSecrets.use((secrets) => secrets.get(installation, key)));
  const pending = set(first.installation, "key", "old");
  await entered.promise;
  const collecting = run(
    QuarkSecrets.use((secrets) =>
      secrets.collect((installation) => installation !== first.installation),
    ),
  );
  // The same quark ID and package is now a different installation.
  await set(second.installation, "key", "new");
  release.resolve();
  await Promise.all([pending, collecting]);
  expect(await readdir(join(home, "secrets"))).toEqual([second.installation]);
  expect(await get(second.installation, "key")).toBe("new");
  await expect(set(first.installation, "late", "old")).rejects.toMatchObject({
    code: "SECRET_INSTALLATION_REMOVED",
  });
  await expect(get(first.installation, "key")).rejects.toMatchObject({
    code: "SECRET_INSTALLATION_REMOVED",
  });
});

test("a confirmation answer for a removed installation cannot answer its reinstallation's question", async () => {
  const queue = confirmationQueue();
  const input = { title: "Write?", rows: [], confirmLabel: "Write" };
  const old = queue.request(input, { ...first, title: "Vault" }, new AbortController().signal);
  const oldId = queue.snapshot()[0]?.id ?? "missing";
  queue.cancelInstallation(first.installation);
  const current = queue.request(input, { ...second, title: "Vault" }, new AbortController().signal);
  const newId = queue.snapshot()[0]?.id ?? "missing";
  expect(queue.resolve({ id: oldId, decision: "confirmed" })).toBe(false);
  expect(queue.snapshot()).toMatchObject([
    { id: newId, requester: { installation: second.installation } },
  ]);
  expect(await old.outcome).toEqual({ decision: "timeout" });
  expect(queue.resolve({ id: newId, decision: "confirmed" })).toBe(true);
  expect(await current.outcome).toEqual({ decision: "confirmed" });
});

test("a late notification answer keeps its original installation across removal and reinstall", async () => {
  const home = await tempFolder("installation-notifications");
  const states = Effect.runSync(quarkStates([installedQuark(first, "Vault")]));
  const queue = confirmationQueue();
  const desk = Layer.mergeAll(states.layer, quarkLogsInto([]), quietAttention(), Connections.layer);
  const run = runOnHome(
    home,
    QuarkNotices.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(desk, Layer.succeed(Confirmations, queue.service))),
      Layer.provideMerge(NotificationAnswers.layer),
    ),
  );
  // Matter's window, which hears what is shown.
  const { sides, heard } = testSides();
  await run(
    Connections.use((connections) => connections.open("window", sides)).pipe(
      Scope.provide(Effect.runSync(Scope.make())),
    ),
  );
  const shown = () =>
    heardOn(heard, "matter.notifications.onShow").map(
      ([unseen]) => (unseen as UnseenNotification).notification.title,
    );
  const notifications = await run(QuarkNotices);
  const answers = await run(NotificationAnswers);
  expect(await run(notifications.receive(first, { title: "From the old installation" }))).toBe(
    "waiting",
  );
  const oldId = queue.snapshot()[0]?.id ?? "missing";
  Effect.runSync(Ref.set(states.installed, [installedQuark(second, "Vault")]));
  // Resolve before collection as well: the captured installation is checked again.
  expect(queue.resolve({ id: oldId, decision: "confirmed" })).toBe(true);
  await Promise.resolve();
  expect(await run(answers.current)).toEqual({});
  expect(shown()).toEqual([]);
  await expect(run(notifications.allow(first.installation, true))).rejects.toMatchObject({
    code: "INSTALLATION_REMOVED",
  });
  await expect(
    run(notifications.receive(first, { title: "Late old request" })),
  ).rejects.toMatchObject({ code: "INSTALLATION_REMOVED" });
  expect(queue.snapshot()).toEqual([]);
  expect(await run(notifications.receive(second, { title: "From the new installation" }))).toBe(
    "waiting",
  );
  const newId = queue.snapshot()[0]?.id ?? "missing";
  const saved = run(
    notifications.views.pipe(
      Stream.filter((view) => view.allowed[second.installation] === true),
      Stream.runHead,
    ),
  );
  queue.resolve({ id: newId, decision: "confirmed" });
  await saved;
  expect(
    await runOnHome(home, NotificationAnswers.layer)(NotificationAnswers.use((s) => s.current)),
  ).toEqual({ [second.installation]: true });
  expect(shown()).toEqual(["From the new installation"]);
});

test("collecting an installation deletes its grants and answers while keeping Matter's own choice", async () => {
  const home = await tempFolder("installation-grants");
  const runStores = runOnHome(home, Layer.mergeAll(Permissions.layer, NotificationAnswers.layer));
  const switches = await runStores(Permissions);
  const answers = await runStores(NotificationAnswers);
  await runStores(switches.set(first.installation, "write", true));
  await runStores(switches.setSeeWindows(false));
  await runStores(answers.set(first.installation, true));
  await runStores(switches.collect((installation) => installation === second.installation));
  await runStores(answers.collect((installation) => installation === second.installation));
  expect(await runOnHome(home, Permissions.layer)(Permissions.use((s) => s.current))).toEqual({
    installations: {},
    seeWindows: false,
  });
  expect(
    await runOnHome(home, NotificationAnswers.layer)(NotificationAnswers.use((s) => s.current)),
  ).toEqual({});
});

test("removing a real process waits for a rename its write handed to the system, and that write never reaches the reinstallation", async () => {
  const root = await tempFolder("installation-process");
  const { home, installed } = await fixture(root);
  const original = installed[0];
  if (!original) throw new Error("Fixture was not installed");
  const { run, entered, release } = heldSecrets(home);
  const host = testHost(installed, home, {
    // As main answers a quark: its request is given up when its process goes.
    secrets: (identity, request, signal) =>
      run(
        QuarkSecrets.use((secrets) =>
          request.action === "get"
            ? secrets.get(identity.installation, request.key)
            : Effect.as(
                request.action === "set"
                  ? secrets.set(identity.installation, request.key, request.value)
                  : secrets.delete(identity.installation, request.key),
                undefined,
              ),
        ),
        { signal },
      ),
  });
  try {
    await host.start();
    const call = (member: string, input: JsonValue) =>
      callNow(host, "fixture", { service: "fixture.workspace", member, input });
    const pending = call("setSecret", { key: "token", value: "old" });
    const interrupted = expect(pending).rejects.toMatchObject({ code: "QUARK_NOT_RUNNING" });
    await entered.promise;
    await removeQuark(home, identityOf(original));
    let removed = false;
    const stopping = host.apply([]).then(() => {
      removed = true;
    });
    await expect.poll(() => host.state.quarks[0]?.status).toBe("stopping");
    // The rename is still owned though the quark has stopped answering.
    expect(removed).toBe(false);
    release.resolve();
    await stopping;
    await interrupted;
    await run(QuarkSecrets.use((secrets) => secrets.collect(() => false)));
    await fixture(root);
    const reinstalled = await loadInstalledQuarks(home);
    expect(reinstalled[0]?.installation).not.toBe(original.installation);
    await host.apply(reinstalled);
    expect(await call("getSecret", { key: "token" })).toBeNull();
    // What the rename wrote went with the removed installation.
    expect(existsSync(join(home, "secrets", original.installation))).toBe(false);
  } finally {
    release.resolve();
    await host.dispose();
  }
});

test("a quark installed beside running ones reads its secrets as it first starts, as main binds it", async () => {
  const root = await tempFolder("first-start-secrets");
  const { home } = await fixture(root, { id: "first" });
  const runSecrets = Effect.runPromiseWith(
    await runOnHome(home, QuarkSecrets.layer)(Effect.context<QuarkSecrets>()),
  );
  const store = await runSecrets(QuarkSecrets);
  const supervisor: Supervisor = testSupervisor(await loadInstalledQuarks(home), {
    launch,
    home,
    processes: processRecords(home),
    // As main answers: only for the installation that asks, exactly as installed.
    async secrets(identity, request, signal) {
      supervisor.bound(identity);
      if (request.action === "get")
        return runSecrets(store.get(identity.installation, request.key), { signal });
      if (request.action === "set")
        await runSecrets(store.set(identity.installation, request.key, request.value), { signal });
      else await runSecrets(store.delete(identity.installation, request.key), { signal });
      return undefined;
    },
  });
  onTestFinished(() => supervisor.close());
  const ready = new Promise<void>((resolve) => {
    const stop = supervisor.subscribe((state) => {
      if (state.hostStatus === "ready") {
        stop();
        resolve();
      }
    });
  });
  supervisor.start();
  await ready;
  // Its start reads a secret it never had: an empty store, so it starts.
  await fixture(root, { id: "second", secretAtStart: true });
  await expect(supervisor.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  const started = supervisor.state.quarks.find((quark) => quark.manifest.id === "second");
  expect(started?.status, started?.error).toBe("ready");
});
