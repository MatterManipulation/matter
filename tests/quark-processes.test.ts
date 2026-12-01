import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { identityOf } from "../src/quark-host/identity.ts";
import { QUARK_CALLS_IN_FLIGHT } from "../src/quark-host/process-protocol.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { RequestCaller } from "../src/sdk/confirmations.ts";
import { bridgeForHost } from "./bridge-fixture.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { testEndpoint } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { bindFixture } from "./fixture-client.ts";
import { loadInstalledQuarks, removeQuark, setQuarkEnabled } from "./home.ts";
import {
  launch,
  type QuarkHost,
  testHost,
  testSupervisor,
  toolValue,
  untilHost,
} from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { callNow, callNowOn } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
  cleanups.length = 0;
});
async function root() {
  const folder = await tempFolder("processes");
  return folder;
}
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}
const call = (member: string, args: unknown = {}) => ({
  service: "fixture.workspace",
  member,
  input: args as never,
});

// On Windows the jobs of a Matter that died end with it; tested in process-group.test.ts.
test.skipIf(process.platform === "win32")(
  "the next Matter on a home ends the groups a dead one left, blocked quarks included",
  async () => {
    const folder = await root();
    const { home, installed } = await fixture(folder);
    // A host that never notices: its watchdog would wait a minute.
    const first = testHost(installed, home, { launch: { ...launch, silentMs: 60_000 } });
    cleanups.push(() => first.dispose());
    await first.start();
    const child = (await callNow(first, "fixture", call("startChild"))) as {
      port: number;
      pid: number;
    };
    const entered = new Promise<void>((resolve) => {
      const stop = first.subscribeLogs((_, line) => {
        if (line.includes("Blocking event loop")) resolve();
      });
      cleanups.push(async () => stop());
    });
    void callNow(first, "fixture", call("block")).catch(() => {});
    await entered;
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([
      { pid: child.pid, ends: "group", started: expect.any(String) },
    ]);
    // Matter died without stopping it; the next one ends the blocked group first.
    const next = testSupervisor(installed, { launch, home, processes: processRecords(home) });
    cleanups.push(() => next.close());
    next.start();
    await expect.poll(() => next.state.hostStatus).toBe("ready");
    expect(await listening(child.port)).toBe(false);
    expect(() => process.kill(child.pid, 0)).toThrow();
    const fresh = (await callNowOn(next, "fixture", "fresh", {
      service: "fixture.workspace",
      member: "getState",
      input: {},
    })) as { pid: number };
    expect(fresh.pid).not.toBe(child.pid);
  },
);

test("a quark process that ends before it says anything fails with what Node printed", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home, {
    launch: { ...launch, entry: join(folder, "missing", "quark-process.mjs") },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0]).toMatchObject({
    status: "failed",
    error: expect.any(String),
  });
  await expect
    .poll(() => readFile(join(home, "logs", "fixture.log"), "utf8").catch(() => ""))
    .toContain("Cannot find module");
});

test("a quark that crashes fails with what it threw, and its log keeps the stack", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  await callNow(host, "fixture", call("crash"));
  // What it threw is the agents' detail; the person's line says only that it stopped.
  await untilHost(host, (state) => state.quarks[0]?.status === "failed");
  expect(host.state.quarks[0]?.detail).toContain("fixture crashed");
  expect(host.state.quarks[0]?.error).not.toContain("fixture crashed");
  await expect
    .poll(() => readFile(join(home, "logs", "fixture.log"), "utf8").catch(() => ""))
    .toMatch(/\n {2}Error: fixture crashed\n {6}at .*index\.ts:\d+/);
});

test("a quark process runs under Electron as Node, as in Matter", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const electron = createRequire(import.meta.url)("electron") as string;
  const host = testHost(installed, home, {
    launch: { ...launch, node: electron, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0]?.status, host.state.quarks[0]?.error).toBe("ready");
  await expect(callNow(host, "fixture", call("increment", { amount: 2 }))).resolves.toBe(2);
});

test("a quark runs SQL through the better-sqlite3 its package carries, in its own process", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { sql: true });
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0]?.status, host.state.quarks[0]?.error).toBe("ready");
  await expect(callNow(host, "fixture", call("sql"))).resolves.toEqual({ n: 42 });
});

test("a switch turned off while its confirmation is open is off when the answer arrives", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { permission: "act" });
  let answer: ((decision: "confirmed") => void) | undefined;
  const host = testHost(installed, home, {
    permissions: {
      installations: { [installed[0]?.installation ?? "missing"]: { act: true } },
      seeWindows: true,
    },
    confirmations: () => ({
      waiting: true,
      outcome: new Promise((resolve) => {
        answer = (decision) => resolve({ decision });
      }),
    }),
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const result = callNow(
    host,
    "fixture",
    call("confirmThenAllowed", { title: "Act?", rows: [], confirmLabel: "Act" }),
  );
  await expect.poll(() => answer).toBeDefined();
  host.setPermissions({ installations: {}, seeWindows: true });
  answer?.("confirmed");
  await expect(result).resolves.toEqual({ decision: "confirmed", allowed: false });
});

/** What Matter answers a call whose allowed action, the fixture's, is off. */
const actOff = {
  code: "PERMISSION_OFF",
  message: "“Act as the person” isn't allowed for Fixture.",
};
/** The fixture with its allowed action `act` on, whose requests wait for
 * the person: `asked` names each card put to them, `decide` answers one, the
 * last by default. */
async function acting(options: Parameters<typeof fixture>[1]) {
  const { home, installed } = await fixture(await root(), { permission: "act", ...options });
  const asked: string[] = [];
  /** Who each card was for, as Matter stamped it: none outside any call. */
  const callers: (RequestCaller | undefined)[] = [];
  const answers: ((decision: "confirmed" | "cancelled") => void)[] = [];
  const host = testHost(installed, home, {
    permissions: {
      installations: { [installed[0]?.installation ?? "missing"]: { act: true } },
      seeWindows: true,
    },
    confirmations: (_, card, _signal, caller) => {
      asked.push(card.title);
      callers.push(caller);
      return {
        waiting: true,
        outcome: new Promise((resolve) => {
          answers.push((decision) => resolve({ decision }));
        }),
      };
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  return {
    host,
    asked,
    callers,
    decide: (decision: "confirmed" | "cancelled", card = answers.length - 1) =>
      answers[card]?.(decision),
    switchOff: () => host.setPermissions({ installations: {}, seeWindows: true }),
  };
}
const card = { title: "Act?", rows: [], confirmLabel: "Act" };

test("a call whose allowed action stays on goes on with the person's yes", async () => {
  const { host, asked, decide } = await acting({ gated: { member: "confirmedIncrement" } });
  const result = callNow(host, "fixture", call("confirmedIncrement", { amount: 1 }));
  await expect.poll(() => asked).toEqual(["Add?"]);
  decide("confirmed");
  await expect(result).resolves.toBe(1);
});

test("an allowed action turned off while its call's confirmation waits ends the call at the yes, which the quark never hears", async () => {
  const { host, asked, decide, switchOff } = await acting({
    gated: { member: "confirmedIncrement" },
  });
  const result = callNow(host, "fixture", call("confirmedIncrement", { amount: 1 }));
  const ended = expect(result).rejects.toMatchObject(actOff);
  await expect.poll(() => asked).toEqual(["Add?"]);
  switchOff();
  decide("confirmed");
  await ended;
  expect(await callNow(host, "fixture", call("getState"))).toMatchObject({ value: 0 });
});

test("a call its switch ends at a yes reads as that yes, whatever the person said before", async () => {
  const { host, asked, decide, switchOff } = await acting({ operationMember: "declineThenTwo" });
  const turns: string[] = [];
  const result = host.runTool("fixture", "matter_fixture_get", {}, undefined, (turn) =>
    turns.push(turn),
  );
  // What its task reads as the call ends.
  const atEnd = result.then(
    () => [],
    () => [...turns],
  );
  await expect.poll(() => asked).toEqual(["First?"]);
  decide("cancelled");
  await expect.poll(() => asked).toEqual(["First?", "One?", "Two?"]);
  switchOff();
  decide("confirmed", 1);
  expect(await atEnd).toEqual(["asking", "cancelled", "asking", "confirmed"]);
  await expect(result).rejects.toMatchObject(actOff);
});

test("a call stopped while the person is asked again reads as unanswered, whatever they said before", async () => {
  const { host, asked, decide } = await acting({ operationMember: "declineThenTwo" });
  const turns: string[] = [];
  const stop = new AbortController();
  const result = host.runTool("fixture", "matter_fixture_get", {}, stop.signal, (turn) =>
    turns.push(turn),
  );
  const atEnd = result.then(
    () => [],
    () => [...turns],
  );
  await expect.poll(() => asked).toEqual(["First?"]);
  decide("cancelled");
  await expect.poll(() => asked).toEqual(["First?", "One?", "Two?"]);
  stop.abort();
  expect(await atEnd).toEqual(["asking", "cancelled", "asking", "timeout"]);
});

test("a confirmation asked while its call's allowed action is off ends the call, and nobody is asked", async () => {
  const { host, asked, switchOff } = await acting({ gated: { member: "confirmWhenReleased" } });
  const result = callNow(host, "fixture", call("confirmWhenReleased", card));
  const ended = expect(result).rejects.toMatchObject(actOff);
  // Past main's check as it began, the call holds before it asks.
  await expect
    .poll(
      async () =>
        ((await callNow(host, "fixture", call("getState"))) as { waiting: number }).waiting,
    )
    .toBe(1);
  switchOff();
  await callNow(host, "fixture", call("release"));
  await ended;
  expect(asked).toEqual([]);
});

test("a request from an agent Matter can't name ends its call, and nobody is asked", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { operationMember: "ship" });
  const asked: string[] = [];
  const host = testHost(installed, home, {
    describeAgent: async () => {
      throw matterFailureOf({
        code: "AGENT_UNKNOWN",
        message: "Matter doesn't know the agent that called.",
      });
    },
    confirmations: (_, card) => {
      asked.push(card.title);
      return { waiting: true, outcome: Promise.resolve({ decision: "confirmed" }) };
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const installation = installed[0]?.installation ?? "missing";
  await expect(
    host.runTool(
      "fixture",
      "matter_fixture_get",
      {},
      undefined,
      undefined,
      quarkCaller({ installation, key: "c1-builder" }, "life-1"),
    ),
  ).rejects.toMatchObject({ code: "AGENT_UNKNOWN" });
  expect(asked).toEqual([]);
});

test("a burst of provider updates reaches its consumer's process and the window, in order", async () => {
  const folder = await root();
  await fixture(folder, { id: "provider" });
  const { home } = await fixture(folder, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  const binding = bindFixture("provider", bridgeForHost(host));
  cleanups.push(() => binding.dispose());
  const provider = binding.service;
  await binding.ready();
  // Past Chord's reset threshold of 100 pending updates.
  await expect(
    callNow(host, "provider", {
      service: "provider.workspace",
      member: "burst",
      input: { count: 300 },
    }),
  ).resolves.toBe(300);
  await expect.poll(() => provider.status.value?.value).toBe(300);
  await expect
    .poll(() =>
      toolValue(host, "matter_consumer_get").then((state) => (state as { value: number }).value),
    )
    .toBe(300);
});

test("load stays bounded: a quark takes 64 calls at once, MCP 16 requests, and the rest still answers", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { operationMember: "wait" });
  const host = testHost(installed, home, {
    confirmations: () => ({ waiting: true, outcome: Promise.resolve({ decision: "cancelled" }) }),
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const controller = new AbortController();
  const waits = Array.from({ length: QUARK_CALLS_IN_FLIGHT }, () =>
    callNow(host, "fixture", call("wait"), controller.signal).catch(() => "cancelled"),
  );
  await expect(callNow(host, "fixture", call("getState"))).rejects.toMatchObject({
    code: "QUARK_BUSY",
  });
  controller.abort();
  await Promise.all(waits);
  await expect
    .poll(() =>
      callNow(host, "fixture", call("getState")).then(
        (state) => (state as { waiting: number }).waiting,
      ),
    )
    .toBe(0);

  // Sixteen agent calls wait in the quark; a seventeenth is answered busy.
  const mcp = await testEndpoint(host, home);
  cleanups.push(() => mcp.close());
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const session = await outsideSession(mcp.url, token);
  const post = (signal?: AbortSignal) =>
    fetch(mcp.url, {
      method: "POST",
      signal,
      headers: {
        authorization: `Bearer ${token}`,
        ...session,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "matter_fixture_get", arguments: {} },
      }),
    });
  const agents = new AbortController();
  const pending = Array.from({ length: 16 }, () => post(agents.signal).catch(() => null));
  await expect
    .poll(() =>
      callNow(host, "fixture", call("getState")).then(
        (state) => (state as { waiting: number }).waiting,
      ),
    )
    .toBe(16);
  // A call past them fails as data an agent reads, with nothing run.
  expect(JSON.stringify(await (await post()).json())).toContain("MATTER_BUSY");
  // Confirmations still get through while the quark and the endpoint are full.
  await expect(
    callNow(host, "fixture", call("confirm", { title: "Busy?", rows: [], confirmLabel: "Go" })),
  ).resolves.toEqual({ decision: "cancelled" });
  // Aborting an agent's request cancels its call in the quark.
  agents.abort();
  await Promise.all(pending);
  await expect
    .poll(() =>
      callNow(host, "fixture", call("getState")).then(
        (state) => state as { waiting: number; cancellations: number },
      ),
    )
    .toMatchObject({ waiting: 0 });
  expect(host.state.quarks[0]?.status).toBe("ready");
});

test("a quark whose process can't start fails, and Matter carries on", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home, { launch: { ...launch, node: "/nowhere/node" } });
  cleanups.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0]?.status).toBe("failed");
  expect(host.state.hostStatus).toBe("ready");
  // Its tools say why they can't run, as a coded failure an agent can act on.
  await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    detail: { quark: "fixture", status: "failed" },
  });
});

test("a quark whose group can't be recorded doesn't run", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  // A directory where the record goes: nothing can be renamed over it.
  const host = testHost(installed, home);
  await mkdir(join(home, "processes.json", "taken"), { recursive: true });
  cleanups.push(() => host.dispose());
  await host.start().catch(() => {});
  expect(host.state.quarks[0]?.status).toBe("failed");
  expect(host.state.quarks[0]?.error).toEqual(expect.any(String));
  expect(host.state.quarks[0]?.detail).toContain(join(home, "processes.json"));
});

test("a consumer turned off while its provider runs still reaches it to clean up", async () => {
  const folder = await root();
  await fixture(folder, { id: "provider" });
  const { home } = await fixture(folder, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    cleanupDependency: true,
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  await setQuarkEnabled(home, "consumer", false);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect(toolValue(host, "matter_provider_get")).resolves.toMatchObject({
    setting: "consumer released",
  });
});

test("a quark stuck while stopping is ended at the grace, and that counts as a failed cleanup", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { cleanupHangs: true });
  const host = testHost(installed, home);
  await host.start();
  await expect(host.dispose()).rejects.toThrow();
  expect(host.state.quarks[0]?.error).toEqual(expect.any(String));
});

test("the MCP endpoint takes one message per request, never a batch", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  const mcp = await testEndpoint(host, home);
  cleanups.push(() => mcp.close());
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const batch = Array.from({ length: 20 }, (_, id) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "matter_fixture_get", arguments: {} },
  }));
  const response = await fetch(mcp.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(batch),
  });
  expect(response.status).toBe(400);
});

test("stopping answers after the backend process has exited", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  const { pid } = (await callNow(host, "fixture", call("getState"))) as { pid: number };
  await host.dispose();
  expect(() => process.kill(pid, 0)).toThrow();
});

test("an update interrupts calls without replay and leaves other quarks serving", async () => {
  const folder = await root();
  await fixture(folder, { id: "alpha" });
  const { home } = await fixture(folder, { id: "beta" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanups.push(() => host.dispose());
  await host.start();
  const workspace = (id: string, member: string) => ({
    service: `${id}.workspace`,
    member,
    input: {},
  });
  const beta = await toolValue(host, "matter_beta_get");
  const pending = callNow(host, "alpha", workspace("alpha", "wait"));
  const interrupted = expect(pending).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    detail: { mayHaveRun: true },
  });
  await expect
    .poll(() => callNow(host, "alpha", workspace("alpha", "getState")))
    .toMatchObject({ waiting: 1 });
  await fixture(folder, { id: "alpha", marker: "replacement", activation: "delay" });
  const applying = host.apply(await loadInstalledQuarks(home));
  await untilHost(host, (state) =>
    state.quarks.some((quark) => quark.manifest.id === "alpha" && quark.status === "starting"),
  );
  await interrupted;
  await expect(host.query("matter_alpha_get", {})).rejects.toMatchObject({
    code: "QUARKS_STARTING",
  });
  expect(await toolValue(host, "matter_beta_get")).toEqual(beta);
  await writeFile(join(quarkDataDir(home, "alpha"), "release"), "");
  await applying;
  await expect(callNow(host, "alpha", workspace("alpha", "getState"))).resolves.toMatchObject({
    marker: "replacement",
    waiting: 0,
  });
});

test.each(["update", "disable", "remove"])(
  "a failed stop during %s leaves only its slot failed and disposal still stops providers",
  async (change) => {
    const folder = await root();
    await fixture(folder, { id: "provider" });
    const { home } = await fixture(folder, {
      id: "consumer",
      dependency: { quark: "provider", service: "provider.workspace" },
    });
    // The consumer's cleanup can't be verified: what it ran for main may still run.
    let unverified = false;
    const host = testHost(await loadInstalledQuarks(home), home, {
      releaseAgents: async ({ id }) => {
        if (unverified && id === "consumer")
          throw matterFailureOf({
            code: "PROCESS_STOP_FAILED",
            message: "Exit could not be verified",
          });
      },
    });
    cleanups.push(() => host.dispose());
    await host.start();
    const before = (await toolValue(host, "matter_provider_get")) as { pid: number };
    await toolValue(host, "matter_consumer_get");
    unverified = true;
    await fixture(folder, { id: "provider", marker: "replacement" });
    const next = (await loadInstalledQuarks(home)).flatMap((quark) => {
      if (quark.manifest.id !== "consumer") return [quark];
      if (change === "remove") return [];
      return [{ ...quark, enabled: change !== "disable", revision: "replacement" }];
    });
    await expect(host.apply(next)).resolves.toBe(true);
    expect(host.state.hostStatus).toBe("ready");
    expect(host.state.quarks.find((quark) => quark.manifest.id === "consumer")).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("Exit could not be verified"),
    });
    const after = (await toolValue(host, "matter_provider_get")) as { pid: number; marker: string };
    expect(after.marker).toBe("replacement");
    expect(after.pid).not.toBe(before.pid);
    await expect(host.apply(next)).resolves.toBe(true);
    host.writeLog("provider", "info", "Flush through failed shutdown");
    await expect(host.dispose()).rejects.toThrow();
    expect(host.state.hostStatus).toBe("failed");
    expect(() => process.kill(after.pid, 0)).toThrow();
    // Its own group was verified gone, so its record went with it; its
    // installation stays held for what it ran.
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
    expect(await readFile(join(home, "logs", "provider.quark.log"), "utf8")).toContain(
      "Flush through failed shutdown",
    );
    expect(
      (await readFile(join(home, "logs", "consumer.log"), "utf8")).match(/failed:/g),
    ).toHaveLength(1);
  },
);

test("stopping cancels the interrupted call's confirmation before its process exits", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { permission: "act", cleanupHangs: true });
  const queue = confirmationQueue();
  const host = testHost(installed, home, {
    confirmations: (_, input, signal) =>
      queue.request(
        input,
        { id: "fixture", installation: installed[0]?.installation ?? "missing", title: "Fixture" },
        signal,
      ),
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const pending = callNow(
    host,
    "fixture",
    call("confirmThenAllowed", { title: "Act?", rows: [], confirmLabel: "Act" }),
  );
  const interrupted = expect(pending).rejects.toMatchObject({ code: "QUARK_NOT_RUNNING" });
  await expect.poll(() => queue.snapshot().length).toBe(1);
  const id = queue.snapshot()[0]?.id ?? "";
  const stopping = host.dispose();
  const failed = expect(stopping).rejects.toThrow();
  await interrupted;
  expect(host.state.hostStatus).toBe("stopping");
  expect(queue.snapshot()).toEqual([]);
  expect(queue.resolve({ id, decision: "confirmed" })).toBe(false);
  await expect(callNow(host, "fixture", call("getState"))).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Matter's quarks are stopping.",
    guidance: "Try again once they run.",
    agentGuidance: "Check matter_quarks before calling again.",
  });
  await failed;
});

test.each(["disable", "remove"])(
  "an agent is told a quark is being %s, without a restart retry",
  async (change) => {
    const folder = await root();
    const { home, installed } = await fixture(folder, { cleanupHangs: true });
    const host = testHost(installed, home);
    cleanups.push(() => host.dispose());
    await host.start();
    const applying = host.apply(
      change === "remove" ? [] : installed.map((quark) => ({ ...quark, enabled: false })),
    );
    await untilHost(host, (state) => state.quarks[0]?.status === "stopping");
    await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
      code: "QUARK_NOT_RUNNING",
      message: change === "remove" ? "Fixture is being removed." : "Fixture is being turned off.",
      agentGuidance: expect.stringContaining("Don't retry"),
    });
    await applying;
  },
);

test.each([
  {
    change: "restarted",
    act: (host: QuarkHost, installed: InstalledQuark[]) =>
      host.apply(installed.map((quark) => ({ ...quark, revision: `${quark.revision}-next` }))),
    reader: {
      message:
        "reader was restarting before answering. That tool only reads, so call it again once it is ready.",
      agentGuidance: expect.stringContaining("Make the same call again once it is ready."),
    },
  },
  {
    change: "removed",
    act: (host: QuarkHost) => host.apply([]),
    reader: {
      message: "reader was removed before answering, so there is nothing to call now.",
      agentGuidance: expect.stringContaining("Don't call it again"),
    },
  },
  {
    // Every quark at once, as Restart quarks does and runQuark's restart.
    change: "restarted with every other quark",
    act: (host: QuarkHost) => host.restart(),
    reader: {
      message:
        "reader was restarting before answering. That tool only reads, so call it again once it is ready.",
      agentGuidance: expect.stringContaining("Make the same call again once it is ready."),
    },
  },
])(
  "a read in flight as its quark is $change is told its tool only reads; a change, that it may have run",
  async ({ act, reader }) => {
    const folder = await root();
    const read = await fixture(folder, { id: "reader", operationMember: "wait" });
    const change = await fixture(folder, {
      id: "writer",
      operationMember: "wait",
      operationEffect: "write",
    });
    const installed = [...read.installed, ...change.installed];
    const host = testHost(installed, read.home);
    cleanups.push(() => host.dispose());
    await host.start();
    const waiting = (id: string) =>
      callNow(host, id, {
        service: `${id}.workspace`,
        member: "getState",
        input: {} as never,
      }).then((state) => (state as { waiting: number }).waiting);
    const reading = toolValue(host, "matter_reader_get");
    const changing = toolValue(host, "matter_writer_get");
    const told = Promise.allSettled([reading, changing]);
    await expect.poll(() => waiting("reader")).toBe(1);
    await expect.poll(() => waiting("writer")).toBe(1);
    await act(host, installed);
    const [readEnd, changeEnd] = await told;
    expect(readEnd.status === "rejected" && readEnd.reason).toMatchObject({
      code: "QUARK_NOT_RUNNING",
      ...reader,
      detail: { quark: "reader", mayHaveRun: false },
    });
    expect(changeEnd.status === "rejected" && changeEnd.reason).toMatchObject({
      code: "QUARK_NOT_RUNNING",
      message: "writer stopped before answering. Whether it took effect is unknown.",
      detail: { quark: "writer", mayHaveRun: true },
    });
  },
);

test("a read in flight as its quark is updated to a version that then fails to start isn't told it is back", async () => {
  const folder = await root();
  const read = await fixture(folder, { id: "reader", operationMember: "wait" });
  const failing = await fixture(await root(), {
    id: "reader",
    operationMember: "wait",
    activation: "throw",
  });
  const host = testHost(read.installed, read.home);
  cleanups.push(() => host.dispose());
  await host.start();
  const told = toolValue(host, "matter_reader_get").catch((error: unknown) => error);
  await expect
    .poll(() =>
      callNow(host, "reader", {
        service: "reader.workspace",
        member: "getState",
        input: {} as never,
      }).then((state) => (state as { waiting: number }).waiting),
    )
    .toBe(1);
  await host.apply(failing.installed);
  expect(await told).toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message:
      "reader was restarting before answering. That tool only reads, so call it again once it is ready.",
    detail: { mayHaveRun: false },
  });
  // Its replacement didn't start: the same call now says so, as it would have.
  expect(host.state.quarks[0]?.status).toBe("failed");
  await expect(toolValue(host, "matter_reader_get")).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    detail: { status: "failed" },
  });
});

test("an agent sees the first start as starting", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder, { activation: "delay" });
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  const starting = host.start();
  await expect(toolValue(host, "matter_fixture_get")).rejects.toMatchObject({
    code: "QUARKS_STARTING",
    message: "Fixture is starting.",
  });
  await mkdir(quarkDataDir(home, "fixture"), { recursive: true });
  await writeFile(join(quarkDataDir(home, "fixture"), "release"), "");
  await starting;
});

test("unreadable event-lane messages are dropped, null too, and the quark keeps answering", async () => {
  const folder = await root();
  const { home, installed } = await fixture(folder);
  const host = testHost(installed, home);
  cleanups.push(() => host.dispose());
  await host.start();
  for (const message of [null, 7, "reply", {}, { value: "no type" }, { type: "unknown" }]) {
    await callNow(host, "fixture", {
      service: "fixture.workspace",
      member: "sendRaw",
      input: { message: JSON.stringify(message) },
    });
    // Its answer follows the event on the same process channel.
    expect(host.state.quarks[0]?.status).toBe("ready");
  }
  expect(
    await callNow(host, "fixture", {
      service: "fixture.workspace",
      member: "increment",
      input: { amount: 1 },
    }),
  ).toBe(1);
});

test("a tool call that waited while its quark was removed and installed again never reaches the replacement", async () => {
  const folder = await root();
  const { home } = await fixture(folder);
  let allow: (access: "asks") => void = () => {};
  const access = new Promise<"asks">((resolve) => {
    allow = resolve;
  });
  const host = testHost(await loadInstalledQuarks(home), home, { agentAccess: () => access });
  cleanups.push(() => host.dispose());
  await host.start();
  const [chosen] = host.quarks;
  if (!chosen) throw new Error("Missing fixture");
  // The call names its quark, then waits on who called.
  const answer = host.runTool(
    "fixture",
    "matter_fixture_get",
    {},
    undefined,
    undefined,
    outsideCaller("session-a"),
  );
  const refused = expect(answer).rejects.toMatchObject({ code: "QUARK_CHANGED" });
  await removeQuark(home, identityOf(chosen));
  await fixture(folder);
  const next = await loadInstalledQuarks(home);
  expect(next[0]?.installation).not.toBe(chosen.installation);
  await expect(host.apply(next)).resolves.toBe(true);
  allow("asks");
  await refused;
});
