import { expect, onTestFinished, test } from "vitest";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import type { AgentEngineOptions } from "../src/sdk/agent-state.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { tempFolder } from "./temp-folder.ts";

/** A catalogue of `count` models, `default` among them, and an effort option. */
const catalogue = (prefix: string, count: number, first: string): AgentEngineOptions => ({
  options: [
    {
      id: "model",
      name: "Model",
      value: "default",
      default: first,
      values: Array.from({ length: count }, (_, i) => ({
        value: `${prefix}-${i + 1}`,
        name: i % 2 ? `${prefix.toUpperCase()} ${i + 1}` : `${prefix}-${i + 1}`,
      })),
    },
    {
      id: "effort",
      name: "Effort",
      value: "default",
      default: "high",
      values: ["low", "high"].map((value) => ({ value, name: value })),
    },
  ],
});

/** Main as the test plays it: Claude ready with its catalogue held, Codex
 * ready with none held yet, OpenCode not installed, or ready with `opencode`
 * held when given, and Pi signed out. */
async function tools(opencode?: AgentEngineOptions) {
  const home = await tempFolder("engine-list");
  const reads: string[] = [];
  const held: Record<string, AgentEngineOptions> = {
    claude: catalogue("sonnet", 12, "sonnet-5"),
    ...(opencode ? { opencode } : {}),
  };
  const read: Record<string, AgentEngineOptions> = { codex: catalogue("gpt", 60, "gpt-30") };
  const listed = testTools(home, {
    main: {
      engines: {
        known: () => [
          { id: "claude", name: "Claude Code", state: "ready" },
          { id: "codex", name: "Codex", state: "ready" },
          { id: "opencode", name: "OpenCode", state: opencode ? "ready" : "not installed" },
          { id: "pi", name: "Pi", state: "signed out" },
        ],
        held: (engine) => held[engine],
        read: (engine) => {
          reads.push(engine);
          const whole = read[engine] ?? held[engine];
          if (whole) held[engine] = whole;
          return whole;
        },
      },
    },
  });
  onTestFinished(() => listed.dispose());
  const call = async (args: object) => {
    const result = await listed.call("matter_engines", args, agentRequest(MATTER_AGENT));
    const text = (result.content[0] as { text: string }).text;
    return Object.assign(JSON.parse(text), { bytes: Buffer.byteLength(text) });
  };
  return { call, reads };
}

test("without an engine it lists each one's state and what Matter holds of it, starting none", async () => {
  const { call, reads } = await tools();
  const { engines, rest } = await call({});
  // A list cut says once how to see the rest (an agent took "more" for all there is).
  expect(rest).toBe("Name engine, with search or page, to see the rest.");
  expect(engines.map((each: { id: string; state: string }) => [each.id, each.state])).toEqual([
    ["claude", "ready"],
    ["codex", "ready"],
    ["opencode", "not installed"],
    ["pi", "signed out"],
  ]);
  const [claude, codex, opencode, pi] = engines;
  // A short list of models, the engine's default first, the rest counted.
  expect(claude.options[0]).toMatchObject({ id: "model", default: "sonnet-5", more: 4 });
  expect(claude.options[0].values).toHaveLength(8);
  expect(claude.options[0].values[0]).toEqual({ value: "sonnet-5" });
  expect(claude.options[0].values[1]).toEqual({ value: "sonnet-1" });
  expect(claude.options[0].values).toContainEqual({ value: "sonnet-2", name: "SONNET 2" });
  expect(claude.options[1]).toEqual({ id: "effort", default: "high", values: ["high", "low"] });
  // Nothing held: named on its own, it is read.
  expect(codex).toEqual({ id: "codex", name: "Codex", state: "ready", unread: true });
  expect(opencode).toEqual({
    id: "opencode",
    name: "OpenCode",
    state: "not installed",
  });
  expect(pi).toEqual({ id: "pi", name: "Pi", state: "signed out" });
  expect(reads).toEqual([]);
});

test("one engine is read whole, its models paged and found by a word", async () => {
  const { call, reads } = await tools();
  const first = await call({ engine: "codex" });
  expect(reads).toEqual(["codex"]);
  const models = first.options[0];
  expect(models.values).toHaveLength(25);
  expect(models.values[0]).toEqual({ value: "gpt-30", name: "GPT 30" });
  expect(models.more).toBe(35);
  expect(first.rest).toBe("Pass page 2, or search, to see the rest.");
  const last = await call({ engine: "codex", page: 3 });
  expect(last.options[0].values).toHaveLength(10);
  expect(last.options[0]).not.toHaveProperty("more");
  expect(last).not.toHaveProperty("rest");
  // Found by its ID or its name, in any case.
  const found = await call({ engine: "codex", search: "GPT 4" });
  expect(found.options[0].values.map((each: { value: string }) => each.value)).toEqual([
    "gpt-4",
    "gpt-40",
    "gpt-42",
    "gpt-44",
    "gpt-46",
    "gpt-48",
  ]);
  // Once read, the list of every engine shows it too.
  const { engines } = await call({});
  expect(engines[1].options[0].values).toHaveLength(8);
});

test("an engine is read by its title as by its ID", async () => {
  const { call } = await tools();
  expect(await call({ engine: "Codex" })).toMatchObject({ id: "codex", name: "Codex" });
});

test("an engine not ready is answered with its state, and one the person hasn't is refused", async () => {
  const { call, reads } = await tools();
  expect(await call({ engine: "pi" })).toEqual({
    id: "pi",
    name: "Pi",
    state: "signed out",
    bytes: expect.any(Number),
  });
  expect(await call({ engine: "cursor" })).toMatchObject({
    code: "UNKNOWN_ENGINE",
    message: "Matter has no engine cursor.",
  });
  expect(reads).toEqual([]);
});

test("every option's values are cut, searched and paged as models are, and an engine's options are counted past twelve, so no answer outgrows Matter's", async () => {
  // A select of 5,000 values, and fourteen options in all.
  const many: AgentEngineOptions = {
    options: [
      {
        id: "voice",
        name: "Voice",
        value: "default",
        default: "voice-17",
        values: Array.from({ length: 5_000 }, (_, i) => ({
          value: `voice-${i}`,
          name: `A long and descriptive voice name number ${i}`,
        })),
      },
      ...Array.from({ length: 13 }, (_, i) => ({
        id: `option-${i}`,
        name: `Option ${i}`,
        value: "default",
        values: [{ value: "on", name: "On" }],
      })),
    ],
  };
  const { call } = await tools(many);
  const overview = await call({});
  const listed = overview.engines[2];
  expect(listed.options).toHaveLength(12);
  expect(listed.moreOptions).toBe(2);
  expect(listed.options[0]).toMatchObject({ id: "voice", default: "voice-17", more: 4_992 });
  expect(listed.options[0].values).toHaveLength(8);
  expect(listed.options[0].values[0]).toBe("voice-17");
  const named = await call({ engine: "opencode", page: 200 });
  expect(named.options[0].values).toEqual(
    Array.from({ length: 25 }, (_, i) => `voice-${4_975 + i}`),
  );
  expect(named.options[0]).not.toHaveProperty("more");
  // Options past twelve no call reaches: no way to them is offered.
  expect(named).not.toHaveProperty("rest");
  const found = await call({ engine: "opencode", search: "number 4999" });
  expect(found.options[0].values).toEqual(["voice-4999"]);
  for (const answer of [overview, named, found]) expect(answer.bytes).toBeLessThan(8_000);
});
