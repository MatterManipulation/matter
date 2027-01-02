import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ENDPOINT_TOKEN,
  ENDPOINT_URL,
  gateAsk,
  PI_GATE_SOURCE,
} from "../src/agent/drivers/pi-gate.ts";
import { MATTER_BRIEF } from "../src/sdk/matter-instructions.ts";
import { ECHO_HEADER } from "../src/sdk/tool-names.ts";
import type { Item } from "./recorded-pi.ts";

export interface Tool {
  name: string;
  sourceInfo: { path: string };
  parameters?: Record<string, unknown>;
  namespace?: { name: string; aliases?: string[]; url?: string; instructions?: string };
}
type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

/** The gate as Pi loads it, its source as a module, into a Pi of the test's:
 * what it registers, and its `tool_call` handler, which asks `answer`. */
export async function loadGate(tools: Tool[], env: Record<string, string> = {}) {
  const folder = await mkdtemp(join(tmpdir(), "pi-gate-test-"));
  const file = join(folder, "matter-gate.mjs");
  await writeFile(file, PI_GATE_SOURCE);
  Object.assign(process.env, env);
  const gate = (await import(pathToFileURL(file).href)) as { default: (pi: unknown) => void };
  await rm(folder, { recursive: true, force: true });
  const handlers = new Map<string, Handler>();
  const servers: [string, { headers: Record<string, string> }][] = [];
  const commands: string[] = [];
  gate.default({
    registerMcpServer: (...server: (typeof servers)[number]) => servers.push(server),
    registerCommand: (name: string) => commands.push(name),
    getAllTools: () => tools,
    on: (event: string, handler: Handler) => handlers.set(event, handler),
  });
  const call = async (
    toolName: string,
    answer: () => Promise<string | undefined>,
    input: unknown = { command: "ls" },
  ) => {
    const titles: string[] = [];
    const result = await handlers.get("tool_call")?.(
      { toolCallId: "call_1", toolName, input },
      {
        signal: undefined,
        ui: {
          input: (title: string) => {
            titles.push(title);
            return answer();
          },
        },
      },
    );
    return { result, asked: titles.map(gateAsk) };
  };
  /** A run starts on `provider`'s model, whose sign-in Pi resolves as `auth`
   * does: what the gate tells Matter of it, and adds to Pi's system prompt. */
  const starts = async (provider: string, auth: () => Promise<unknown>) => {
    const told: string[] = [];
    const sections: Record<string, string> = {};
    await handlers.get("before_agent_start")?.(
      { systemPromptOptions: { sections } },
      {
        model: { provider, id: "a-model" },
        modelRegistry: { getProviderAuth: auth },
        ui: { notify: (message: string) => void told.push(message) },
      },
    );
    return { told, sections };
  };
  /** The namespace Pi gives the tools of the server the gate registered, with
   * the instructions Matter's endpoint answers the gate's word with. */
  const matterSpace = () => {
    const [name, config] = servers[0] ?? [];
    return {
      name: `mcp__${name}`,
      instructions: `${MATTER_BRIEF}\n\n${config?.headers[ECHO_HEADER.name]}`,
    };
  };
  return { servers, commands, call, starts, matterSpace };
}

/** Replay Pi's recorded dialogs through today's gate, with the schemas the
 * endpoint lists. Pi's getAllTools keeps those schemas beside its renamed
 * tools; the recording's original mcp identity says which definition it used. */
export async function gatedRecording(
  items: Item[],
  definitions: readonly { name: string; inputSchema: Record<string, unknown> }[],
): Promise<Item[]> {
  const tools: Tool[] = [];
  const gate = await loadGate(tools, {
    [ENDPOINT_URL]: "http://matter/",
    [ENDPOINT_TOKEN]: "t",
  });
  const namespace = gate.matterSpace();
  // The recordings are from a gate whose namespace was random. Bind every
  // occurrence to this one's, as recordedPi binds its gate file and root.
  const scoped: Item[] = JSON.parse(
    JSON.stringify(items).replace(/mcp__matter_[a-f0-9]{32}__/g, `${namespace.name}__`),
  );
  const result: Item[] = [];
  for (const item of scoped) {
    if (
      !("out" in item) ||
      item.out.type !== "extension_ui_request" ||
      item.out.method !== "input"
    ) {
      result.push(item);
      continue;
    }
    const recorded = gateAsk(item.out.title);
    const definition = definitions.find((tool) => tool.name === recorded?.mcp?.tool);
    if (!recorded || !definition) throw new Error("The recording's gate names no listed tool");
    tools.push({
      name: recorded.tool,
      parameters: definition.inputSchema,
      sourceInfo: { path: "builtin:mcp" },
      namespace,
    });
    const called = await gate.call(recorded.tool, async () => "allow", recorded.input);
    const ask = called.asked[0];
    if (!ask) throw new Error("The gate blocked the recorded tool");
    result.push({ out: { ...item.out, title: JSON.stringify({ ...ask, call: recorded.call }) } });
  }
  return result;
}
