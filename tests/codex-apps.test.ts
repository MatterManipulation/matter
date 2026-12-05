import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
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

for (const [name, answer, tag] of [
  [
    "oversized",
    { contents: [{ uri: "ui://forecast", text: "x".repeat(APP_DOCUMENT_BYTES + 1) }] },
    "APP_DOCUMENT_TOO_LARGE",
  ],
  ["invalid", {}, "APP_UNAVAILABLE"],
] as const) {
  it.effect(`an ${name} app document returns its declared failure`, () =>
    Effect.gen(function* () {
      const side = yield* opened(
        {},
        {
          "mcpServerStatus/list": () => listed("one"),
          "mcpServer/resource/read": () => answer,
        },
      );
      const error = yield* available(side.session.mcpApps)
        .readResource("weather", "ui://forecast")
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: tag });
    }),
  );
}
it.effect("two readings of the servers asked at once run one after the other", () =>
  Effect.gen(function* () {
    const side = yield* opened({}, { "mcpServerStatus/list": () => listed("one") });
    const apps = available(side.session.mcpApps);
    // The session's own first reading, as it opened.
    yield* side.request("mcpServerStatus/list");
    const from = side.written.findIndex((line) => line.method === "mcpServerStatus/list") + 1;
    const first = yield* apps.serverIdentity("weather").pipe(Effect.forkScoped);
    const second = yield* apps.serverIdentity("weather").pipe(Effect.forkScoped);
    yield* Fiber.join(first);
    yield* Fiber.join(second);
    expect(
      side.written
        .slice(from)
        .map((line) => line.method)
        .filter((method) => method === "config/read" || method === "mcpServerStatus/list"),
    ).toEqual(["config/read", "mcpServerStatus/list", "config/read", "mcpServerStatus/list"]);
  }),
);
for (const drift of ["identity", "readOnly"] as const) {
  it.effect(`an app's ${drift} drift says what to do next`, () =>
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
      expect(error).toMatchObject({ guidance: expect.any(String) });
    }),
  );
}
