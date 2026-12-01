import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { secretFailure } from "../src/quark-host/secret-broker.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { bridgeForHost } from "./bridge-fixture.ts";
import { fixture } from "./fixture.ts";
import { bindFixture } from "./fixture-client.ts";
import { installQuark, loadInstalledQuarks, setQuarkEnabled } from "./home.ts";
import { testHost, toolValue } from "./host-fixture.ts";
import { editPackage } from "./package-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
async function makeFixture(options?: Parameters<typeof fixture>[1]) {
  const root = await tempFolder("host");
  return fixture(root, options);
}
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
});

test("installs an immutable copy; disabling preserves static contributions", async () => {
  const { source, home, installed } = await makeFixture();
  const quark = installed[0];
  if (!quark) throw new Error("Fixture did not install");
  await writeFile(join(source, QUARK_PACKAGE.renderer), "throw new Error('changed source');");
  expect(await readFile(join(quark.directory, QUARK_PACKAGE.renderer), "utf8")).not.toContain(
    "changed source",
  );
  await setQuarkEnabled(home, "fixture", false);
  const disabled = (await loadInstalledQuarks(home))[0];
  expect(disabled?.enabled).toBe(false);
  expect(disabled?.manifest.description).toBe("Fixture documentation");
});

test("rejects entrypoint traversal before installation", async () => {
  const { source, home } = await makeFixture();
  await editPackage(source, (manifest) => ({
    ...manifest,
    backend: { ...(manifest.backend as object), entry: "../escape" },
  }));
  await expect(installQuark(home, source)).rejects.toThrow(/backend\.entry:/);
});

test("an already cancelled call was never sent", async () => {
  const { home, installed } = await makeFixture();
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(
    callNow(
      host,
      "fixture",
      { service: "fixture.workspace", member: "increment", input: { amount: 1 } },
      cancelled.signal,
    ),
  ).rejects.toMatchObject({
    code: "ABORTED",
    detail: { mayHaveRun: false },
  });
  await expect(
    callNow(host, "fixture", { service: "fixture.workspace", member: "getState", input: {} }),
  ).resolves.toMatchObject({ value: 0 });
});

test("typed calls replicate authoritative state; MCP sees the same state and exposes only declared methods", async () => {
  const { home, installed } = await makeFixture();
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  const binding = bindFixture("fixture", bridgeForHost(host));
  cleanups.push(() => binding.dispose());
  const service = binding.service;
  await binding.ready();
  expect(service.status.value?.value).toBe(0);
  expect(await service.increment({ amount: 3 })).toBe(3);
  expect(service.status.value?.value).toBe(3);
  expect(await toolValue(host, "matter_fixture_get")).toMatchObject({ value: 3 });
  await expect(host.query("increment", {})).rejects.toMatchObject({ code: "UNKNOWN_OPERATION" });
  await binding.rebind(false);
  expect(service.status.value).toBeUndefined();
  await expect(service.getState({})).rejects.toThrow();
});

test("a quark's paced checks wait until one of its windows is on screen, and run as it comes", async () => {
  const { home, installed } = await makeFixture({ paced: true });
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  const paced = (member = "paced") =>
    callNow(host, "fixture", { service: "fixture.agent", member, input: {} });
  // The fixture waits for a later off-screen pace's first check: the
  // earlier pace has reached its visibility gate before this answers.
  expect(await paced()).toBe(0);
  host.setSeen(["fixture"]);
  expect(await paced("awaitPaced")).toBe(1);
  // A restart keeps what is on screen: it checks as it starts.
  await host.apply([]);
  await host.apply(installed);
  expect(await paced("awaitPaced")).toBe(1);
});

test("failed activation retains static docs and does not fail the host", async () => {
  const { home, installed } = await makeFixture({ activation: "throw" });
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state.hostStatus).toBe("ready");
  expect(host.state.quarks[0]?.status).toBe("failed");
  expect(host.state.quarks[0]?.manifest.description).toBe("Fixture documentation");
  // Agents read what it threw; the person, that it didn't start.
  expect(host.state.quarks[0]?.detail).toContain("startup failed");
  expect(host.state.quarks[0]?.error).not.toContain("startup failed");
  await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
  });
});

test("a quark whose start fails as Matter can't read its secrets says so, with Matter's guidance, not that its package needs a fix", async () => {
  const { home, installed } = await makeFixture({ secretAtStart: true });
  // As main answers when a secret's file can't be read.
  const host = testHost(installed, home, {
    secrets: async () => {
      throw secretFailure("SECRET_STORE_FAILED");
    },
  });
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state.quarks[0]?.status).toBe("failed");
  const refused = toolValue(host, "matter_fixture_get");
  await expect(refused).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Fixture isn't running: Secret storage request failed",
    guidance: "Try again; if it keeps failing, set the secret again in Settings.",
    detail: { cause: "SECRET_STORE_FAILED" },
  });
  await expect(refused).rejects.not.toMatchObject({
    guidance: expect.stringContaining("package needs a fix"),
  });
});

test("a quark whose start fails coded, with guidance for agents alone, is refused with that cause and its guidance", async () => {
  const { home, installed } = await makeFixture({ activation: "coded" });
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state.quarks[0]?.status).toBe("failed");
  const refused = toolValue(host, "matter_fixture_get");
  await expect(refused).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Fixture isn't running: Sign in to continue.",
    agentGuidance: "Ask the person to sign in on its settings page.",
    detail: { cause: "SIGN_IN_REQUIRED" },
  });
  await expect(refused).rejects.not.toMatchObject({
    guidance: expect.stringContaining("package needs a fix"),
  });
});

test("a start that fails while its cleanup fails too says the start's cause, and its log has the cleanup's", async () => {
  const { home, installed } = await makeFixture({ activation: "coded", cleanupFails: true });
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
    detail: { cause: "SIGN_IN_REQUIRED" },
  });
  // Written before its start answered, which ends its process.
  expect(await readFile(join(home, "logs", "fixture.quark.log"), "utf8")).toContain(
    "cleanup refused",
  );
});

test("startup timeout marks only the affected quark failed", async () => {
  const { home, installed } = await makeFixture({ activation: "hang" });
  const host = testHost(installed, home, { activationMs: 20 });
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state.hostStatus).toBe("ready");
  expect(host.state.quarks[0]).toMatchObject({ status: "failed", error: expect.any(String) });
});

test("shutdown cancels in-flight service work and refuses new calls", async () => {
  const { home, installed } = await makeFixture();
  const host = testHost(installed, home);
  await host.start();
  const pending = callNow(host, "fixture", {
    service: "fixture.workspace",
    member: "wait",
    input: {},
  });
  const result = expect(pending).rejects.toThrow();
  await host.dispose();
  await result;
  expect(host.state.hostStatus).toBe("stopped");
  await expect(
    callNow(host, "fixture", { service: "fixture.workspace", member: "getState", input: {} }),
  ).rejects.toThrow();
});

test("cleanup failure remains visible and is propagated to supervision", async () => {
  const { home, installed } = await makeFixture({ cleanupFails: true });
  const host = testHost(installed, home);
  await host.start();
  await expect(host.dispose()).rejects.toThrow();
  expect(host.state.hostStatus).toBe("failed");
  // The person reads that it failed; why, as the process said it, is in its log.
  expect(host.state.quarks[0]?.error).toEqual(expect.any(String));
  expect(host.state.quarks[0]?.error).not.toContain("cleanup refused");
  expect(await readFile(join(home, "logs", "fixture.log"), "utf8")).toContain("cleanup refused");
});

test("a cleanup that fails while the quark still starts stays visible and fails the shutdown", async () => {
  const { home, installed } = await makeFixture({
    activation: "delay",
    cleanupFails: true,
    journal: true,
  });
  const host = testHost(installed, home);
  const starting = host.start();
  // Its code has started: it activates, slowly.
  await expect
    .poll(() => readFile(join(home, "quarks", "fixture", "journal.txt"), "utf8").catch(() => ""))
    .toContain("start");
  expect(host.state.quarks[0]?.status).toBe("starting");
  await expect(host.dispose()).rejects.toThrow();
  await starting;
  expect(host.state.hostStatus).toBe("failed");
  expect(host.state.quarks[0]).toMatchObject({ status: "failed", error: expect.any(String) });
  expect(host.state.quarks[0]?.error).not.toContain("cleanup refused");
  expect(await readFile(join(home, "logs", "fixture.log"), "utf8")).toContain("cleanup refused");
});

test("a rejected package is never activated and retains its failure metadata", async () => {
  const { home, installed } = await makeFixture();
  const rejected = installed.map((quark) => ({ ...quark, error: "Installed package changed" }));
  const host = testHost(rejected, home);
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state.quarks[0]?.status).toBe("unavailable");
  expect(host.state.quarks[0]?.error).toBe("Installed package changed");
  // Its fix is in its source: turning it off and on can't help.
  await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Fixture can't run.",
    agentGuidance: expect.stringContaining("Installed package changed"),
    guidance: expect.any(String),
  });
});

test("a Node-only host refuses secret access when no native capability is installed", async () => {
  const { home, installed } = await makeFixture();
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  const binding = bindFixture("fixture", bridgeForHost(host));
  cleanups.push(() => binding.dispose());
  const service = binding.service;
  await binding.ready();

  await expect(service.getSecret({ key: "database" })).rejects.toThrow();
});
