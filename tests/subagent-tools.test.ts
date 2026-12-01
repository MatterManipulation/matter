import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import type { SubagentCall } from "../src/agent/protocol.ts";
import { MATTER_AGENT, outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import { MATTER_TOOL_DEFINITIONS } from "../src/quark-host/matter-tools.ts";
import { quarkGuide } from "../src/quark-host/quark-guide.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { tempFolder } from "./temp-folder.ts";

const TOOLS = [
  MATTER_TOOLS.subagentStart,
  MATTER_TOOLS.subagentSend,
  MATTER_TOOLS.subagentStop,
  MATTER_TOOLS.subagentAnswer,
  MATTER_TOOLS.subagentRead,
  MATTER_TOOLS.subagentWait,
];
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

test("six tools, each read-only so none asks; only the start is always loaded, and it takes no helper's ID", () => {
  const listed = MATTER_TOOL_DEFINITIONS.filter((tool) => TOOLS.includes(tool.name as never));
  expect(listed.map((tool) => tool.name)).toEqual(TOOLS);
  for (const tool of listed) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
  expect(
    listed.filter((tool) => tool._meta?.["anthropic/alwaysLoad"]).map((tool) => tool.name),
  ).toEqual([MATTER_TOOLS.subagentStart]);
  const start = listed.find((tool) => tool.name === MATTER_TOOLS.subagentStart);
  expect(Object.keys(start?.inputSchema.properties ?? {})).not.toContain("subagent");
  const send = listed.find((tool) => tool.name === MATTER_TOOLS.subagentSend);
  expect(Object.keys(send?.inputSchema.properties ?? {}).sort()).toEqual(["message", "subagent"]);
  const wait = listed.find((tool) => tool.name === MATTER_TOOLS.subagentWait);
  expect(Object.keys(wait?.inputSchema.properties ?? {}).sort()).toEqual(["seconds", "subagents"]);
});

test("each call goes to its caller's own conversation, with the call its engine named", async () => {
  const { tools, heard } = await bench();
  const life = quarkCaller({ installation: "inst", key: "thread" }, "r".repeat(32));
  const named = { engine: "claude" as const, call: "toolu_1" };
  expect(
    text(
      await tools.call(MATTER_TOOLS.subagentStart, START, {
        ...agentRequest(MATTER_AGENT),
        engineCall: named,
      }),
    ),
  ).toBe("did start");
  await tools.call(
    MATTER_TOOLS.subagentSend,
    { subagent: "a".repeat(32), message: "And its tests." },
    agentRequest(life),
  );
  expect(heard).toEqual([
    [{ kind: "matter" }, { tool: "start", input: START, call: named }],
    [
      { kind: "quark", installation: "inst", key: "thread", record: "r".repeat(32) },
      { tool: "send", input: { subagent: "a".repeat(32), message: "And its tests." } },
    ],
  ]);
});

test("a helper's call goes to its own conversation, where its own helpers answer it", async () => {
  const { tools, heard } = await bench();
  const helper = {
    kind: "helper" as const,
    parent: { kind: "matter" as const },
    helper: "b".repeat(32),
  };
  const result = await tools.call(
    MATTER_TOOLS.subagentStart,
    START,
    agentRequest({ kind: "agent", conversation: helper }),
  );
  expect(text(result)).toBe("did start");
  expect(heard).toEqual([[helper, { tool: "start", input: START }]]);
});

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

test("the guide says a helper on another computer lives there, its row here opens it there where the page reaches that computer, and its address is that computer's tree", () => {
  const agents = quarkGuide({ home: "/home" }).read("agents");
  expect(agents).toContain("one started on another computer (its on) lives on that computer");
  expect(agents).toContain("opens it there where the page reaches that computer");
  expect(agents).toContain("its address there that computer's tree");
  expect(agents).not.toContain("each's address has the first agent as parent");
});
