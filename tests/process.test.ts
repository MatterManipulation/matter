import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { createConnection } from "node:net";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { testEndpoint } from "./endpoint-on.ts";
import { bridgeForSupervisor, fixture } from "./fixture.ts";
import { bindFixture } from "./fixture-client.ts";
import { runOnHome } from "./home.ts";
import { launch, testHost, testSupervisor } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
});
async function makeFixture(options?: Parameters<typeof fixture>[1]) {
  const root = await tempFolder("process");
  return fixture(root, options);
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

test("a quark's own process: typed replication, cancellation, its loss with its children, and a fresh start", async () => {
  const { home, installed } = await makeFixture();
  const supervisor = testSupervisor(installed, { launch, home, processes: processRecords(home) });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  const binding = bindFixture("fixture", bridgeForSupervisor(supervisor));
  // The window unbinds a quark that isn't ready, as Matter's shell does.
  const unsubscribe = supervisor.subscribe((state) => {
    if (state.quarks[0]?.status !== "ready") void binding.rebind(false);
  });
  cleanups.push(async () => {
    unsubscribe();
    await binding.dispose();
  });
  const service = binding.service;
  await binding.ready();
  expect(await service.increment({ amount: 4 })).toBe(4);
  await expect.poll(() => service.status.value?.value).toBe(4);
  const cancel = new AbortController();
  const waiting = service.wait({}, cancel.signal);
  const cancellation = expect(waiting).rejects.toThrow();
  cancel.abort();
  await cancellation;
  const { port, pid } = await service.startChild({});
  expect(pid).not.toBe(process.pid);
  expect(await listening(port)).toBe(true);
  process.kill(pidOf({ pid }), "SIGKILL");
  // Only this quark failed; the host and Matter keep running.
  await expect.poll(() => supervisor.state.quarks[0]?.status).toBe("failed");
  expect(supervisor.state.quarks[0]?.error).toEqual(expect.any(String));
  expect(supervisor.state.hostStatus).toBe("ready");
  await expect.poll(() => service.status.value).toBeUndefined();
  expect(supervisor.state.quarks[0]?.manifest.description).toBe("Fixture documentation");
  // Its process group went with it: the child it started is gone too.
  await expect.poll(() => listening(port)).toBe(false);
  await expect(service.getState({})).rejects.toThrow();
  // The same package again starts a failed quark afresh.
  expect(await supervisor.apply(installed)).toBe(true);
  await expect.poll(() => supervisor.state.quarks[0]?.status).toBe("ready");
  await binding.rebind(true);
  await binding.ready();
  expect((await service.getState({})).pid).not.toBe(pid);
});

test("MCP authentication, origin and host validation, input schemas, and read-only operation allowlist", async () => {
  const { home, installed } = await makeFixture();
  const host = testHost(installed, home);
  await host.start();
  cleanups.push(() => host.dispose());
  const mcp = await testEndpoint(host, home);
  cleanups.push(() => mcp.close());
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(await outsideSession(mcp.url, token)),
  };
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  expect((await fetch(mcp.url, { method: "POST", body })).status).toBe(403);
  expect(
    (
      await fetch(mcp.url, {
        method: "POST",
        headers: { ...headers, origin: "https://example.com" },
        body,
      })
    ).status,
  ).toBe(403);
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
    const call = request(
      mcp.url,
      { method: "POST", headers: { ...headers, host: "example.com" } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    call.on("error", reject);
    call.end(body);
  });
  expect(foreignHost).toBe(403);
  const result = await (await fetch(mcp.url, { method: "POST", headers, body })).json();
  expect(result.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    "matter_fixture_get",
  ]);
  const call = async (params: object) =>
    (
      await (
        await fetch(mcp.url, {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params }),
        })
      ).json()
    ).result;
  // A member the quark doesn't list as a tool isn't one: refused as unknown, with where to look.
  const unlisted = await call({ name: "matter_fixture_increment", arguments: {} });
  expect(JSON.parse(unlisted.content[0].text)).toMatchObject({
    ok: false,
    code: "UNKNOWN_OPERATION",
  });
  const invalid = await call({ name: "matter_fixture_get", arguments: { unexpected: true } });
  expect(JSON.parse(invalid.content[0].text)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
});

test("fresh empty home starts without quarks", async () => {
  const root = await tempFolder("empty");
  const home = join(root, "absent", "home");
  const host = testHost([], home);
  await host.start();
  cleanups.push(() => host.dispose());
  expect(host.state).toEqual({
    quarks: [],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  });
  const mcp = await testEndpoint(host, home);
  cleanups.push(() => mcp.close());
  const config = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
  expect(config.url).toBe(mcp.url);
});

test("a quark's native secret actions roundtrip through the scoped store, and it can't ask as another quark", async () => {
  const { home, installed } = await makeFixture();
  const run = Effect.runPromiseWith(
    await runOnHome(home, QuarkSecrets.layer)(Effect.context<QuarkSecrets>()),
  );
  const store = await run(QuarkSecrets);
  let nativeCalls = 0;
  const supervisor = testSupervisor(installed, {
    launch,
    home,
    processes: processRecords(home),
    secrets: async (quarkId, request, signal) => {
      nativeCalls++;
      if (request.action === "get")
        return run(store.get(quarkId.installation, request.key), { signal });
      if (request.action === "set")
        await run(store.set(quarkId.installation, request.key, request.value), { signal });
      else await run(store.delete(quarkId.installation, request.key), { signal });
      return undefined;
    },
  });
  cleanups.push(() => supervisor.close());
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
  const binding = bindFixture("fixture", bridgeForSupervisor(supervisor));
  cleanups.push(() => binding.dispose());
  const service = binding.service;
  await binding.ready();

  await service.setSecret({ key: "postgres:main", value: "hunter2" });
  await expect(service.getSecret({ key: "postgres:main" })).resolves.toBe("hunter2");
  await service.deleteSecret({ key: "postgres:main" });
  await expect(service.getSecret({ key: "postgres:main" })).resolves.toBeNull();
  expect(nativeCalls).toBe(4);
  await expect(service.spoofSecretScope({})).resolves.toEqual({
    ok: false,
    code: "SECRET_INVALID_REQUEST",
  });
  expect(nativeCalls).toBe(4);
});

test("losing a quark's process aborts its pending native secret request and ignores its late result", async () => {
  const { home, installed } = await makeFixture();
  let started = false;
  let aborted = false;
  let release: (() => void) | undefined;
  const supervisor = testSupervisor(installed, {
    launch,
    home,
    processes: processRecords(home),
    secrets: async (_quarkId, _request, signal) => {
      started = true;
      await new Promise<void>((resolvePromise) => {
        release = resolvePromise;
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolvePromise();
          },
          { once: true },
        );
      });
      return "late-secret";
    },
  });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  const binding = bindFixture("fixture", bridgeForSupervisor(supervisor));
  cleanups.push(() => binding.dispose());
  const service = binding.service;
  await binding.ready();
  const pid = (await service.getState({})).pid;

  const pending = service.getSecret({ key: "database" });
  const rejected = expect(pending).rejects.toThrow();
  await expect.poll(() => started).toBe(true);
  process.kill(pidOf({ pid }), "SIGKILL");
  await expect.poll(() => supervisor.state.quarks[0]?.status).toBe("failed");
  await expect.poll(() => aborted).toBe(true);
  release?.();

  await rejected;
  expect(supervisor.state.quarks[0]?.status).toBe("failed");
});
