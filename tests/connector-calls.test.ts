import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { connectorCalls } from "../src/agent/drivers/connector-calls.ts";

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
