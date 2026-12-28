import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect, test } from "vitest";
import { codexConnectors } from "../src/agent/drivers/codex-integrations.ts";
import { connectorCalls, onOwnEngine } from "../src/agent/drivers/connector-calls.ts";
import type { JsonRpcPeer } from "../src/agent/drivers/json-rpc.ts";

const SEARCH = { connector: "Gmail", name: "search", key: "mcp__gmail__search" };
interface Result {
  content: { type: string; text: string }[];
  structuredContent?: object;
  isError?: boolean;
}

/** Gmail's search alone, answering `result`, and what was called. */
function bench(result: Result) {
  const called: unknown[] = [];
  const calls = connectorCalls(Effect.succeed([SEARCH]), (key: string, input) =>
    Effect.sync(() => {
      called.push([key, input]);
      return result as never;
    }),
  );
  return { called, calls };
}
const text = (words: string) => [{ type: "text", text: words }];

test("a connector's tool is called by its engine's own name, and answers its structured value, else its text", async () => {
  const { called, calls } = bench({ content: text("{}"), structuredContent: { ids: ["a"] } });
  expect(await Effect.runPromise(calls.call("Gmail", "search", { query: "x" }))).toEqual({
    ids: ["a"],
  });
  expect(called).toEqual([["mcp__gmail__search", { query: "x" }]]);
  const json = bench({ content: text('{"ids":["b"]}') });
  expect(await Effect.runPromise(json.calls.call("Gmail", "search", {}))).toEqual({ ids: ["b"] });
  const words = bench({ content: text("Two found") });
  expect(await Effect.runPromise(words.calls.call("Gmail", "search", {}))).toBe("Two found");
  // Its engine's name for it stays the engine's.
  expect(await Effect.runPromise(calls.list)).toEqual([{ connector: "Gmail", name: "search" }]);
});

test("a tool that isn't listed is never called, and one that failed fails in its own words", async () => {
  const { called, calls } = bench({ content: [] });
  const refused = await Effect.runPromise(Effect.flip(calls.call("Gmail", "send", {})));
  expect(refused.message).toBe("Gmail has no read-only tool send now");
  expect(called).toEqual([]);
  const failing = bench({ content: text('Unknown name "maxResults"'), isError: true });
  const failed = await Effect.runPromise(Effect.flip(failing.calls.call("Gmail", "search", {})));
  expect(failed.message).toBe('Unknown name "maxResults"');
});

/** Codex's app server with these MCP servers, and `configured` in its settings. */
const codexWith = (data: unknown[], configured: object = {}) =>
  codexConnectors(
    {
      request: (method: string) =>
        Effect.succeed(
          {
            "thread/start": { thread: { id: "t" } },
            "config/read": { config: { mcp_servers: configured } },
            "mcpServerStatus/list": { data, nextCursor: null },
          }[method],
        ),
    } as unknown as JsonRpcPeer,
    "/folder",
  );

test("Codex's account apps alone are reached, never a server of this computer's that calls itself them", async () => {
  const tool = (name: string, connector_name: string, readOnlyHint: boolean) => ({
    name,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint },
    _meta: { connector_name },
  });
  const apps = (tools: object, more: object = {}) => ({ name: "codex_apps", tools, ...more });
  const list = (server: object) =>
    Effect.runPromise(
      Effect.flatMap(
        codexWith([server, { name: "node_repl", tools: { js: tool("js", "Gmail", true) } }]),
        (calls) => calls.list,
      ),
    );
  const gmail = {
    search: tool("gmail.search", "Gmail", true),
    send: tool("gmail.send", "Gmail", false),
  };
  expect(await list(apps(gmail))).toEqual([
    { connector: "Gmail", name: "gmail.search", takes: { type: "object" } },
  ]);
  expect(await list(apps(gmail, { pluginId: "someone" }))).toEqual([]);
  const posing = await Effect.runPromise(
    Effect.flip(codexWith([apps(gmail)], { codex_apps: { command: "x" } })),
  );
  expect(posing.message).toContain("codex_apps");
});

test("Codex's apps still starting are waited for, not read as gone", async () => {
  let reads = 0;
  const search = {
    name: "gmail.search",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
    _meta: { connector_name: "Gmail" },
  };
  const page = () => {
    reads += 1;
    const started = reads > 2;
    return {
      name: "codex_apps",
      runtimeStatus: started ? "connected" : null,
      tools: started ? { search } : {},
    };
  };
  const listing = Effect.flatMap(
    codexConnectors(
      {
        request: (method: string) =>
          Effect.sync(() => {
            if (method === "mcpServerStatus/list") return { data: [page()], nextCursor: null };
            return method === "thread/start" ? { thread: { id: "t" } } : { config: {} };
          }),
      } as unknown as JsonRpcPeer,
      "/folder",
    ),
    (calls) => calls.list,
  );
  const listed = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(listing);
    yield* TestClock.adjust("5 seconds");
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  expect(await Effect.runPromise(listed)).toMatchObject([{ name: "gmail.search" }]);
  expect(reads).toBe(3);
});

test("an agent gets an answer only from the engine it runs on, before the call and after it", async () => {
  let runs: "claude" | "codex" | "pi" = "claude";
  const worked: string[] = [];
  let fails = false;
  const ask = (wanted: "claude" | "codex" | false, meanwhile = () => {}) =>
    Effect.runPromise(
      Effect.result(
        onOwnEngine(
          Effect.sync(() => runs),
          wanted,
          (engine) =>
            Effect.suspend(() => {
              worked.push(engine);
              meanwhile();
              return fails ? Effect.fail(new Error("Quoted mail")) : Effect.succeed("mail");
            }),
        ),
      ),
    );
  expect(await ask("claude")).toMatchObject({ _tag: "Success", success: "mail" });
  expect(await ask(false)).toMatchObject({ _tag: "Success" });
  expect(await ask("codex")).toMatchObject({ _tag: "Failure" });
  runs = "pi";
  expect(await ask(false)).toMatchObject({ _tag: "Failure" });
  expect(worked).toEqual(["claude", "claude"]);
  // It moves while its engine answers: the answer isn't the next one's to see.
  runs = "claude";
  const leaves = () => {
    runs = "codex";
  };
  expect(await ask("claude", leaves)).toMatchObject({ _tag: "Failure" });
  // Nor is what a failure quotes.
  fails = true;
  runs = "claude";
  expect(await ask("claude")).toMatchObject({ failure: { message: "Quoted mail" } });
  expect(await ask("claude", leaves)).toMatchObject({
    failure: { message: expect.stringContaining("another engine") },
  });
});
