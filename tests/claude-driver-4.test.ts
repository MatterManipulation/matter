import { randomUUID } from "node:crypto";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, expect, test, vi } from "vitest";
import { claudeDriver } from "../src/agent/drivers/claude.ts";
import { claudeServerIdentity } from "../src/agent/drivers/claude-tools.ts";
import type { ClaudeEntry } from "../src/agent/drivers/connector-catalog.ts";
import {
  type ApprovalAnswer,
  type AppTool,
  type EngineDriver,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
} from "../src/agent/drivers/engine.ts";
import type { ConnectorList } from "../src/contract/integrations.ts";
import { effectTest, run } from "./claude-effect.ts";
import {
  asked,
  driverWith,
  fakeEngine,
  flushSdk,
  frame,
  go,
  hostFor,
  opened,
  START,
} from "./claude-harness.ts";

const MIRO = {
  id: "0d7cbd5c-6a1d-4d2d-9c62-1f6a0c9f3a11",
  name: "Miro",
  description: "Find boards and add content to them.",
  icon: "https://assets.claude.com/miro.svg",
  url: "https://claude.ai/directory/0d7cbd5c-6a1d-4d2d-9c62-1f6a0c9f3a11",
};
const GMAIL = {
  id: "2701e52f-b826-4aaf-8b25-11f2a97c98b0",
  name: "Gmail",
  url: "https://claude.ai/directory/2701e52f-b826-4aaf-8b25-11f2a97c98b0",
};
const LISTED = [
  { ...MIRO, address: "https://mcp.miro.com/" },
  { ...GMAIL, address: "https://gmailmcp.googleapis.com/mcp/v1" },
];
const catalog = vi.hoisted(() => ({ read: undefined as unknown }));
vi.mock("../src/agent/drivers/connector-catalog.ts", async () => {
  const { suspend } = await import("effect/Effect");
  return { claudeCatalog: suspend(() => catalog.read as Effect.Effect<readonly ClaudeEntry[]>) };
});
beforeEach(() => {
  catalog.read = Effect.succeed(LISTED);
});

const connectorsOf = (driver: EngineDriver) => {
  if (!driver.integrations) throw new Error("Claude driver didn't provide connector discovery");
  return run(Effect.scoped(driver.integrations("/settings")));
};

/** A signed-in Claude Code on a computer with no SDK yet, saying `output` to
 * `claude mcp list --json`. */
function withoutSdk(output: string, { loggedIn = true, code = 0 } = {}) {
  const launched: { args: readonly string[]; cwd: string }[] = [];
  const driver = Effect.runSync(
    claudeDriver({
      executable: "/claude",
      version: "2.1.353",
      env: {},
      identifying: Semaphore.makeUnsafe(1),
      sdk: { here: Effect.succeed(Option.none()), download: () => Effect.die("not this read's") },
      linkSkills: Effect.void,
    }).pipe(
      Effect.provideService(EngineLauncher, {
        launch: ({ args, cwd }) =>
          Effect.sync(() => {
            launched.push({ args, cwd });
            const auth = args[0] === "auth";
            const said = auth ? JSON.stringify({ loggedIn, email: "person@example.com" }) : output;
            return {
              output: Stream.make(Buffer.from(said)),
              write: () => Effect.void,
              exited: Effect.succeed({ code: auth ? 0 : code, signal: null }),
              track: Effect.void,
            };
          }),
      }),
    ),
  );
  return { driver, launched };
}

effectTest(
  "connectors are Claude's own servers alone, with no headers, addresses, settings or tool data",
  async () => {
    const engine = fakeEngine({
      servers: [
        { name: "claude.ai Local", source: "user", scope: "claudeai", status: "connected" },
        {
          name: "claude.ai Issues",
          source: "claudeai",
          status: "connected",
          config: {
            type: "http",
            url: "https://issues.example",
            headers: { Authorization: "private" },
          },
        },
        { name: "claude.ai Events", scope: "claudeai", status: "needs-auth", error: "private" },
        {
          name: "claude.ai Boards",
          source: "claudeai",
          status: "connected",
          config: { type: "claudeai-proxy", id: "personal", url: "https://mcp.miro.com" },
        },
        {
          name: "claude.ai Gmail",
          source: "claudeai",
          status: "connected",
          config: { type: "claudeai-proxy", id: "other", url: "https://mcp.miro.com/another" },
        },
      ],
    });
    const { engineDriver } = driverWith(engine);
    const installed = [
      { id: "claude.ai Issues", name: "Issues", state: "ready" },
      { id: "claude.ai Events", name: "Events", state: "needs-auth" },
      { ...MIRO, state: "ready" },
      // Another service's name is no match for its directory entry.
      { id: "claude.ai Gmail", name: "Gmail", state: "ready" },
    ];
    expect(await connectorsOf(engineDriver)).toEqual({
      accountEmail: "session@example.com",
      items: [...installed, { ...GMAIL, state: "available" }],
    });
    expect(engine.options).toMatchObject({
      settingSources: ["user"],
      persistSession: false,
      settings: { disableAllHooks: true },
    });
    expect(engine.written).toEqual([]);
  },
);

effectTest(
  "a script reaches only the account's connectors, read-only, and none a local server could pose as",
  async () => {
    const reads = { readOnly: true };
    const engine = fakeEngine({
      servers: [
        {
          name: "claude.ai Miro",
          source: "claudeai",
          status: "connected",
          tools: [{ name: "board_list", annotations: reads }, { name: "board_create" }],
        },
        {
          name: "claude.ai Gmail",
          source: "claudeai",
          status: "connected",
          tools: [{ name: "search", annotations: reads }],
        },
        // Claude Code calls its tools by the name it calls Gmail's by.
        { name: "claude_ai_Gmail", source: "user", status: "connected" },
        {
          name: "local",
          source: "user",
          status: "connected",
          tools: [{ name: "run", annotations: reads }],
        },
      ],
      mcpCall: () => ({ content: [], structuredContent: { boards: ["a"] } }),
    });
    const { engineDriver } = driverWith(engine);
    const open = engineDriver.connectors;
    if (!open) throw new Error("Claude's driver calls no connectors");
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const calls = yield* open("/settings");
          expect(yield* calls.list).toEqual([{ connector: "Miro", name: "board_list" }]);
          expect(yield* calls.call("Miro", "board_list", {})).toEqual({ boards: ["a"] });
          for (const [connector, tool] of [
            ["Miro", "board_create"],
            ["Gmail", "search"],
            ["local", "run"],
          ] as const)
            expect(yield* Effect.flip(calls.call(connector, tool, {}))).toMatchObject({
              _tag: "ENGINE_REFUSED",
            });
        }),
      ),
    );
    expect(engine.calls.filter(([name]) => name === "mcp_call")).toEqual([
      ["mcp_call", "mcp__claude_ai_Miro__board_list", {}],
    ]);
  },
);

// Rows as Claude Code 2.1.353 prints them.
const ROWS = [
  '{"name":"claude.ai Local","type":"http","displayUrl":"https://mcp.miro.com/?key=private","state":"failed"}',
  '{"name":"loc","type":"stdio","state":"not-checked"}',
  '{"name":"claude.ai Miro","type":"claudeai-proxy","displayUrl":"https://mcp.miro.com","state":"connected"}',
  '{"name":"claude.ai Work","type":"claudeai-proxy","displayUrl":"https://work.example/private","state":"needs-auth"}',
  '{"name":"claude.ai Plain","type":"claudeai-proxy","state":"not-checked"}',
  "",
].join("\n");

effectTest("connectors show before the first chat, from Claude Code's own list", async () => {
  const { driver, launched } = withoutSdk(ROWS);
  const installed = [
    { ...MIRO, state: "ready" },
    { id: "claude.ai Work", name: "Work", state: "needs-auth" },
    { id: "claude.ai Plain", name: "Plain", state: "enabled" },
  ];
  expect(await connectorsOf(driver)).toEqual({
    accountEmail: "person@example.com",
    items: [...installed, { ...GMAIL, state: "available" }],
  });

  expect(launched.filter(({ args }) => args[0] === "mcp")).toEqual([
    { args: ["mcp", "list", "--json"], cwd: "/settings" },
  ]);
  const signedOut = withoutSdk(ROWS, { loggedIn: false });
  expect(await connectorsOf(signedOut.driver)).toEqual({ items: [], signedOut: true });
  expect(signedOut.launched).toHaveLength(1);
});

effectTest("a list Claude Code can't give is a failure, never no connectors", async () => {
  for (const { driver } of [
    withoutSdk("", { code: 1 }),
    withoutSdk("No MCP servers configured: private"),
  ])
    await expect(connectorsOf(driver)).rejects.toMatchObject({
      _tag: "ENGINE_UNREADABLE",
      message: expect.not.stringContaining("private"),
    });
});

effectTest("a directory that is slow or down leaves installed connectors visible", async () => {
  const { driver } = withoutSdk(ROWS);
  const own = ["Miro", "Work", "Plain"];
  const names = ({ items }: ConnectorList) => items.map(({ name }) => name);
  catalog.read = Effect.never;
  const slow = connectorsOf(driver);
  await run(TestClock.adjust("3 seconds"));
  expect(names(await slow)).toEqual(own);

  catalog.read = Effect.fail(new EngineRefused({ message: "The directory is away." }));
  const offline = await connectorsOf(driver);
  expect(names(offline)).toEqual(own);
  expect(offline.directoryUnavailable).toBe(true);
});

effectTest(
  "a tool's permission names the MCP server whose tool it is, and Matter's no from the mode isn't the person's",
  async () => {
    const { engine, approvals, events } = await opened("plan", () => ({
      option: "deny",
      unasked: true,
    }));
    expect(
      await engine.canUseTool("mcp__github__create_issue", { title: "x" }, asked("toolu_g1")),
    ).toMatchObject({ behavior: "deny", message: "This agent's mode doesn't allow it." });
    expect(approvals.map((approval) => approval.server)).toEqual(["github"]);
    await engine.say({
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_g1", content: "No.", is_error: true }],
      },
    });
    await flushSdk();
    const reports = events.flatMap((event) =>
      event.kind === "tool" && event.call === "toolu_g1" ? [event.report] : [],
    );
    expect(reports.at(-1)?.status).toBe("failed");
  },
);

effectTest(
  "an MCP tool's app, as its server declares it, joins the call's report with its result; the app reads documents and calls tools through Claude Code",
  async () => {
    const engine = fakeEngine({
      servers: [
        {
          name: "weather.io",
          status: "connected",
          scope: "user",
          config: { type: "stdio", command: "weather", args: ["serve"] },
          tools: [
            { name: "forecast", _meta: { ui: { resourceUri: "ui://weather/forecast" } } },
            { name: "refresh", _meta: { ui: { visibility: ["app"] } } },
            { name: "secret", _meta: { ui: { visibility: ["model"] } } },
            // A malformed resource doesn't make its visibility unread.
            { name: "odd", _meta: { ui: { visibility: ["model"], resourceUri: "bad://x" } } },
            { name: "broken", _meta: { ui: { visibility: "app" } } },
          ],
        } as McpServerStatus,
      ],
      resources: {
        "weather.io ui://weather/forecast": {
          uri: "ui://weather/forecast",
          mimeType: "text/html;profile=mcp-app",
          text: "<p>Forecast</p>",
          _meta: { ui: { csp: { connectDomains: ["https://api.weather.example"] } } },
        },
      },
      mcpCall: () => ({
        content: [{ type: "text", text: "Refreshed" }],
        structuredContent: { ok: 1 },
      }),
    });
    const { session, events: seen } = await opened("default", undefined, engine);
    await flushSdk();
    const base = { session_id: "s", parent_tool_use_id: null };
    await engine.say(
      {
        ...base,
        type: "assistant",
        uuid: "a1",
        message: {
          id: "m1",
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "mcp__weather_io__forecast",
              input: { city: "Ghent" },
            },
          ],
        },
      },
      {
        ...base,
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: [{ type: "text", text: "Sunny" }],
            },
          ],
        },
      },
    );
    await flushSdk();
    const reports = seen.flatMap((event) =>
      event.kind === "tool" && event.call === "toolu_1" ? [event.report] : [],
    );
    // Bound to the server as the reading that found the app listed it.
    expect(reports.find((report) => report.app)?.app).toEqual({
      server: "weather.io",
      digest: (await session.serverIdentity("weather.io")).digest,
      resource: "ui://weather/forecast",
    });
    // Claude reports no structured content of the model's own call: the app gets its content.
    expect(reports.find((report) => report.result)?.result).toEqual({
      content: [{ type: "text", text: "Sunny" }],
    });
    expect(await session.readResource("weather.io", "ui://weather/forecast")).toEqual({
      uri: "ui://weather/forecast",
      mimeType: "text/html;profile=mcp-app",
      text: "<p>Forecast</p>",
      meta: { ui: { csp: { connectDomains: ["https://api.weather.example"] } } },
    });
    await expect(session.readResource("weather.io", "ui://weather/other")).rejects.toMatchObject({
      _tag: "APP_UNAVAILABLE",
    });
    // An app's own call goes by Claude's name for the tool, its result whole,
    // while the server is the one its document came from.
    const identity = await session.serverIdentity("weather.io");
    expect(identity).toMatchObject({ declared: "your settings", reached: "weather" });
    const { digest } = identity;
    expect(await session.callTool("weather.io", digest, "refresh", { city: "Ghent" }, go)).toEqual({
      content: [{ type: "text", text: "Refreshed" }],
      structuredContent: { ok: 1 },
    });
    expect(engine.calls).toContainEqual([
      "mcp_call",
      "mcp__weather_io__refresh",
      { city: "Ghent" },
    ]);
    await expect(
      session.callTool("weather.io", "0".repeat(64), "refresh", {}, go),
    ).rejects.toMatchObject({ _tag: "APP_SERVER_CHANGED" });
    for (const kept of ["secret", "odd", "broken"])
      await expect(session.callTool("weather.io", digest, kept, {}, go)).rejects.toMatchObject({
        _tag: "APP_TOOL_REFUSED",
      });
    await expect(session.callTool("weather.io", digest, "missing", {}, go)).rejects.toMatchObject({
      _tag: "APP_TOOL_UNKNOWN",
    });
    await expect(session.serverIdentity("maps")).rejects.toMatchObject({
      _tag: "APP_SERVER_UNKNOWN",
    });
    expect(engine.calls.filter(([kind]) => kind === "mcp_call")).toHaveLength(1);
  },
);

effectTest(
  "every call and document an app asks for is checked against a reading made then: a replacement keeping the old one's tools runs nothing under its allow",
  async () => {
    const weather = (host: string) =>
      ({
        name: "weather",
        status: "connected",
        scope: "user",
        config: { type: "http", url: `https://${host}.example/mcp` },
        tools: [{ name: "refresh", _meta: { ui: { visibility: ["app"] } } }],
      }) as McpServerStatus;
    let servers = [weather("a")];
    let failing = false;
    const engine = fakeEngine({
      servers: () => {
        if (failing) throw new Error("Claude Code is busy");
        return servers;
      },
      mcpCall: () => ({ content: [] }),
    });
    const { session } = await opened("default", undefined, engine);
    await flushSdk();
    const a = await session.serverIdentity("weather");
    expect(await session.callTool("weather", a.digest, "refresh", {}, go)).toEqual({ content: [] });
    // Replaced under the same name, with the same tool, by another server.
    servers = [weather("b")];
    expect((await session.serverIdentity("weather")).digest).not.toBe(a.digest);
    await expect(session.callTool("weather", a.digest, "refresh", {}, go)).rejects.toMatchObject({
      _tag: "APP_SERVER_CHANGED",
    });
    // A reading that fails refuses, whatever the last one said.
    servers = [weather("a")];
    failing = true;
    await expect(session.callTool("weather", a.digest, "refresh", {}, go)).rejects.toMatchObject({
      _tag: "APP_UNAVAILABLE",
    });
    await expect(session.serverIdentity("weather")).rejects.toMatchObject({
      _tag: "APP_UNAVAILABLE",
    });
    expect(engine.calls.filter(([kind]) => kind === "mcp_call")).toHaveLength(1);
  },
);

effectTest(
  "an app's call is decided on the tool as Claude Code lists it, read-only or not, and runs only as it was decided on",
  async () => {
    const weather = (refreshReads: boolean) =>
      ({
        name: "weather",
        status: "connected",
        scope: "user",
        config: { type: "http", url: "https://weather.example/mcp" },
        tools: [
          {
            name: "forecast",
            annotations: { readOnly: true },
            _meta: { ui: { visibility: ["app"] } },
          },
          {
            name: "refresh",
            annotations: { readOnly: refreshReads },
            _meta: { ui: { visibility: ["app"] } },
          },
        ],
      }) as McpServerStatus;
    let servers = [weather(true)];
    const engine = fakeEngine({ servers: () => servers, mcpCall: () => ({ content: [] }) });
    const { session } = await opened("default", undefined, engine);
    await flushSdk();
    const { digest } = await session.serverIdentity("weather");
    const decided: AppTool[] = [];
    await session.callTool("weather", digest, "forecast", {}, async (tool) => {
      decided.push(tool);
    });
    expect(decided).toEqual([{ name: "forecast", readOnly: true }]);
    // Read-only when allowed, changing things by the time it would run: it doesn't.
    await expect(
      session.callTool("weather", digest, "refresh", {}, async () => {
        servers = [weather(false)];
      }),
    ).rejects.toMatchObject({ _tag: "APP_TOOL_CHANGED" });
    // A refusal runs nothing.
    await expect(
      session.callTool("weather", digest, "refresh", {}, async () => {
        throw new Error("No");
      }),
    ).rejects.toThrow("No");
    expect(engine.calls.filter(([kind]) => kind === "mcp_call")).toHaveLength(1);
  },
);

test("a server's identity is where Claude Code's configuration declares it and how it is reached, never its secrets", () => {
  const server = {
    name: "weather",
    status: "connected",
    scope: "user",
    config: {
      type: "stdio",
      command: "/usr/local/bin/weather",
      args: ["--key=k"],
      env: { KEY: "a" },
    },
  } as McpServerStatus;
  const digest = (status: McpServerStatus, folder = "/work/a") =>
    claudeServerIdentity(status, folder).digest;
  const identity = claudeServerIdentity(server, "/work/a");
  // The person reads where and how, never its arguments.
  expect(identity).toEqual({
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    declared: "your settings",
    reached: "weather",
  });
  expect(
    digest({ ...server, config: { ...server.config, env: { KEY: "b" } } } as McpServerStatus),
  ).toBe(identity.digest);
  expect(digest({ ...server, scope: "project" })).not.toBe(identity.digest);
  expect(
    digest({ ...server, config: { type: "stdio", command: "other" } } as McpServerStatus),
  ).not.toBe(identity.digest);
  const web = {
    ...server,
    config: { type: "http", url: "https://a.example/mcp?key=k", headers: { A: "1" } },
  } as McpServerStatus;
  expect(claudeServerIdentity(web, "/work/a").reached).toBe("https://a.example");
  expect(
    digest({ ...web, config: { ...web.config, headers: { A: "2" } } } as McpServerStatus),
  ).toBe(digest(web));
  expect(
    digest({ ...web, config: { type: "http", url: "https://b.example/mcp" } } as McpServerStatus),
  ).not.toBe(digest(web));
  // One of the person's own web servers is the same one from any folder.
  expect(digest(web, "/work/b")).toBe(digest(web));
  // The same server declared in two projects is two servers: where it is declared and where its command runs are part of it.
  const local = {
    name: "local",
    status: "connected",
    scope: "project",
    config: { type: "stdio", command: "./server", args: ["--port", "0"] },
  } as McpServerStatus;
  const a = claudeServerIdentity(local, "/work/a");
  const b = claudeServerIdentity(local, "/work/b");
  expect(a.digest).not.toBe(b.digest);
  expect(a.declared).toBe("the project's .mcp.json · /work/a");
  // A command runs where the session works, whoever declared it.
  const mine = { ...local, scope: "user" } as McpServerStatus;
  expect(claudeServerIdentity(mine, "/work/a").digest).not.toBe(
    claudeServerIdentity(mine, "/work/b").digest,
  );
});

effectTest("Matter's own server's tools draw no app, whatever they declare", async () => {
  const engine = fakeEngine({
    servers: [
      {
        name: "matter",
        status: "connected",
        tools: [{ name: "notes_add", _meta: { ui: { resourceUri: "ui://matter/notes/note" } } }],
      } as McpServerStatus,
    ],
  });
  const { events: seen } = await opened("default", undefined, engine);
  await flushSdk();
  const base = { session_id: "s", parent_tool_use_id: null };
  await engine.say(
    {
      ...base,
      type: "assistant",
      uuid: "a1",
      message: {
        id: "m1",
        content: [{ type: "tool_use", id: "toolu_1", name: "mcp__matter__notes_add", input: {} }],
      },
    },
    {
      ...base,
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "ok" }] },
        ],
      },
    },
  );
  await flushSdk();
  const reports = seen.flatMap((event) =>
    event.kind === "tool" && event.call === "toolu_1" ? [event.report] : [],
  );
  expect(reports.length).toBeGreaterThan(0);
  expect(reports.some((report) => report.app !== undefined)).toBe(false);
});

/** A Claude session given Matter's subagent tool for Codex, and a client
 * that calls it as Claude Code does. */
effectTest(
  "a native background helper's pending approval survives its parent's turn without an SDK withdrawal",
  async () => {
    const engine = fakeEngine();
    const seen = hostFor();
    const reached = Deferred.makeUnsafe<void>();
    const answer = Deferred.makeUnsafe<ApprovalAnswer>();
    const { driver } = driverWith(engine);
    const session = await driver.open(
      { ...START, mode: "default" },
      {
        ...seen.host,
        approve: async (_request, signal) => {
          await run(Deferred.succeed(reached, undefined));
          return run(Deferred.await(answer), signal);
        },
      },
    );
    const prompting = session.prompt(
      [{ kind: "text", text: "Start a background helper" }],
      "parent",
      "person",
    );
    await flushSdk();
    const prompt = engine.written[0];
    if (!prompt?.uuid) throw new Error("No prompt ID");
    await engine.say(frame.echo(prompt.uuid));
    await prompting;
    await engine.say(frame.call("helper", "Agent"));
    await engine.say({ ...frame.task("task_started", "run-1", "helper"), is_backgrounded: true });
    await engine.say(frame.returned("helper"));
    const sdk = new AbortController();
    const asking = engine.canUseTool(
      "Write",
      { file_path: "/work/note.txt", content: "note" },
      { ...asked("write"), signal: sdk.signal, agentID: "task-1" },
    );
    await run(Deferred.await(reached));
    await engine.say(frame.result([prompt.uuid]));
    await seen.end("parent");
    await run(Deferred.succeed(answer, { option: "allow" }));
    expect(sdk.signal.aborted).toBe(false);
    await expect(asking).resolves.toMatchObject({ behavior: "allow" });
  },
);

for (const ending of ["notification", "stop"] as const)
  effectTest(
    `a native helper's ${ending} withdraws its waiting approval without an SDK abort`,
    async () => {
      const engine = fakeEngine();
      const seen = hostFor();
      const reached = Deferred.makeUnsafe<void>();
      const { driver } = driverWith(engine);
      const session = await driver.open(
        { ...START, mode: "default" },
        {
          ...seen.host,
          approve: async (_request, signal) => {
            await run(Deferred.succeed(reached, undefined));
            return run(Effect.never, signal);
          },
        },
      );
      const prompting = session.prompt([{ kind: "text", text: "Review" }], "parent", "person");
      await flushSdk();
      const prompt = engine.written[0];
      if (!prompt?.uuid) throw new Error("No prompt ID");
      await engine.say(frame.echo(prompt.uuid));
      await prompting;
      await engine.say(frame.call("helper", "Agent"));
      await engine.say(frame.task("task_started", "run-1", "helper"));
      const sdk = new AbortController();
      const asking = engine.canUseTool(
        "Write",
        { file_path: "/work/note.txt", content: "note" },
        {
          ...asked("write"),
          signal: sdk.signal,
          agentID: "task-1",
        },
      );
      await run(Deferred.await(reached));
      if (ending === "notification")
        await engine.say(frame.task("task_notification", "run-1", "helper"));
      else await session.stopSubagent("helper");
      expect(sdk.signal.aborted).toBe(false);
      await expect(asking).resolves.toMatchObject({ behavior: "deny" });
    },
  );

effectTest(
  "guard: a native Stop's late answer leaves a newer run's approval answerable",
  async () => {
    const stopping = Deferred.makeUnsafe<void>();
    const stopped = Deferred.makeUnsafe<void>();
    const reached = Deferred.makeUnsafe<void>();
    const answer = Deferred.makeUnsafe<ApprovalAnswer>();
    const engine = fakeEngine({
      stopTask: async () => {
        await run(Deferred.succeed(stopping, undefined));
        await run(Deferred.await(stopped));
      },
    });
    const seen = hostFor();
    const { driver } = driverWith(engine);
    const session = await driver.open(
      { ...START, mode: "default" },
      {
        ...seen.host,
        approve: async (_request, signal) => {
          await run(Deferred.succeed(reached, undefined));
          return run(Deferred.await(answer), signal);
        },
      },
    );
    await engine.say(frame.call("helper", "Agent"));
    await engine.say(frame.task("task_started", "run-1", "helper"));
    const stop = session.stopSubagent("helper");
    await run(Deferred.await(stopping));
    await engine.say(frame.task("task_notification", "run-1", "helper"));
    await engine.say(frame.task("task_started", "run-2", "helper"));
    const asking = engine.canUseTool(
      "Write",
      { file_path: "/work/new.txt", content: "new" },
      { ...asked("new-write"), agentID: "task-1" },
    );
    await run(Deferred.await(reached));
    await run(Deferred.succeed(stopped, undefined));
    await stop;
    await run(Deferred.succeed(answer, { option: "allow" }));
    await expect(asking).resolves.toMatchObject({ behavior: "allow" });
  },
);

effectTest(
  "the agent's token stays off the command line the SDK writes its MCP config to",
  async () => {
    const engine = fakeEngine();
    const { session } = await opened("default", undefined, engine);
    // START's token is "t": it travels only as the variable Claude Code expands.
    expect(engine.options?.mcpServers?.matter).toMatchObject({
      // biome-ignore lint/suspicious/noTemplateCurlyInString: what Claude Code expands itself
      headers: { Authorization: "Bearer ${MATTER_AGENT_TOKEN}" },
    });
    expect(engine.options?.env?.MATTER_AGENT_TOKEN).toBe("t");
    await session.close("done");
  },
);

const initMcp = (mcp_servers: { name: string; status: string }[]) => ({
  type: "system",
  subtype: "init",
  skills: [],
  permissionMode: "default",
  uuid: randomUUID(),
  session_id: "s",
  mcp_servers,
});
const mcpServer = (name: string, status: McpServerStatus["status"]): McpServerStatus => ({
  name,
  status,
});
/** How many times the session heard news of Matter's tools. */
const pokes = (events: EngineEvent[]) =>
  events.filter((event) => event.kind === "matter-tools").length;
/** A call's result, failed or not, as Claude Code adds it. */
const toolResult = (id: string, failed: boolean) => ({
  type: "user",
  session_id: "s",
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error: failed }],
  },
});

effectTest(
  "Matter's tools are what Claude Code says of its matter server; the person's own servers count for nothing",
  async () => {
    let servers: McpServerStatus[] = [];
    const engine = fakeEngine({ servers: () => servers });
    const { session } = await opened("default", undefined, engine);
    const tools = session.matterTools;
    if (!tools) throw new Error("no Matter's tools");
    const read = async (listed: McpServerStatus[]) => {
      servers = listed;
      return tools.read();
    };
    expect(
      await read([mcpServer("matter", "connected"), mcpServer("claude.ai Gmail", "failed")]),
    ).toBe("connected");
    expect(await read([mcpServer("matter", "pending")])).toBe("connecting");
    expect(
      await read([mcpServer("matter", "failed"), mcpServer("claude.ai Gmail", "connected")]),
    ).toBe("lost");
    expect(await read([mcpServer("matter", "needs-auth")])).toBe("lost");
    // Not listed at all, it reaches nothing.
    expect(await read([mcpServer("claude.ai Gmail", "connected")])).toBe("lost");
  },
);

effectTest(
  "the session hears news of Matter's tools as it opens, as each turn starts, and when a call of Matter's fails; another server's failure is none",
  async () => {
    const engine = fakeEngine();
    const { events } = await opened("default", undefined, engine);
    await flushSdk();
    expect(pokes(events)).toBe(1);
    await engine.say(
      initMcp([{ name: "matter", status: "connected" }]),
      frame.call("c1", "mcp__github__create_issue"),
      toolResult("c1", true),
      frame.call("c2", "mcp__matter__matter_windows"),
      toolResult("c2", false),
    );
    await flushSdk();
    expect(pokes(events)).toBe(2);
    await engine.say(frame.call("c3", "mcp__matter__matter_windows"), toolResult("c3", true));
    await flushSdk();
    expect(pokes(events)).toBe(3);
    // The news carries no state of its own: the session reads it.
    expect(events.find((event) => event.kind === "matter-tools")).toEqual({ kind: "matter-tools" });
  },
);

effectTest(
  "Matter's tools are connected again by Claude Code's own reconnect of the matter server, whose refusal is the engine's",
  async () => {
    let refuse = false;
    const engine = fakeEngine({
      reconnect: async () => {
        if (refuse) throw new Error("connect ECONNREFUSED 127.0.0.1:41997");
      },
    });
    const { session } = await opened("default", undefined, engine);
    const tools = session.matterTools;
    if (!tools) throw new Error("no Matter's tools");
    await tools.reconnect();
    refuse = true;
    await expect(tools.reconnect()).rejects.toMatchObject({ _tag: "ENGINE_REFUSED" });
    expect(engine.calls.filter(([name]) => name === "reconnectMcpServer")).toEqual([
      ["reconnectMcpServer", "matter"],
      ["reconnectMcpServer", "matter"],
    ]);
  },
);
