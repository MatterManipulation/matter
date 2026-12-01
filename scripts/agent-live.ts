// Opt-in, never in CI: Matter and a quark agent together on each real engine.
// Plays main for the built agent process; agent-live-checks.ts owns the checks.
// Messages use the agent protocol so drift fails typecheck before a live run.
//
//   pnpm agent:live [claude|codex ...]
//   pnpm agent:live --turn claude|codex|opencode|pi
// --generate checks one tool-free JSON answer.
// --turn checks one answer and Stop; Codex keeps its default model, others use cheap models.
// MATTER_AGENT_LIVE_USAGE=1 skips the second turn and Stop for usage measurements.
//
// Uses the person's sign-in. Downloads and journals go in a temporary home,
// removed on exit; an existing MATTER_AGENT_LIVE_HOME is kept instead.
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { type EngineId, isEngineId } from "../src/agent/engines.ts";
import { descendantsOf, type ProcessIdentity } from "../src/agent/process-tree.ts";
import type { FromAgent, ToAgent } from "../src/agent/protocol.ts";
import { writeStored } from "../src/home/file.ts";
import { startTime } from "../src/home/processes.ts";
import { agentPreferencesSchema } from "../src/sdk/preferences-schema.ts";
import {
  APP_DOCUMENT,
  APP_RESOURCE,
  type Check,
  LiveAgent,
  OUTSIDE_SERVER,
} from "./agent-live-checks.ts";
import { LiveTurn } from "./agent-live-turn.ts";

const entry = "dist/agent/agent-process.mjs";
if (!existsSync(entry)) {
  console.error(`${entry} is missing: run pnpm build first.`);
  process.exit(1);
}
// `--apps` checks MCP Apps alone, after the handshake and the probe, and
// `--subagents` a subagent on the other engine alone.
const generateOnly = process.argv.includes("--generate");
const turnOnly = process.argv.includes("--turn");
const only = (["apps", "subagents"] as const).find((part) => process.argv.includes(`--${part}`));
const flags = process.argv.slice(2).filter((argument) => argument.startsWith("--"));
const unknownFlags = flags.filter(
  (flag) =>
    flag !== "--apps" && flag !== "--subagents" && flag !== "--turn" && flag !== "--generate",
);
if (unknownFlags.length || flags.length > 1) {
  console.error(
    `Pass at most one of --apps, --subagents, --turn and --generate, not ${flags.join(" ")}.`,
  );
  process.exit(1);
}
const asked = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
// Engine switches preserve the conversation, including stopped work. Each
// focused probe needs a fresh home so another engine's work cannot answer it.
if ((turnOnly || generateOnly) && asked.length !== 1) {
  console.error("Pass exactly one engine with --turn or --generate; run each engine separately.");
  process.exit(1);
}
const unknown = asked.filter((name) =>
  turnOnly || generateOnly ? !isEngineId(name) : name !== "claude" && name !== "codex",
);
if (unknown.length) {
  console.error(`No engine is named ${unknown.join(", ")}: choose from claude, codex.`);
  process.exit(1);
}
const engines: EngineId[] = asked.length ? asked.filter(isEngineId) : ["claude", "codex"];
const configuredHome = process.env.MATTER_AGENT_LIVE_HOME;
const keepHome = configuredHome !== undefined && existsSync(configuredHome);
const home = configuredHome ?? mkdtempSync(join(tmpdir(), "matter-agent-live-"));
mkdirSync(home, { recursive: true, mode: 0o700 });

// Each identity hears its own unguessable answer on the same endpoint.
const probes = new Map<string, { word: string; folders: unknown[] }>();
const probeFor = () => {
  const token = randomBytes(16).toString("hex");
  const probe: { word: string; folders: unknown[] } = {
    word: `probe-${randomUUID()}`,
    folders: [],
  };
  probes.set(`Bearer ${token}`, probe);
  return { token, ...probe };
};
const matter = probeFor();
const mcp = createServer(async (request, response) => {
  const probe = probes.get(request.headers.authorization ?? "");
  if (!probe) return response.writeHead(403).end();
  // Clients also open a stream (GET) or end a session (DELETE): nothing to serve there.
  if (request.method !== "POST") return response.writeHead(405).end();
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const server = new Server(
    { name: "matter", version: "0.1.0" },
    { capabilities: { tools: {}, resources: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "matter_live_probe",
        description: "Returns the probe word, or waits for cancellation when hold is true.",
        inputSchema: {
          type: "object",
          properties: { folder: { type: "string" }, hold: { type: "boolean" } },
        },
      },
      // An MCP App: a tool that shows it, and a tool only its app calls.
      {
        name: "matter_live_app",
        description: "Shows the probe's app and returns the probe word.",
        inputSchema: { type: "object", properties: {} },
        _meta: { ui: { resourceUri: APP_RESOURCE } },
      },
      {
        name: "matter_live_app_tick",
        description: "The probe app's own tool.",
        inputSchema: { type: "object", properties: {} },
        _meta: { ui: { visibility: ["app"] } },
      },
    ],
  }));
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ uri: APP_RESOURCE, name: "probe-app", mimeType: "text/html;profile=mcp-app" }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (read) => {
    if (read.params.uri !== APP_RESOURCE) throw new Error("No such resource");
    return {
      contents: [
        {
          uri: APP_RESOURCE,
          mimeType: "text/html;profile=mcp-app",
          text: APP_DOCUMENT,
          _meta: { ui: { csp: { connectDomains: ["https://example.com"] } } },
        },
      ],
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (call, { signal }) => {
    if (call.params.name === "matter_live_app")
      return {
        content: [{ type: "text", text: probe.word }],
        structuredContent: { word: probe.word },
      };
    if (call.params.name === "matter_live_app_tick")
      return {
        content: [{ type: "text", text: `tick ${probe.word}` }],
        structuredContent: { ticked: probe.word },
      };
    probe.folders.push(call.params.arguments?.folder);
    if (call.params.arguments?.hold === true) {
      await new Promise<void>((resolve) => {
        response.once("close", resolve);
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    return { content: [{ type: "text", text: probe.word }] };
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  await transport.handleRequest(request, response, JSON.parse(Buffer.concat(chunks).toString()));
});
await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

const child = fork(entry, [], {
  stdio: ["ignore", "inherit", "inherit", "ipc"],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  serialization: "json",
});
const turn = new LiveTurn((message) => child.send(message));
const identities = new Map<number, ProcessIdentity>();
const agent = new LiveAgent((message) => child.send(message), undefined, only);
const exited = new Promise<void>((resolve) =>
  child.once("exit", () => {
    agent.fail(new Error("The agent process exited"));
    turn.fail(new Error("The agent process exited"));
    resolve();
  }),
);
child.on("error", (error) => {
  agent.fail(error);
  turn.fail(error);
});
child.on("message", (message: FromAgent) => {
  switch (message.type) {
    // As main does: once the agent has ended its engines, it is let go and exits.
    case "quit-done":
      child.disconnect();
      break;
    case "log":
      console.error(`log: ${message.text}${message.detail ? `\n${message.detail}` : ""}`);
      break;
    case "failed": {
      const { message: why, report } = message.problem;
      const said = report ? `${why}: ${report}` : why;
      console.error(`The agent couldn't start: ${said}`);
      agent.fail(new Error(said));
      turn.fail(new Error(said));
      break;
    }
    case "crashed":
      console.error(`The agent crashed: ${message.stack ?? message.error}`);
      agent.fail(new Error(message.stack ?? message.error));
      turn.fail(new Error(message.stack ?? message.error));
      break;
    // What the checks read.
    case "view":
    case "matter-change":
      break;
    // Main's process registry: nothing outlives this check's own run to record.
    case "owned":
      identities.set(message.identity.pid, message.identity);
      break;
    case "released":
    case "reported":
      break;
    // No quark runs in these checks: a session gets no quark's skills.
    case "quark-skills":
      child.send({ type: "quark-skills", id: message.id, folders: [] } satisfies ToAgent);
      break;
    // The probe stands for Matter's endpoint and marks no tool as only reading.
    case "tool-reads":
      child.send({ type: "tool-reads", id: message.id, tools: [], asking: [] } satisfies ToAgent);
      break;
    // A helper here calls the probe with a token of its own, as main would issue it.
    case "helper-token":
      child.send({
        type: "helper-token",
        id: message.id,
        token: `helper-${message.helper.helper}`,
      } satisfies ToAgent);
      break;
    // No quark runs in these checks: no call has a line.
    case "describe-call":
      child.send({ type: "describe-call", id: message.id } satisfies ToAgent);
      break;
    // Correlated replies and journal news, read by the quark checks.
    case "quark-agent-done":
    case "quark-agent-change":
    case "quark-agent-reported":
      break;
    // No other computer is added in these checks.
    case "computer-ask":
      child.send({
        type: "computer-asked",
        id: message.id,
        reply: { ok: false, problem: { message: "No other computer in these checks" } },
      } satisfies ToAgent);
      break;
    // No quark gives a worktree in these checks.
    case "copy-ask":
      child.send({
        type: "copy-asked",
        id: message.id,
        reply: { ok: false, problem: { message: "No worktrees in these checks" } },
      } satisfies ToAgent);
      break;
    case "copy-ask-cancel":
    case "computer-ask-cancel":
    case "helpers-elsewhere":
      break;
    // No carrier from another computer reaches these checks: no port is held.
    case "listening":
      break;
    // No side question is made in these checks, nor a usage limit reached.
    case "own-change":
    case "limited":
    case "linked-changed":
    case "linked-paired":
      break;
    default:
      // Every message has a case: one added without one doesn't compile.
      message satisfies never;
  }
  agent.receive(message);
  turn.receive(message);
});
// The probe as another MCP server of Matter's agent's folder, where Claude
// Code reads a project's servers, with its own token on the same endpoint.
const outside = probeFor();
const workshop = join(home, "workshop");
mkdirSync(join(workshop, ".claude"), { recursive: true });
writeFileSync(
  join(workshop, ".mcp.json"),
  JSON.stringify({
    mcpServers: {
      [OUTSIDE_SERVER]: {
        type: "http",
        url,
        headers: { Authorization: `Bearer ${outside.token}` },
      },
    },
  }),
);
writeFileSync(
  join(workshop, ".claude", "settings.local.json"),
  JSON.stringify({ enableAllProjectMcpServers: true }),
);
// Matter's agent's own token for Matter's endpoint, here the one this stub checks.
agent.send({ type: "start", home, mcp: { url, token: matter.token }, person: {} });

const results: Check[] = [];
const surviving: number[] = [];
try {
  for (const engine of engines) {
    if (generateOnly) {
      // The script's home is its own, and nothing else writes its preferences.
      await turn.generate(engine, (model) =>
        Effect.runPromise(
          writeStored(
            join(home, "agent-preferences.json"),
            agentPreferencesSchema,
            model === undefined ? {} : { quickAnswers: { engine, model } },
          ),
        ),
      );
      continue;
    }
    if (turnOnly) {
      await turn.run(engine, process.env.MATTER_AGENT_LIVE_USAGE !== "1");
      continue;
    }
    if (engine !== "claude" && engine !== "codex") throw new Error("Use --turn for this engine");
    const quark = probeFor();
    const folder = realpathSync(mkdtempSync(join(home, `quark-${engine}-`)));
    await agent.checkEngine(
      engine,
      matter.word,
      {
        ...quark,
        folder,
        calledFromFolder: () => quark.folders.includes(folder),
      },
      (check) => {
        results.push(check);
        const { ok, name, detail } = check;
        console.log(`${ok ? "PASS" : "FAIL"} ${engine} ${name}${detail ? `: ${detail}` : ""}`);
      },
    );
  }
} finally {
  for (const identity of [...identities.values()])
    for (const descendant of await descendantsOf(identity))
      identities.set(descendant.pid, descendant);
  if (child.connected) agent.send({ type: "quit" });
  await exited;
  mcp.closeAllConnections();
  await new Promise<void>((resolve) => mcp.close(() => resolve()));
  for (const identity of identities.values()) {
    if ((await startTime(identity.pid)) === identity.started) surviving.push(identity.pid);
  }
  console.log(
    `${surviving.length ? "FAIL" : "PASS"} closed process tree: ${[...identities.keys()].join(", ")}`,
  );
  if (!keepHome) rmSync(home, { recursive: true, force: true });
}
if (surviving.length) throw new Error(`Processes survived close: ${surviving.join(", ")}`);
const failed = results.filter((result) => !result.ok);
console.log(failed.length ? `${failed.length} failed` : "all passed");
process.exit(failed.length ? 1 : 0);
