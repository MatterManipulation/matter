import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { identityOf } from "../src/contract/quark-identity.ts";
import { processRecords } from "../src/home/processes.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { makeAgentSecrets } from "../src/server/agent-secrets.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { bridgeForSupervisor, fixture } from "./fixture.ts";
import { bindFixture } from "./fixture-client.ts";
import { loadInstalledQuarks, runOnHome } from "./home.ts";
import type { Supervisor } from "./host-fixture.ts";
import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

test("an answer still saving when its quark is replaced is stopped before the new revision runs, which never hears of it", async () => {
  const root = await tempFolder("secret-replacement");
  const { home, installed } = await fixture(root, {});
  const run = Effect.runPromiseWith(
    await runOnHome(home, QuarkSecrets.layer)(Effect.context<QuarkSecrets>()),
  );
  const store = await run(QuarkSecrets);
  const supervisor: Supervisor = testSupervisor(installed, {
    launch,
    home,
    processes: processRecords(home),
    async secrets(identity, request, signal) {
      supervisor.bound(identity);
      if (request.action === "get")
        return run(store.get(identity.installation, request.key), { signal: signal });
      if (request.action === "set")
        await run(store.set(identity.installation, request.key, request.value), { signal: signal });
      else await run(store.delete(identity.installation, request.key), { signal: signal });
      return undefined;
    },
  });
  onTestFinished(() => supervisor.close());
  const ready = new Promise<void>((resolve) => {
    const stop = supervisor.subscribe((state) => {
      if (state.quarks[0]?.status === "ready") {
        stop();
        resolve();
      }
    });
  });
  supervisor.start();
  await ready;
  const queue = confirmationQueue();
  let release = () => {};
  const disk = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saving: AbortSignal | undefined;
  let entered = () => {};
  const savingStarted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let stopped = () => {};
  const savingStopped = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  // As main saves, on a slow disk whose write a stop still reaches before it commits.
  const secrets = await Effect.runPromise(
    makeAgentSecrets({
      installed: Effect.sync(() => supervisor.quarks),
      // Interrupted, its signal aborts, as the write a stop reaches before it commits.
      store: (secret, value) =>
        Effect.tryPromise({
          try: async (signal) => {
            saving = signal;
            entered();
            signal.addEventListener("abort", stopped, { once: true });
            await Promise.race([
              disk,
              new Promise((_, reject) =>
                signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
              ),
            ]);
            await run(store.set(secret.installation, secret.key, value), { signal: signal });
            supervisor.secretSet(secret, secret.key);
          },
          catch: (error) => error,
        }),
    }),
  );
  /** A change of the set, as `QuarkChanges` takes it: written, then the
   * host takes it across what the person's answers are bound to, then the
   * cards whose quark changed close. */
  const change = async (write: () => Promise<unknown>) => {
    await write();
    const next = await loadInstalledQuarks(home);
    await Effect.runPromise(
      secrets.across(
        next,
        Effect.promise(() => supervisor.apply(next)),
      ),
    );
    Effect.runSync(secrets.changed(next));
    return { ok: true };
  };
  const first = supervisor.quarks[0];
  if (!first) throw new Error("No fixture installed");
  const cardShown = queue.waiting(1);
  const asked = Effect.runPromise(
    secrets
      .ask({ quark: "fixture", key: "token" }, {})
      .pipe(Effect.provideService(Confirmations, queue.service)),
  );
  await cardShown;
  const [card] = queue.snapshot();
  queue.resolve({ id: card?.id ?? "", decision: "confirmed", inputValue: "for the first" });
  await savingStarted;
  // The person answered the first revision; it is replaced while the answer is written.
  const replaced = change(() => fixture(root, { marker: "second" }));
  await savingStopped;
  expect(saving?.aborted).toBe(true);
  release();
  await expect(replaced).resolves.toMatchObject({ ok: true });
  await expect(asked).resolves.toMatchObject({ ok: false, code: "QUARK_CHANGED" });
  await expect(run(store.get(first.installation, "token"))).resolves.toBeNull();
  // The second revision never hears of an answer given for the first.
  expect(supervisor.state.quarks[0]?.status).toBe("ready");
  const binding = bindFixture("fixture", bridgeForSupervisor(supervisor));
  onTestFinished(() => binding.dispose());
  await binding.ready();
  await expect(binding.service.heardSecrets({})).resolves.toEqual([]);
});

test("a saved secret's notice reaches only the revision the person answered for", async () => {
  const { home, installed } = await fixture(await tempFolder("secret-notice"));
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  const [quark] = installed;
  if (!quark) throw new Error("No fixture installed");
  const heard = () =>
    callNow(host, "fixture", { service: "fixture.workspace", member: "heardSecrets", input: {} });
  await host.secretSet({ ...identityOf(quark), revision: "f".repeat(64) }, "token");
  await expect(heard()).resolves.toEqual([]);
  await host.secretSet(identityOf(quark), "token");
  await expect(heard()).resolves.toEqual(["token"]);
});
