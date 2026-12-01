import { expect, test } from "vitest";
import { type AppCall, type AppHostSide, appHost } from "../src/renderer/mcp-app-host.ts";
import type { JsonValue } from "../src/sdk/json.ts";

/** Matter's side of one app, its call as `call` holds it, and what it posted. */
function hosted(call: AppCall, side: Partial<AppHostSide> = {}) {
  const posted: {
    method?: string;
    id?: number;
    params?: object;
    result?: unknown;
    error?: { code: number };
  }[] = [];
  const now = { call };
  const host = appHost({
    post: (message) => posted.push(message),
    call: () => now.call,
    callTool: async () => ({ content: [] }),
    openLink: async () => {},
    resized: () => {},
    context: () => ({ theme: "dark" }),
    ...side,
  });
  const ask = async (id: number, method: string, params: object = {}) => {
    host.receive({ jsonrpc: "2.0", id, method, params });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return posted.find((message) => message.id === id);
  };
  const tell = (method: string, params: object = {}) =>
    host.receive({ jsonrpc: "2.0", method, params });
  const methods = () => posted.flatMap((message) => (message.method ? [message.method] : []));
  return { host, posted, now, ask, tell, methods };
}

test("an app gets the call's input and result only once it says it is ready, each once", async () => {
  const app = hosted({ input: { city: "Ghent" } });
  expect(
    (await app.ask(1, "ui/initialize", { protocolVersion: "2026-01-26" }))?.result,
  ).toMatchObject({ protocolVersion: "2026-01-26", hostContext: { theme: "dark" } });
  expect(app.methods()).toEqual([]);
  app.tell("ui/notifications/initialized");
  expect(app.methods()).toEqual(["ui/notifications/tool-input"]);
  app.now.call = { input: { city: "Ghent" }, result: { content: [], structuredContent: { c: 7 } } };
  app.host.changed();
  app.host.changed();
  expect(app.methods()).toEqual(["ui/notifications/tool-input", "ui/notifications/tool-result"]);
  expect(
    app.posted.find((message) => message.method === "ui/notifications/tool-result")?.params,
  ).toEqual({ content: [], structuredContent: { c: 7 } });
});

test("a call that ended without a result tells its app it was cancelled", () => {
  const app = hosted({ cancelled: true });
  app.tell("ui/notifications/initialized");
  expect(app.methods()).toEqual(["ui/notifications/tool-cancelled"]);
});

test("an app's tool calls, links and size go to Matter; what Matter doesn't offer is refused", async () => {
  const called: [string, Record<string, unknown>][] = [];
  const opened: string[] = [];
  const heights: number[] = [];
  const app = hosted(
    {},
    {
      callTool: async (name, args): Promise<JsonValue> => {
        called.push([name, args]);
        if (name === "broken") throw new Error("No such tool");
        return { content: [{ type: "text", text: "8" }] };
      },
      openLink: async (url) => void opened.push(url),
      resized: (height) => void heights.push(height),
    },
  );
  expect((await app.ask(2, "tools/call", { name: "tick", arguments: { by: 1 } }))?.result).toEqual({
    content: [{ type: "text", text: "8" }],
  });
  expect((await app.ask(3, "tools/call", { name: "broken" }))?.error).toBeDefined();
  expect(called).toEqual([
    ["tick", { by: 1 }],
    ["broken", {}],
  ]);
  expect((await app.ask(4, "ui/open-link", { url: "https://example.com/" }))?.result).toEqual({});
  expect((await app.ask(5, "ui/open-link", { url: "file:///etc/passwd" }))?.error).toBeDefined();
  expect(opened).toEqual(["https://example.com/"]);
  // A link as an app's page wrote it, the space around it and a line break in it included.
  expect(
    (await app.ask(16, "ui/open-link", { url: " https://example.com/a\nb " }))?.result,
  ).toEqual({});
  expect(opened.at(-1)).toBe("https://example.com/ab");
  app.tell("ui/notifications/size-changed", { width: 300, height: 212 });
  expect(heights).toEqual([212]);
  expect((await app.ask(6, "ui/message", { role: "user", content: [] }))?.error?.code).toBe(-32601);
});

test("app messages ignore non-finite ids and sizes while stripping extensions", async () => {
  const heights: number[] = [];
  const app = hosted({}, { resized: (height) => void heights.push(height) });
  for (const height of [Infinity, -Infinity, NaN, -1])
    app.tell("ui/notifications/size-changed", { height });
  app.tell("ui/notifications/size-changed", { height: 2.5, extra: true });
  expect(heights).toEqual([2.5]);
  for (const id of [Infinity, -Infinity, NaN])
    app.host.receive({ jsonrpc: "2.0", id, method: "ping" });
  expect(app.posted).toEqual([]);
  expect((await app.ask(10, "tools/call", { name: "ok", extra: true }))?.result).toEqual({
    content: [],
  });
});
