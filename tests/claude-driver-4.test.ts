import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { expect, test } from "vitest";
import { claudeServerIdentity } from "../src/agent/drivers/claude-tools.ts";
import type { ApprovalAnswer, AppTool, QuestionReply } from "../src/agent/drivers/engine.ts";
import { effectTest, run } from "./claude-effect.ts";

/** An app's call its conversation lets go. */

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
  "an app's call is checked against its server and the tool as one reading lists them: a server replaced under its name runs nothing for the old one's app",
  async () => {
    const weather = (command: string, tools: string[]) =>
      ({
        name: "weather",
        status: "connected",
        scope: "user",
        config: { type: "http", url: `https://${command}.example/mcp` },
        tools: tools.map((name) => ({ name, _meta: { ui: { visibility: ["app"] } } })),
      }) as McpServerStatus;
    let servers = [weather("a", ["refresh"])];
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
    const { digest } = await session.serverIdentity("weather");
    // Replaced under the same name by one with a tool the first never had.
    servers = [weather("b", ["refresh", "wipe"])];
    await expect(session.callTool("weather", digest, "wipe", {}, go)).rejects.toMatchObject({
      _tag: "APP_SERVER_CHANGED",
    });
    // A reading that fails refuses the call, rather than answering from the last.
    failing = true;
    await expect(session.callTool("weather", digest, "forecast", {}, go)).rejects.toMatchObject({
      _tag: "APP_UNAVAILABLE",
    });
    expect(engine.calls.filter(([kind]) => kind === "mcp_call")).toEqual([]);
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

effectTest(
  "an app's document waits while its server is still connecting, rather than failing",
  async () => {
    const weather = (status: "pending" | "connected") =>
      ({
        name: "weather",
        status,
        scope: "user",
        config: { type: "http", url: "https://weather.example/mcp" },
        tools: status === "connected" ? [{ name: "forecast" }] : [],
      }) as McpServerStatus;
    let servers = [weather("pending")];
    const engine = fakeEngine({
      servers: () => servers,
      resources: {
        "weather ui://weather/forecast": {
          uri: "ui://weather/forecast",
          mimeType: "text/html;profile=mcp-app",
          text: "<p>Forecast</p>",
        },
      },
    });
    const { session } = await opened("default", undefined, engine);
    await flushSdk();
    const reading = session.readResource("weather", "ui://weather/forecast");
    await run(TestClock.adjust(0));
    servers = [weather("connected")];
    await run(TestClock.adjust(4000));
    expect((await reading).text).toBe("<p>Forecast</p>");
  },
);

effectTest(
  "a server that connects after the session starts shows its app on its first call",
  async () => {
    const servers = [{ name: "standin", status: "pending" } as McpServerStatus];
    const engine = fakeEngine({ servers });
    const { events: seen } = await opened("default", undefined, engine);
    await flushSdk();
    servers[0] = {
      name: "standin",
      status: "connected",
      tools: [{ name: "forecast", _meta: { ui: { resourceUri: "ui://standin/forecast" } } }],
    } as McpServerStatus;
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
              name: "mcp__standin__forecast",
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
              content: [{ type: "text", text: "14" }],
            },
          ],
        },
      },
    );
    await flushSdk();
    const reports = seen.flatMap((event) =>
      event.kind === "tool" && event.call === "toolu_1" ? [event.report] : [],
    );
    expect(reports.find((report) => report.app)?.app).toMatchObject({
      server: "standin",
      resource: "ui://standin/forecast",
    });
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
});

test("the same server declared in two projects is two servers: where it is declared and where its command runs are part of it", () => {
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

effectTest(
  "a native background helper can first ask for approval after its parent's turn ended",
  async () => {
    const engine = fakeEngine();
    const seen = hostFor(() => ({ option: "allow" }));
    const { driver } = driverWith(engine);
    const session = await driver.open({ ...START, mode: "default" }, seen.host);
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
    await engine.say(frame.result([prompt.uuid]));
    await seen.end("parent");
    await expect(
      engine.canUseTool(
        "Write",
        { file_path: "/work/note.txt", content: "note" },
        { ...asked("write"), agentID: "task-1" },
      ),
    ).resolves.toMatchObject({ behavior: "allow" });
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
  "a native helper's question survives the parent's turn and ends with the helper",
  async () => {
    const engine = fakeEngine();
    const seen = hostFor();
    let reached = Deferred.makeUnsafe<void>();
    let reply = Deferred.makeUnsafe<QuestionReply>();
    const { driver } = driverWith(engine);
    const session = await driver.open(
      { ...START, mode: "default" },
      {
        ...seen.host,
        ask: async (_request, signal) => {
          await run(Deferred.succeed(reached, undefined));
          return run(Deferred.await(reply), signal);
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
    const input = {
      questions: [
        {
          question: "Which file?",
          header: "File",
          options: [{ label: "A", description: "First" }],
        },
      ],
    };
    const asking = engine.canUseTool("AskUserQuestion", input, {
      ...asked("question"),
      agentID: "task-1",
    });
    await run(Deferred.await(reached));
    await engine.say(frame.result([prompt.uuid]));
    await seen.end("parent");
    await run(Deferred.succeed(reply, { action: "accept", content: { q0: "A" } }));
    await expect(asking).resolves.toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "Which file?": "A" } },
    });
    // The same helper can ask again after its parent's turn; its ending, rather
    // than the old turn, withdraws this request.
    reached = Deferred.makeUnsafe<void>();
    reply = Deferred.makeUnsafe<QuestionReply>();
    const next = engine.canUseTool("AskUserQuestion", input, {
      ...asked("next-question"),
      agentID: "task-1",
    });
    await run(Deferred.await(reached));
    await engine.say(frame.task("task_notification", "run-1", "helper"));
    await expect(next).resolves.toMatchObject({ behavior: "deny" });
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

for (const start of ["before the request", "while its request waits"] as const)
  effectTest(
    `a child tool seen before its helper's start is bound when the start arrives ${start}`,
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
      const prompting = session.prompt([{ kind: "text", text: "Review" }], "parent", "person");
      await flushSdk();
      const prompt = engine.written[0];
      if (!prompt?.uuid) throw new Error("No prompt");
      await engine.say(frame.echo(prompt.uuid));
      await prompting;
      await engine.say(frame.call("helper", "Agent"));
      await engine.say(frame.call("write", "Write", "helper"));
      if (start === "before the request")
        await engine.say(frame.task("task_started", "run-1", "helper"));
      const asking = engine.canUseTool(
        "Write",
        { file_path: "/work/note.txt", content: "note" },
        { ...asked("write"), ...(start === "before the request" ? { agentID: "task-1" } : {}) },
      );
      await Promise.race([
        run(Deferred.await(reached)),
        asking.then(() => {
          throw new Error("The unknown helper's request was denied unseen");
        }),
      ]);
      if (start === "while its request waits")
        await engine.say(frame.task("task_started", "run-1", "helper"));
      await engine.say(frame.result([prompt.uuid]));
      await seen.end("parent");
      await run(Deferred.succeed(answer, { option: "allow" }));
      await expect(asking).resolves.toMatchObject({ behavior: "allow" });
    },
  );

effectTest(
  "the person's stop of Claude's own subagent stops its task, once Claude has named it",
  async () => {
    const engine = fakeEngine();
    const { driver } = driverWith(engine);
    const session = await driver.open({ ...START, mode: "default" }, hostFor().host);
    await expect(session.stopSubagent("agent-call")).rejects.toMatchObject({
      _tag: "SUBAGENT_NOT_STOPPABLE",
    });
    await engine.say(frame.call("agent-call", "Agent"));
    await engine.say(frame.task("task_started", "run-1", "agent-call"));
    await expect(session.stopSubagent("agent-call")).resolves.toEqual({ told: true });
    expect(engine.calls).toContainEqual(["stopTask", "task-1"]);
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

effectTest(
  "a call to Matter's endpoint may take as long as on Codex, not Claude Code's 60 s",
  async () => {
    const engine = fakeEngine();
    const { session } = await opened("default", undefined, engine);
    expect(engine.options?.mcpServers?.matter).toMatchObject({ timeout: 3_660_000 });
    await session.close("done");
  },
);

effectTest(
  "a session has no subagent server of its own: Matter's endpoint has the subagent tools",
  async () => {
    const engine = fakeEngine();
    const { session } = await opened("default", undefined, engine);
    expect(Object.keys(engine.options?.mcpServers ?? {})).toEqual(["matter"]);
    expect(engine.options?.allowedTools).toBeUndefined();
    await session.close("done");
  },
);
