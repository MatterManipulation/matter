import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import type { MatterState } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { MATTER_TOOL_NAMES } from "../src/sdk/matter-names.ts";
import { bridgeForHost } from "./bridge-fixture.ts";
import { bridgeForSupervisor, fixture } from "./fixture.ts";
import { bindFixture } from "./fixture-client.ts";
import { loadInstalledQuarks, setQuarkEnabled } from "./home.ts";
import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { callNowOn } from "./page-call.ts";
import { pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
});
async function pair(options: Parameters<typeof fixture>[1] = {}) {
  const root = await tempFolder("two-quarks");
  await fixture(root, { id: "alpha" });
  return fixture(root, { ...options, id: "beta" });
}
async function start(home: string) {
  const supervisor = testSupervisor(await loadInstalledQuarks(home), {
    launch,
    home,
    processes: processRecords(home),
  });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  // Starting the host takes longer while the whole suite runs.
  await expect.poll(() => supervisor.state.hostStatus, { timeout: 15_000 }).toBe("ready");
  return supervisor;
}
async function bind(id: string, desktop: DesktopBridge) {
  const binding = bindFixture(id, desktop);
  cleanups.push(() => binding.dispose());
  await binding.ready();
  return { binding, service: binding.service };
}
async function rpc(home: string, method: string, params?: unknown) {
  const configFile = join(home, "mcp.json");
  await expect.poll(async () => readFile(configFile, "utf8").catch(() => null)).not.toBeNull();
  const config = JSON.parse(await readFile(configFile, "utf8"));
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(await outsideSession(config.url, token)),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(response.status).toBe(200);
  return (await response.json()).result;
}
function listening(port: number): Promise<boolean> {
  return new Promise((resolveListening) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolveListening(true);
    });
    socket.once("error", () => resolveListening(false));
  });
}

test("two installed quarks keep typed calls, replicated state, and MCP operations separate, each in its own process", async () => {
  const { home, installed } = await pair();
  expect(installed.map((quark) => quark.manifest.id)).toEqual(["alpha", "beta"]);
  const supervisor = await start(home);
  const desktop = bridgeForSupervisor(supervisor);
  const { service: alpha } = await bind("alpha", desktop);
  const { service: beta } = await bind("beta", desktop);
  expect(await alpha.increment({ amount: 3 })).toBe(3);
  expect(await beta.increment({ amount: 10 })).toBe(10);
  await expect.poll(() => alpha.status.value?.value).toBe(3);
  await expect.poll(() => beta.status.value?.value).toBe(10);
  expect((await alpha.getState({})).pid).not.toBe((await beta.getState({})).pid);
  const listed = await rpc(home, "tools/list");
  expect(listed.tools.map((tool: { name: string }) => tool.name)).toEqual([
    ...MATTER_TOOL_NAMES,
    "matter_alpha_get",
    "matter_beta_get",
  ]);
  for (const [name, value] of [
    ["matter_alpha_get", 3],
    ["matter_beta_get", 10],
  ] as const) {
    const result = await rpc(home, "tools/call", { name, arguments: {} });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ value });
  }
  await expect(
    callNowOn(supervisor, "alpha", "foreign", {
      service: "beta.workspace",
      member: "getState",
      input: {},
    }),
    // Refused by main, which routes alpha's calls only to what alpha serves.
  ).rejects.toMatchObject({ code: "UNKNOWN_METHOD" });
});

test("a failed quark leaves the healthy worker quark callable and only its own MCP operations unavailable", async () => {
  const { home } = await pair({ activation: "throw" });
  const supervisor = await start(home);
  const { service: alpha } = await bind("alpha", bridgeForSupervisor(supervisor));
  expect(await alpha.increment({ amount: 4 })).toBe(4);
  expect(supervisor.state.quarks.find((quark) => quark.manifest.id === "beta")).toMatchObject({
    status: "failed",
    manifest: { description: "beta documentation" },
  });
  expect((await rpc(home, "tools/list")).tools.map((tool: { name: string }) => tool.name)).toEqual([
    ...MATTER_TOOL_NAMES,
    "matter_alpha_get",
  ]);
  const failed = await rpc(home, "tools/call", { name: "matter_beta_get", arguments: {} });
  expect(JSON.parse(failed.content[0].text)).toMatchObject({
    ok: false,
    code: "QUARK_NOT_RUNNING",
  });
});

test("a quark stuck in asynchronous activation does not block its healthy peer and times out alone", async () => {
  const { home, installed } = await pair({ activation: "hang" });
  // The hanging quark must come first: sequential startup would otherwise pass this test.
  // Long enough for the healthy one to start, bind and answer on a loaded machine.
  const host = testHost([...installed].reverse(), home, { activationMs: 5_000 });
  cleanups.push(() => host.dispose());
  let finishedStarting = false;
  const starting = host.start().then(() => {
    finishedStarting = true;
  });
  await expect
    .poll(() => host.state.quarks.find((quark) => quark.manifest.id === "alpha")?.status, {
      interval: 5,
    })
    .toBe("ready");
  const { service: alpha } = await bind("alpha", bridgeForHost(host));
  expect(await alpha.increment({ amount: 7 })).toBe(7);
  expect(finishedStarting).toBe(false);
  expect(host.state.quarks.find((quark) => quark.manifest.id === "beta")?.status).toBe("starting");
  await starting;
  expect(host.state.quarks.find((quark) => quark.manifest.id === "beta")).toMatchObject({
    status: "failed",
    error: expect.any(String),
  });
  expect(await alpha.increment({ amount: 1 })).toBe(8);
});

test("turning a quark off and on applies through host restarts and keeps each quark's saved setting", async () => {
  const { home } = await pair();
  const supervisor = await start(home);
  const restart = async () => {
    await supervisor.restart(await loadInstalledQuarks(home));
    await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  };
  const alpha = await bind("alpha", bridgeForSupervisor(supervisor));
  const beta = await bind("beta", bridgeForSupervisor(supervisor));
  await alpha.service.saveSetting({ value: "alpha preference" });
  await beta.service.saveSetting({ value: "beta preference" });
  await alpha.binding.dispose();
  await beta.binding.dispose();
  await setQuarkEnabled(home, "beta", false);
  await restart();
  const retained = await bind("alpha", bridgeForSupervisor(supervisor));
  expect(await retained.service.getState({})).toMatchObject({
    setting: "alpha preference",
  });
  expect(supervisor.state.quarks.find((quark) => quark.manifest.id === "beta")).toMatchObject({
    status: "disabled",
    manifest: { description: "beta documentation" },
  });
  // The new host writes its own endpoint; until then the old one's refuses.
  const tools = async () =>
    ((await rpc(home, "tools/list").catch(() => undefined))?.tools ?? []).map(
      (tool: { name: string }) => tool.name,
    );
  await expect.poll(tools).toEqual([...MATTER_TOOL_NAMES, "matter_alpha_get"]);
  await retained.service.saveSetting({ value: "alpha changed" });
  await retained.binding.dispose();
  await setQuarkEnabled(home, "beta", true);
  await restart();
  const restoredAlpha = await bind("alpha", bridgeForSupervisor(supervisor));
  const restoredBeta = await bind("beta", bridgeForSupervisor(supervisor));
  expect(await restoredAlpha.service.getState({})).toMatchObject({
    setting: "alpha changed",
  });
  expect(await restoredBeta.service.getState({})).toMatchObject({
    setting: "beta preference",
  });
});

test("one quark's process crashing fails only that quark and its children; the other keeps running", async () => {
  const { home, installed } = await pair();
  const supervisor = await start(home);
  const alpha = await bind("alpha", bridgeForSupervisor(supervisor));
  const beta = await bind("beta", bridgeForSupervisor(supervisor));
  // The window unbinds a quark that isn't ready, as Matter's shell does.
  const unsubscribe = supervisor.subscribe((state) => {
    if (state.quarks.find((quark) => quark.manifest.id === "alpha")?.status !== "ready")
      void alpha.binding.rebind(false);
  });
  cleanups.push(async () => unsubscribe());
  const first = await alpha.service.startChild({});
  const second = await beta.service.startChild({});
  expect(await listening(first.port)).toBe(true);
  expect(await listening(second.port)).toBe(true);
  process.kill(pidOf(first), "SIGKILL");
  await expect
    .poll(() => supervisor.state.quarks.map((quark) => quark.status))
    .toEqual(["failed", "ready"]);
  expect(supervisor.state.hostStatus).toBe("ready");
  await expect.poll(() => alpha.service.status.value).toBeUndefined();
  await expect.poll(() => listening(first.port)).toBe(false);
  // Beta, its child and its live state are untouched.
  expect(await listening(second.port)).toBe(true);
  expect(await beta.service.increment({ amount: 5 })).toBe(5);
  await expect.poll(() => beta.service.status.value?.value).toBe(5);
  expect(supervisor.state.quarks.map((quark) => quark.manifest.description)).toEqual([
    "alpha documentation",
    "beta documentation",
  ]);
  // The same package again starts the failed one afresh; beta keeps its process.
  expect(await supervisor.apply(installed)).toBe(true);
  await expect.poll(() => supervisor.state.quarks[0]?.status).toBe("ready");
  await alpha.binding.rebind(true);
  await alpha.binding.ready();
  expect(await alpha.service.increment({ amount: 2 })).toBe(2);
  expect((await beta.service.getState({})).pid).toBe(second.pid);
});

test("Start again starts only the failed quark it names; another that failed stays failed", async () => {
  const { home } = await pair();
  const supervisor = await start(home);
  const alpha = await bind("alpha", bridgeForSupervisor(supervisor));
  const beta = await bind("beta", bridgeForSupervisor(supervisor));
  const children = [await alpha.service.startChild({}), await beta.service.startChild({})];
  for (const child of children) process.kill(pidOf(child), "SIGKILL");
  await expect
    .poll(() => supervisor.state.quarks.map((quark) => quark.status))
    .toEqual(["failed", "failed"]);
  expect(await supervisor.startAgain("alpha")).toBe(true);
  expect(supervisor.state.quarks.map((quark) => quark.status)).toEqual(["ready", "failed"]);
  // Asked again while it runs, it starts nothing.
  expect(await supervisor.startAgain("alpha")).toBe(true);
  expect(supervisor.state.quarks.map((quark) => quark.status)).toEqual(["ready", "failed"]);
});

test("turning one quark off and on applies to it alone, in the same host", async () => {
  const { home } = await pair();
  const supervisor = await start(home);
  const alpha = await bind("alpha", bridgeForSupervisor(supervisor));
  expect(await alpha.service.increment({ amount: 7 })).toBe(7);
  const tools = async () =>
    ((await rpc(home, "tools/list"))?.tools ?? []).map((tool: { name: string }) => tool.name);

  await setQuarkEnabled(home, "beta", false);
  await expect(supervisor.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(supervisor.state.quarks.find((quark) => quark.manifest.id === "beta")?.status).toBe(
    "disabled",
  );
  expect(await tools()).toEqual([...MATTER_TOOL_NAMES, "matter_alpha_get"]);

  await setQuarkEnabled(home, "beta", true);
  await expect(supervisor.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(supervisor.state.quarks.find((quark) => quark.manifest.id === "beta")?.status).toBe(
    "ready",
  );
  expect(await tools()).toEqual([...MATTER_TOOL_NAMES, "matter_alpha_get", "matter_beta_get"]);
  // Alpha kept its count and its binding: it never started again.
  expect(await alpha.service.increment({ amount: 1 })).toBe(8);
  await alpha.binding.dispose();
});

test("each start of a quark's process takes a run no other start took, across host restarts", async () => {
  const { home } = await pair();
  const supervisor = await start(home);
  const alpha = () => supervisor.state.quarks.find((quark) => quark.manifest.id === "alpha");
  await expect.poll(() => alpha()?.status).toBe("ready");
  const first = alpha()?.run;
  expect(first).toEqual(expect.any(Number));
  await supervisor.restart(await loadInstalledQuarks(home));
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  await expect.poll(() => alpha()?.status).toBe("ready");
  expect(alpha()?.run).toEqual(expect.any(Number));
  expect(alpha()?.run).not.toBe(first);
});

/** Alpha's run once Matter on `home` has started and alpha is ready,
 * heard from the host's own state as it changes, never polled. */
async function alphaReady(home: string) {
  const supervisor = testSupervisor(await loadInstalledQuarks(home), {
    launch,
    home,
    processes: processRecords(home),
  });
  cleanups.push(() => supervisor.close());
  const ready = (state: MatterState) =>
    state.hostStatus === "ready" &&
    state.quarks.find((quark) => quark.manifest.id === "alpha")?.status === "ready";
  const heard = new Promise<MatterState>((done) => {
    const stop = supervisor.subscribe((state) => {
      if (!ready(state)) return;
      stop();
      done(state);
    });
  });
  supervisor.start();
  const state = await heard;
  return { supervisor, run: state.quarks.find((quark) => quark.manifest.id === "alpha")?.run };
}

test("a run's number is never met again after Matter itself starts again", async () => {
  const { home } = await pair();
  const first = await alphaReady(home);
  await first.supervisor.close();
  // Another start of Matter on the same home, which takes time of its own:
  // its numbers count on from its start's time. A page that outlived the
  // first must not meet its run's number again.
  const second = await alphaReady(home);
  expect(second.run).toEqual(expect.any(Number));
  expect(second.run).not.toBe(first.run);
});
