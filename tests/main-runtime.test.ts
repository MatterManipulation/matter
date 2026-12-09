import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, test } from "vitest";
import { shape } from "../src/contract/channels.ts";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { Permissions } from "../src/home/permissions.ts";
import { QuarkHost } from "../src/quark-host/quark-host.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { HOST_LIMITS } from "../src/sdk/limits.ts";
import { Agent } from "../src/server/agent.ts";
import { Kit } from "../src/server/kit.ts";
import { QuarkChanges } from "../src/server/quark-changes.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { fixture } from "./fixture.ts";
import { owners, written } from "./main-owners.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

test("as Matter quits, a change of the set in flight finishes before the home closes, nothing writes to it after, and no process is left", async () => {
  const home = await tempFolder("main-quit");
  const { layer, watched } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await runtime.context();
  // A change whose write waits until the quit has begun.
  let begun = (): void => {};
  const writing = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const go = Effect.runSync(Deferred.make<void>());
  const change = runtime.runFork(
    QuarkChanges.use((changes) =>
      changes.change(
        Effect.andThen(
          Effect.sync(begun),
          Effect.andThen(
            Deferred.await(go),
            Permissions.use((switches) => switches.setSeeWindows(false)),
          ),
        ).pipe(
          Effect.provide(Layer.succeedContext(runtime.runSync(Effect.context<Permissions>()))),
        ),
      ),
    ),
  );
  await writing;
  const quitting = runtime.dispose();
  Effect.runSync(Deferred.succeed(go, undefined));
  await quitting;
  // The change ran whole: its write is on disk, and nothing came after the home's end.
  expect(Exit.isExit(await Effect.runPromise(Fiber.await(change)))).toBe(true);
  expect(JSON.parse(await readFile(join(home, "permissions.json"), "utf8")).seeWindows).toBe(false);
  expect(watched.late).toEqual([]);
  // No file is nothing recorded: on Windows, which reads no login shell, nothing here starts one.
  const left = await readFile(join(home, "processes.json"), "utf8").catch((error) =>
    error.code === "ENOENT" ? "[]" : Promise.reject(error),
  );
  expect(JSON.parse(left)).toEqual([]);
});

test("a home a newer Matter wrote is refused, and none of its owners is built", async () => {
  const home = await tempFolder("main-newer");
  await writeFile(join(home, "home.json"), JSON.stringify({ format: 999 }));
  const { layer, watched } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await expect(runtime.context()).rejects.toMatchObject({ code: "HOME_FORMAT_MISMATCH" });
  expect(watched.built).toBe(false);
  await runtime.dispose();
});

test("a kit that fails to prepare fails nothing else: the window's owners and the host build, and a build fails KIT_UNAVAILABLE", async () => {
  const home = await tempFolder("main-kit");
  // Matter's own folder holds no kit at all.
  const { layer } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  const context = await runtime.context();
  expect(context.mapUnsafe.has(Connections.key)).toBe(true);
  expect(context.mapUnsafe.has(QuarkHost.key)).toBe(true);
  const failed = await runtime.runPromise(Effect.flip(Kit.use((kit) => kit.packages)));
  expect(failed).toMatchObject({ code: "KIT_UNAVAILABLE" });
  expect(await runtime.runPromise(Kit.use((kit) => SubscriptionRef.get(kit.state)))).toMatchObject({
    status: "failed",
  });
  await runtime.dispose();
});

test("every request of Matter's window has its handler, and its snapshot holds every read of the table", async () => {
  const home = await tempFolder("main-requests");
  const { server } = await owners(home);
  const runtime = ManagedRuntime.make(server);
  const { door } = await runtime.runPromise(WindowDoor);
  expect(door.unanswered()).toEqual([]);
  const connection = Effect.runSync(
    Connection.make("window", testSides().sides).pipe(Scope.provide(Effect.runSync(Scope.make()))),
  );
  const reads = await runtime.runPromise(door.snapshot(connection));
  expect(Object.keys(reads).sort()).toEqual(
    shape()
      .filter((entry) => entry.kind === "read")
      .map((entry) => [entry.global, ...entry.path].join("."))
      .sort(),
  );
  await runtime.dispose();
});

test("Matter's endpoint offers an outside agent Matter's own tools from the start", async () => {
  const home = await tempFolder("main-endpoint");
  const { layer } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await runtime.context();
  const config = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(await outsideSession(config.url, token)),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const { result } = await response.json();
  expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(
    expect.arrayContaining(["matter_quark_install", "matter_quark_install_folder"]),
  );
  await runtime.dispose();
});

test("as Matter quits, every quark is asked to stop and cleans up, a consumer before its provider", async () => {
  const root = await tempFolder("main-quarks");
  const journal = join(root, "journal.txt");
  await fixture(root, {
    id: "consumer",
    marker: "consumer",
    journal: true,
    journalAt: journal,
    thisRuntime: true,
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, {
    id: "provider",
    marker: "provider",
    journal: true,
    journalAt: journal,
    thisRuntime: true,
  });
  const { layer } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await runtime.context();
  // Both run before Matter quits.
  const ready = await runtime.runPromise(
    QuarkStates.use((states) =>
      SubscriptionRef.changes(states.state).pipe(
        Stream.filter((state) => state.quarks.every((quark) => quark.status === "ready")),
        Stream.runHead,
      ),
    ),
  );
  expect(Option.isSome(ready)).toBe(true);
  await runtime.dispose();
  const lines = (await readFile(journal, "utf8")).trim().split("\n");
  expect(lines.filter((line) => line.startsWith("stop"))).toEqual([
    "stop consumer",
    "stop provider",
  ]);
  expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
});

test("as Matter quits while a quark starts, the quark is asked to stop at once, and nothing of it is left", async () => {
  const root = await tempFolder("main-starting");
  const journal = join(root, "journal.txt");
  const { home } = await fixture(root, {
    id: "slow",
    marker: "slow",
    journal: true,
    journalAt: journal,
    thisRuntime: true,
    activation: "hang",
  });
  const { layer, watched } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await runtime.context();
  // Its code runs, and never says it has started.
  await written(journal, "start slow");
  await runtime.dispose();
  // Asked to stop as quitting began: one left to its start's deadline fails
  // there first, which its log keeps ("Its start didn't finish within 10 s").
  expect((await readFile(journal, "utf8")).trim().split("\n")).toContain("stop slow");
  const log = (await readFile(join(home, "logs", "slow.log"), "utf8")).trim().split("\n");
  expect(log.filter((line) => line.includes("QUARK_START_FAILED"))).toEqual([]);
  expect(log.at(-1)).toMatch(/ stopped$/);
  expect(watched.late).toEqual([]);
  // No file is nothing recorded: on Windows, which reads no login shell, nothing here starts one.
  const left = await readFile(join(home, "processes.json"), "utf8").catch((error) =>
    error.code === "ENOENT" ? "[]" : Promise.reject(error),
  );
  expect(JSON.parse(left)).toEqual([]);
});

test("as Matter quits, a quark whose cleanup hangs is ended at the stop's grace, and nothing of it is left", async () => {
  const root = await tempFolder("main-hangs");
  const journal = join(root, "journal.txt");
  const { home } = await fixture(root, {
    id: "stuck",
    marker: "stuck",
    journal: true,
    journalAt: journal,
    thisRuntime: true,
    cleanupHangs: true,
  });
  const { layer } = await owners(home);
  const runtime = ManagedRuntime.make(layer);
  await runtime.context();
  await written(journal, "start stuck");
  const quitting = Date.now();
  await runtime.dispose();
  // Asked to stop, its cleanup began and never ended: ended at the grace, not
  // before. The grace is a minimum, so only the lower bound is asserted.
  expect((await readFile(journal, "utf8")).trim().split("\n")).toContain("stop stuck");
  expect(Date.now() - quitting).toBeGreaterThanOrEqual(HOST_LIMITS.shutdownMs);
  expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  // The stop's real grace, 5 s on main's live clock, which a test clock
  // can't stand in for, is this test's one wait.
});

test("as Matter quits, a quark's agents are closed as cut off by the quit, before Matter's agent quits", async () => {
  const root = await tempFolder("main-quit-agents");
  const sent = join(root, "agent.jsonl");
  process.env.FAKE_AGENT_LOG = sent;
  try {
    const { home, installed } = await fixture(root, {
      id: "keeps",
      marker: "keeps",
      thisRuntime: true,
    });
    const { layer } = await owners(home, { agent: resolve("tests/fixtures/fake-agent.mjs") });
    const runtime = ManagedRuntime.make(layer);
    await runtime.context();
    await runtime.runPromise(
      QuarkStates.use((states) =>
        SubscriptionRef.changes(states.state).pipe(
          Stream.filter((state) => state.quarks.every((quark) => quark.status === "ready")),
          Stream.runHead,
        ),
      ),
    );
    // Matter's agent runs, as it does once the window opens.
    await runtime.runPromise(Agent.use((agent) => agent.request({ type: "open" })));
    await runtime.dispose();
    const told = (await readFile(sent, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            type: string;
            installation?: string;
            cutOff?: string;
            stopReason?: string;
          },
      );
    const closes = told.filter((message) => message.type === "quark-agents-close");
    expect(closes).toEqual([
      expect.objectContaining({
        installation: installed[0]?.installation,
        cutOff: "clean",
        stopReason: "quit",
      }),
    ]);
    expect(told.indexOf(closes[0] as never)).toBeLessThan(
      told.findIndex((message) => message.type === "quit"),
    );
  } finally {
    delete process.env.FAKE_AGENT_LOG;
  }
});

test("a second Matter on a home is refused before any store opens, and gets the home once the first ends", async () => {
  const home = await tempFolder("main-twice");
  const first = ManagedRuntime.make((await owners(home)).layer);
  await first.context();
  const { layer, watched } = await owners(home);
  const second = ManagedRuntime.make(layer);
  await expect(second.context()).rejects.toMatchObject({
    code: "HOME_IN_USE",
    message: "Matter already runs on this home.",
  });
  expect(watched.built).toBe(false);
  await second.dispose();
  await first.dispose();
  const third = ManagedRuntime.make((await owners(home)).layer);
  await third.context();
  await third.dispose();
});
