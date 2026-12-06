import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import type { SubagentCall } from "../src/agent/protocol.ts";
import { MATTER_AGENT, outsideCaller } from "../src/quark-host/callers.ts";
import { MATTER_TOOL_DEFINITIONS } from "../src/quark-host/matter-tools.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { tempFolder } from "./temp-folder.ts";

const START = { engine: "codex", description: "Review", prompt: "Review it." };
const text = (result: CallToolResult) => (result.content[0] as { text: string }).text;

async function bench() {
  const heard: [ConversationAddress, SubagentCall][] = [];
  const tools = testTools(await tempFolder("subagent-tools"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      subagents: (to, call) => {
        heard.push([to, call]);
        return { text: `did ${call.tool}`, failed: false };
      },
    },
  });
  onTestFinished(() => tools.dispose());
  return { tools, heard };
}

test("an agent outside Matter starts none, said in words, and nothing is asked of a conversation", async () => {
  const { tools, heard } = await bench();
  for (const [name, input] of [
    [MATTER_TOOLS.subagentStart, START],
    [MATTER_TOOLS.subagentSend, { subagent: "a".repeat(32), message: "More." }],
    [MATTER_TOOLS.subagentStop, { subagent: "a".repeat(32) }],
    [MATTER_TOOLS.subagentAnswer, { question: "q1", answers: {} }],
    [MATTER_TOOLS.subagentRead, { subagent: "a".repeat(32) }],
    [MATTER_TOOLS.subagentWait, {}],
  ] as const) {
    const result = await tools.call(name, input, agentRequest(outsideCaller("s1")));
    expect(JSON.parse(text(result)), name).toMatchObject({
      ok: false,
      code: "SUBAGENT_NO_CONVERSATION",
    });
  }
  expect(heard).toEqual([]);
});

test("a start on another computer carries that computer as on named it, the input without on; one on none is refused, asking nothing", async () => {
  const heard: [ConversationAddress, SubagentCall][] = [];
  const mac = {
    id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
    name: "Mac",
    device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
  };
  const tools = testTools(await tempFolder("subagent-tools"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      subagents: (to, call) => {
        heard.push([to, call]);
        return { text: `did ${call.tool}`, failed: false };
      },
      elsewhere: {
        on: (on) =>
          on === "Mac" || on === mac.id
            ? Effect.succeed(mac)
            : on === "studio"
              ? Effect.succeed(undefined)
              : Effect.fail(matterFailureOf({ code: "COMPUTER_NOT_NAMED", message: `No ${on}` })),
        tool: (computer, call) => ({
          content: [
            { type: "text", text: `${computer} ran ${call.tool} ${JSON.stringify(call.input)}` },
          ],
        }),
      },
    },
  });
  onTestFinished(() => tools.dispose());
  const request = agentRequest(MATTER_AGENT);
  await tools.call(
    MATTER_TOOLS.subagentStart,
    { ...START, on: "Mac", folder: "/src/app" },
    request,
  );
  await tools.call(MATTER_TOOLS.subagentStart, { ...START, on: "studio" }, request);
  const none = await tools.call(MATTER_TOOLS.subagentStart, { ...START, on: "Tower" }, request);
  expect(JSON.parse(text(none))).toMatchObject({ ok: false, code: "COMPUTER_NOT_NAMED" });
  expect(heard).toEqual([
    [{ kind: "matter" }, { tool: "start", input: { ...START, folder: "/src/app" }, on: mac }],
    [{ kind: "matter" }, { tool: "start", input: START }],
  ]);
  // Its engines are read there, as its own agents read them.
  const engines = await tools.call(MATTER_TOOLS.engines, { on: mac.id, engine: "codex" }, request);
  expect(text(engines)).toBe(`${mac.id} ran matter_engines {"engine":"codex"}`);
});

test("a start's folder is an absolute path, refused in words where it isn't, and nothing is asked", async () => {
  const { tools, heard } = await bench();
  const refused = await tools.call(
    MATTER_TOOLS.subagentStart,
    { ...START, on: "Mac", folder: "src/app" },
    agentRequest(MATTER_AGENT),
  );
  expect(text(refused)).toContain("An absolute path on that computer, such as /src/app");
  // Its description says so before any call.
  const start = MATTER_TOOL_DEFINITIONS.find((tool) => tool.name === MATTER_TOOLS.subagentStart);
  expect(
    (start?.inputSchema.properties?.folder as { description?: string } | undefined)?.description,
  ).toContain("absolute");
  expect(heard).toEqual([]);
});
