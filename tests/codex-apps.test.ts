import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { expect, test } from "vitest";
import { mcpServersConfig } from "../src/agent/drivers/codex-schemas.ts";
import { codexServerIdentity } from "../src/agent/drivers/codex-server-identity.ts";
import { APP_DOCUMENT_BYTES } from "../src/sdk/mcp-apps.ts";
import { opened } from "./codex-test-session.ts";

const available = <A>(value: A | undefined): A => {
  if (value === undefined) throw new Error("Codex must offer MCP Apps");
  return value;
};
const listed = (pluginId: string, readOnly = true, runtimeStatus = "connected") => ({
  data: [
    {
      name: "weather",
      runtimeStatus,
      pluginId,
      tools: {
        forecast: {
          name: "forecast",
          title: "Forecast",
          annotations: { readOnlyHint: readOnly },
          _meta: { ui: { resourceUri: "ui://forecast", visibility: ["app"] } },
        },
      },
    },
  ],
  nextCursor: null,
});
it.effect(
  "an app reads a document and calls a tool with the reviewed title and read only hint",
  () =>
    Effect.gen(function* () {
      const side = yield* opened(
        {},
        {
          "mcpServerStatus/list": () => listed("one"),
          "mcpServer/resource/read": () => ({
            contents: [
              { uri: "ui://forecast", text: "<p>Forecast</p>", _meta: { ui: { csp: {} } } },
            ],
          }),
          "mcpServer/tool/call": () => ({
            content: [{ type: "text", text: "Sunny" }],
            structuredContent: { degrees: 20 },
          }),
        },
      );
      const apps = available(side.session.mcpApps);
      const identity = yield* apps.serverIdentity("weather");
      expect(yield* apps.readResource("weather", "ui://forecast")).toMatchObject({
        uri: "ui://forecast",
        text: "<p>Forecast</p>",
        meta: { ui: { csp: {} } },
      });
      const allowed: unknown[] = [];
      expect(
        yield* apps.callTool("weather", identity.digest, "forecast", { city: "Iași" }, (tool) =>
          Effect.sync(() => {
            allowed.push(tool);
          }),
        ),
      ).toEqual({ content: [{ type: "text", text: "Sunny" }], structuredContent: { degrees: 20 } });
      expect(allowed).toEqual([{ name: "forecast", title: "Forecast", readOnly: true }]);
      expect((yield* side.request("mcpServer/tool/call")).params).toEqual({
        threadId: "thread",
        server: "weather",
        tool: "forecast",
        arguments: { city: "Iași" },
      });
    }),
);
for (const drift of ["identity", "readOnly"] as const) {
  it.effect(`an app refuses ${drift} drift during the person's decision`, () =>
    Effect.gen(function* () {
      let plugin = "one";
      let readOnly = true;
      const side = yield* opened({}, { "mcpServerStatus/list": () => listed(plugin, readOnly) });
      const apps = available(side.session.mcpApps);
      const identity = yield* apps.serverIdentity("weather");
      const error = yield* apps
        .callTool("weather", identity.digest, "forecast", {}, () =>
          Effect.sync(() => {
            if (drift === "identity") plugin = "two";
            else readOnly = false;
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: drift === "identity" ? "APP_SERVER_CHANGED" : "APP_TOOL_CHANGED",
        guidance: expect.any(String),
      });
      expect(side.written.some((line) => line.method === "mcpServer/tool/call")).toBe(false);
    }),
  );
}
it.effect("a refusal from allow is carried unchanged and runs no app tool", () =>
  Effect.gen(function* () {
    const side = yield* opened({}, { "mcpServerStatus/list": () => listed("one") });
    const apps = available(side.session.mcpApps);
    const identity = yield* apps.serverIdentity("weather");
    const refusal = { refused: true };
    expect(
      yield* apps
        .callTool("weather", identity.digest, "forecast", {}, () => Effect.fail(refusal))
        .pipe(Effect.flip),
    ).toBe(refusal);
    expect(side.written.some((line) => line.method === "mcpServer/tool/call")).toBe(false);
  }),
);
it.effect("a starting MCP server wakes on Codex's startup notification", () =>
  Effect.gen(function* () {
    let status = "starting";
    const side = yield* opened(
      {},
      {
        "mcpServerStatus/list": () => listed("one", true, status),
        "mcpServer/resource/read": () => ({ contents: [{ uri: "ui://forecast", text: "Ready" }] }),
      },
    );
    const apps = available(side.session.mcpApps);
    const read = yield* apps.readResource("weather", "ui://forecast").pipe(Effect.forkScoped);
    yield* side.request("mcpServerStatus/list");
    status = "connected";
    yield* side.say({ method: "mcpServer/startupStatus/updated", params: { name: "weather" } });
    expect(yield* Fiber.join(read)).toMatchObject({ text: "Ready" });
  }),
);
it.effect("a server Codex starts on its first use is read at once, which starts it", () =>
  Effect.gen(function* () {
    const side = yield* opened(
      {},
      {
        "mcpServerStatus/list": () => listed("one", true, "notStarted"),
        "mcpServer/resource/read": () => ({ contents: [{ uri: "ui://forecast", text: "Ready" }] }),
      },
    );
    expect(
      yield* available(side.session.mcpApps).readResource("weather", "ui://forecast"),
    ).toMatchObject({ text: "Ready" });
  }),
);
it.effect("a server still starting after its deadline fails on TestClock", () =>
  Effect.gen(function* () {
    const side = yield* opened(
      {},
      { "mcpServerStatus/list": () => listed("one", true, "starting") },
    );
    const read = yield* available(side.session.mcpApps)
      .readResource("weather", "ui://forecast")
      .pipe(Effect.flip, Effect.forkScoped);
    yield* TestClock.adjust(30_000);
    expect(yield* Fiber.join(read)).toMatchObject({ _tag: "APP_SERVER_STARTING" });
  }),
);

it.effect("an oversized app document returns its declared failure", () =>
  Effect.gen(function* () {
    const side = yield* opened(
      {},
      {
        "mcpServerStatus/list": () => listed("one"),
        "mcpServer/resource/read": () => ({
          contents: [{ uri: "ui://forecast", text: "x".repeat(APP_DOCUMENT_BYTES + 1) }],
        }),
      },
    );
    const error = yield* available(side.session.mcpApps)
      .readResource("weather", "ui://forecast")
      .pipe(Effect.flip);
    expect(error).toMatchObject({ _tag: "APP_DOCUMENT_TOO_LARGE" });
  }),
);

test("a server's identity is the layer of Codex's configuration that declares it, and how it is reached, never its secrets", () => {
  const setup = (layer: object, server: object) =>
    Schema.decodeUnknownSync(mcpServersConfig)({
      config: { mcp_servers: { weather: server } },
      origins: { "mcp_servers.weather.command": { name: layer } },
    });
  const project = { type: "project", dotCodexFolder: "/work/.codex" };
  const served = { command: "/opt/bin/weather", args: ["--key=k"], env: { KEY: "a" } };
  const digest = (server: { name: string; pluginId?: string }, layer: object, how: object) =>
    codexServerIdentity(server, setup(layer, how), "/work").digest;
  const identity = codexServerIdentity({ name: "weather" }, setup(project, served), "/work");
  // The person reads where and how, never its arguments.
  expect(identity).toEqual({
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    declared: "/work/.codex",
    reached: "weather",
  });
  expect(digest({ name: "weather" }, project, { ...served, env: { KEY: "b" } })).toBe(
    identity.digest,
  );
  const user = { type: "user", file: "/u/config.toml" };
  expect(codexServerIdentity({ name: "weather" }, setup(user, served), "/work").declared).toBe(
    "your config.toml",
  );
  expect(digest({ name: "weather" }, user, served)).not.toBe(identity.digest);
  expect(digest({ name: "weather" }, project, { ...served, args: ["other"] })).not.toBe(
    identity.digest,
  );
  expect(digest({ name: "weather", pluginId: "weather@market" }, project, served)).not.toBe(
    identity.digest,
  );
});

test("a command the person's own config declares is another server in another folder, unless it names where it runs", () => {
  const user = { type: "user", file: "/u/config.toml" };
  const setup = (server: object) =>
    Schema.decodeUnknownSync(mcpServersConfig)({
      config: { mcp_servers: { local: server } },
      origins: { "mcp_servers.local.command": { name: user } },
    });
  const local = { command: "./server", args: ["--port", "0"] };
  const digest = (server: object, folder: string) =>
    codexServerIdentity({ name: "local" }, setup(server), folder).digest;
  expect(digest(local, "/work/a")).not.toBe(digest(local, "/work/b"));
  const placed = { ...local, cwd: "/srv/local" };
  expect(digest(placed, "/work/a")).toBe(digest(placed, "/work/b"));
});
