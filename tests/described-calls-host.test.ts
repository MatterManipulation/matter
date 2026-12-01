import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { afterAll, beforeAll, expect, test } from "vitest";
import { makeCallDescriptions } from "../src/agent/described-calls.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import type { FromAgent } from "../src/agent/protocol.ts";
import { Home } from "../src/home/home.ts";
import { startHome } from "../src/home/home-format.ts";
import { listeners } from "../src/listeners.ts";
import { HOST_VIEWER } from "../src/quark-host/callers.ts";
import { describeFromSession } from "../src/quark-host/described-calls.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { OwnAgents } from "../src/quark-host/ports.ts";
import { listedTools, readTools } from "../src/quark-host/quark-tools.ts";
import type { Permissions } from "../src/sdk/contracts.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { type DescribeAsked, type HeardPort, makeHeard } from "../src/server/agent/heard.ts";
import type { AgentProcess } from "../src/server/agent/process.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { askedWhat } from "../src/ui/conversation/asked-what.ts";
import { stepOf } from "../src/ui/conversation/tool-steps.ts";
import BoardDefinition from "./fixtures/call-lines/src/index.ts";
import { Board } from "./fixtures/call-lines/src/service.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { KIT_COMMAND, testHost } from "./host-fixture.ts";
import { gatedRecording } from "./pi-gate.ts";
import { recordedPi, recording } from "./recorded-pi.ts";
import { sessionHarness } from "./session-harness.ts";

const run = promisify(execFile);
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "matter-call-lines-"));
  await run(process.execPath, [
    KIT_COMMAND,
    "build",
    "tests/fixtures/call-lines",
    "--out",
    join(root, "package"),
  ]);
});

test.each([
  { who: "own", title: "an own agent's approval carries its key to the describer" },
  { who: "matter", title: "Matter's agent gives the describer ownAgent undefined" },
  { who: "outside", title: "an outside agent gives the describer ownAgent undefined" },
  { who: "other", title: "another installation's agent gives the describer ownAgent undefined" },
  { who: "forged", title: "an input's claimed ownAgent cannot replace the session's key" },
  { who: "forged-outside", title: "an outside agent's input cannot claim an own-agent key" },
  { who: "helper", title: "a helper's approval carries the same own-agent key as its calls" },
])("$title", async ({ who }) => {
  const home = join(root, who);
  await startHome(home);
  await installQuark(home, join(root, "package"), {
    source: { kind: "folder", path: "tests/fixtures/call-lines" },
  });
  const installed = await loadInstalledQuarks(home);
  const installation = installed[0]?.installation ?? "";
  const host = testHost(installed, home, {
    agentAccess: async () => "asks",
    describeAgent: async ({ installation, key }) => ({
      record: `${installation}/${key}/life`,
      quark: { id: "call-lines", title: "Board" },
      name: "Builder",
    }),
  });
  try {
    await host.start();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            EndpointAccess.layer.pipe(Layer.provide(Layer.succeed(Home, { path: home }))),
          );
          const access = Context.get(context, EndpointAccess);
          const address = yield* access.address;
          const token =
            who === "matter"
              ? address.agentToken
              : who === "outside" || who === "forged-outside"
                ? address.token
                : who === "helper"
                  ? // A helper of the own agent calls with a token of its own.
                    yield* access.issueHelper({
                      kind: "helper",
                      parent: {
                        kind: "quark",
                        installation,
                        key: "c2",
                        // The life it was started in, as its parent's address names it.
                        record: (yield* Context.get(host.ports, OwnAgents).describe({
                          installation,
                          key: "c2",
                        })).record,
                      },
                      helper: "b".repeat(32),
                    })
                  : yield* access.issue({
                      installation: who === "other" ? "another-installation" : installation,
                      key: "c2",
                    });
          const describe = describeFromSession(
            (tool, input, caller) => Effect.promise(() => host.describeCall(tool, input, caller)),
            access,
            Context.get(host.ports, OwnAgents),
          );
          const descriptions = yield* makeCallDescriptions;
          const sent = yield* Effect.acquireRelease(Queue.unbounded<FromAgent>(), Queue.shutdown);
          const asked = yield* Effect.acquireRelease(
            Queue.unbounded<DescribeAsked>(),
            Queue.shutdown,
          );
          const describes = listeners<DescribeAsked>();
          yield* describes.heard((request) => {
            Queue.offerUnsafe(asked, request);
          });
          // Only describe-call is delivered: these are the real message producer,
          // main's receiver and reply, with the ordered IPC channel in memory.
          const heard = makeHeard({ describes } as HeardPort);
          const from = {
            send: (message) =>
              message.type === "describe-call"
                ? descriptions.answered(message)
                : Effect.die("Unexpected reply"),
          } as AgentProcess;
          const h = yield* sessionHarness(
            {},
            {
              access: "asks",
              deps: {
                endpoint: { url: address.url, token },
                describe: descriptions.forSession(token, (message) => {
                  Queue.offerUnsafe(sent, message);
                }),
              },
            },
          );
          yield* h.session.send({ text: "Rename the card" });
          const parent = yield* h.opened;
          const prompt = yield* Queue.take(parent.prompts);
          const input = JSON.stringify({
            title: "Ship it",
            ...(who === "forged" || who === "forged-outside" ? { ownAgent: "c1" } : {}),
          });
          const approving = yield* Effect.forkScoped(
            parent.host.approve({
              id: "approval",
              call: "rename",
              title: "Rename a card",
              server: MATTER_SERVER,
              mcp: { server: MATTER_SERVER, tool: "matter_call-lines_rename" },
              input,
              options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
            }),
          );
          yield* heard(yield* Queue.take(sent), from);
          const request = yield* Queue.take(asked);
          const line = yield* describe(request.token, request.tool, request.input);
          expect(line).toBe(
            who === "own" || who === "forged" || who === "helper"
              ? "Rename Matter test to “Ship it”"
              : "Rename a card to “Ship it”",
          );
          yield* request.answer(line);
          const view = yield* h.whenView((v) => v.approvals[0]?.described === line);
          yield* h.session.answer(view.approvals[0]?.id ?? "", "yes");
          yield* Fiber.join(approving);
          yield* h.finish(parent, prompt.turn);
        }),
      ),
    );
    // Describing it has not renamed anything.
    expect(await host.call("call-lines", { service: "call-lines.board", member: "read" })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "c2", title: "Matter test" })]),
    );
  } finally {
    await host.dispose();
  }
});

test.each(["definition", "hosted"] as const)(
  "%s tests can ask for an own agent's line without running its call",
  async (runner) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const quark =
            runner === "definition"
              ? yield* startQuark(BoardDefinition)
              : yield* runQuark({ folder: join(root, "package") });
          yield* quark.call(Board.openAgent, { card: "c2" });
          expect(yield* quark.ownAgent("c2").describe(Board.rename, { title: "Ship it" })).toBe(
            "Rename Matter test to “Ship it”",
          );
          expect(yield* quark.agent.describe(Board.rename, { card: "c1", title: "Launch" })).toBe(
            "Rename Launch plan to “Launch”",
          );
          // Its allowed action off, no line: its describer isn't asked.
          expect(
            yield* quark.agent.describe(Board.move, { card: "c2", to: "Testing" }),
          ).toBeUndefined();
          expect((yield* quark.read(Board.state)).cards.find((c) => c.id === "c2")?.title).toBe(
            "Matter test",
          );
        }),
      ),
    );
  },
);
afterAll(async () => {
  if (root)
    await Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
});

const MOVE = "matter_call-lines_move";

test("a quark's process says its tool's call in one line, from what it holds, and stopped says nothing", async () => {
  const home = join(root, "home");
  await startHome(home);
  await installQuark(home, join(root, "package"), {
    source: { kind: "folder", path: "tests/fixtures/call-lines" },
  });
  const installed = await loadInstalledQuarks(home);
  const arrange = (on: boolean): Permissions => ({
    installations: Object.fromEntries(
      installed.map(({ installation }): [string, { arrange?: true }] => [
        installation,
        on ? { arrange: true } : {},
      ]),
    ),
    seeWindows: true,
  });
  const host = testHost(installed, home, { permissions: arrange(false) });
  try {
    await host.start();
    // Its allowed action off, no line: no code of the quark's runs for a call
    // before the person allowed its action.
    expect(await host.describeCall(MOVE, '{"card":"c2","to":"Testing"}')).toBeUndefined();
    host.setPermissions(arrange(true));
    expect(await host.describeCall(MOVE, '{"card":"c2","to":"Testing"}')).toBe(
      "Move Matter test from Backlog to Testing",
    );
    const long = await host.describeCall(MOVE, '{"card":"long","to":"Testing"}');
    expect(long).toMatch(/^Move x+… from Backlog to Testing$/);
    expect(Array.from(long ?? "")).toHaveLength(QUARK_LIMITS.describedMax);
    expect(await host.describeCall(MOVE, '{"card":"multiline","to":"Testing"}')).toBe(
      "Move Draft copy new from Backlog to Testing",
    );
    expect(
      await host.describeCall(
        MATTER_TOOLS.quarkCall,
        JSON.stringify({
          quark: "call-lines",
          operation: "rename",
          input: { card: "c1", title: "Ship it" },
        }),
      ),
    ).toBe("Rename Launch plan to “Ship it”");
    // Nothing better than its title, its own failure, input it refuses.
    expect(await host.describeCall(MOVE, '{"card":"c1","to":"Doing"}')).toBeUndefined();
    expect(await host.describeCall(MOVE, '{"card":"c9","to":"Done"}')).toBeUndefined();
    expect(await host.describeCall(MOVE, '{"card":"c1"}')).toBeUndefined();
    const defect = Promise.withResolvers<string>();
    const stop = host.subscribeLogs((_quark, line) => {
      if (line.includes("callLine interpolation 1")) defect.resolve(line);
    });
    expect(await host.describeCall(MOVE, '{"card":"invalid","to":"Done"}')).toBeUndefined();
    expect(await defect.promise).toContain("TypeError");
    stop();
    // Several lines, a tab and more than the bound: its first line, cut.
    const spread = Array.from(
      (await host.describeCall(MOVE, '{"card":"spread","to":"Done"}')) ?? "",
    );
    expect(spread).toHaveLength(120);
    expect(spread.join("")).toMatch(/^Move far far .*…$/);
    await host.stop();
    expect(await host.describeCall(MOVE, '{"card":"c2","to":"Testing"}')).toBeUndefined();
  } finally {
    await host.dispose();
  }
});

test("Pi's long-named write asks with Board's title and line; its read asks nothing and both steps keep their tools", async () => {
  const home = join(root, "pi-home");
  await startHome(home);
  await installQuark(home, join(root, "package"), {
    source: { kind: "folder", path: "tests/fixtures/call-lines" },
  });
  const installed = await loadInstalledQuarks(home);
  const permissions: Permissions = {
    installations: Object.fromEntries(
      installed.map(({ installation }) => [installation, { arrange: true }]),
    ),
    seeWindows: true,
  };
  const host = testHost(installed, home, { permissions });
  try {
    await host.start();
    const definitions = listedTools(host.state.quarks, true, true, HOST_VIEWER);
    const items = await gatedRecording(recording("quark-tools"), definitions);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* piDriver({
            binary: "/pi",
            version: "1.5.0",
            env: {},
            sessions: "/sessions",
          }).pipe(Effect.provideService(EngineLauncher, recordedPi([items], { root })));
          const h = yield* sessionHarness(
            {},
            {
              access: "asks",
              deps: {
                engine: "pi",
                driver,
                cwd: join(root, "work"),
                describe: (tool, input) => Effect.promise(() => host.describeCall(tool, input)),
                reads: () =>
                  Effect.succeed({
                    read: new Set(readTools(host.state.quarks)),
                    asking: new Set<string>(),
                  }),
              },
            },
          );
          const lookup = (name: string) => {
            const operation = host.state.quarks
              .flatMap(({ manifest }) => manifest.operations)
              .find((operation) => operation.name === name);
            return operation && { title: operation.title, quark: "Board", icon: undefined };
          };
          yield* h.session.send({ text: "Board move" });
          const first = yield* h.whenView((view) => view.approvals.length > 0);
          expect(first.approvals[0]?.mcp).toEqual({ server: "matter", tool: MOVE });
          const view = yield* h.whenView((view) => !!view.approvals[0]?.described);
          const approval = view.approvals[0];
          if (!approval) throw new Error("No approval");
          expect(askedWhat(approval, h.of("tool")[0], lookup)).toEqual({
            title: "Move Matter test from Backlog to Testing",
            aside: "Board · Move a card",
            tool: MOVE,
          });
          yield* h.session.answer(approval.id, "allow");
          yield* h.whenEntry((entry) => entry.kind === "turn");
          yield* h.session.send({ text: "Board read" });
          const done = yield* h.whenView(
            (view) => h.of("turn").length === 2 || view.approvals.length > 0,
          );
          expect(done.approvals).toEqual([]);
          const calls = h.of("tool");
          expect(calls.map((call) => call.mcp?.tool)).toEqual([MOVE, "matter_call-lines_read"]);
          expect(calls.map((call) => stepOf(call, lookup).label)).toEqual([
            "Move a card",
            "Read the board",
          ]);
          expect(h.of("answer")).toHaveLength(1);
          expect(calls.every((call) => call.status === "completed")).toBe(true);
        }),
      ),
    );
    // The real dispatcher still enforces the tool's allowed action.
    host.setPermissions({ ...permissions, installations: {} });
    await expect(host.query(MOVE, { card: "c2", to: "Done" })).rejects.toMatchObject({
      code: "PERMISSION_OFF",
    });
    expect(await host.describeCall(MOVE, '{"card":"c2","to":"Done"}')).toBeUndefined();
  } finally {
    await host.dispose();
  }
});
