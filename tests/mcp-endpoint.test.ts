import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
} from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { it } from "@effect/vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { afterEach, expect } from "vitest";
import type { UnderCall } from "../src/agent/protocol.ts";
import { endpointCredentials, endpointToken, saveEndpoint } from "../src/home/mcp.ts";
import { processRecords } from "../src/home/processes.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { contextBytes, jsonBytes, tooLarge } from "../src/quark-host/answer-size.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { taskReport } from "../src/quark-host/task-report.ts";
import type { Task } from "../src/quark-host/tasks.ts";
import { beginSession, endSession, postToMatter, relay } from "../src/sdk/build/mcp-bridge.ts";
import { validateToolSchema } from "../src/sdk/build/validate-tool-json-schema.ts";
import { inputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";
import { cardShowing } from "../src/sdk/cards.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { MATTER_INSTRUCTIONS } from "../src/sdk/matter-instructions.ts";
import { MATTER_TOOL_NAMES, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { codedFailureIn, failureContent } from "../src/sdk/mcp-results.ts";
import { type AnyMethodRef, SERVICE } from "../src/sdk/service.ts";
import { OWN_TOOLS_HEADER, TOOL_NAME_HEADER, TOOL_NAME_META } from "../src/sdk/tool-names.ts";
import { fixture, sourceMcpTools } from "./fixture.ts";
import { loadInstalledQuarks } from "./home.ts";
import { installHomeLaunchers } from "./home-launchers.ts";
import type { Supervisor, SupervisorOptions } from "./host-fixture.ts";
import { launch, testSupervisor } from "./host-fixture.ts";
import type { TestPorts } from "./host-ports.ts";
import { outsideSession } from "./outside-session.ts";
import { callNowOn } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function root() {
  const folder = await tempFolder("endpoint");
  return folder;
}

/** Matter's main process on `home`, and its MCP endpoint as an agent reaches it. */
async function matter(
  installed: InstalledQuark[],
  home: string,
  options: Partial<Omit<SupervisorOptions, "ports">> & TestPorts = {},
  /** Whether to wait for every quark to start. */
  started = true,
) {
  const supervisor = testSupervisor(installed, {
    ...options,
    launch,
    home,
    processes: processRecords(home),
  });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  if (started) await untilHost(supervisor, "ready");
  const config = join(home, "mcp.json");
  // This Matter's endpoint writes it before it answers where it listens.
  await supervisor.mcpEndpoint();
  const { url } = JSON.parse(await readFile(config, "utf8"));
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  let session: Promise<Record<string, string>> | undefined;
  const sessionOf = () => {
    session ??= outsideSession(url, token);
    return session;
  };
  const post = async (
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ) =>
    fetch(url, {
      method: "POST",
      signal,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        // Every request but an initialize comes in this client's session.
        ...(method === "initialize" ? {} : await sessionOf()),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const rpc = async (method: string, params?: unknown, headers?: Record<string, string>) => {
    const response = await post(method, params, undefined, headers);
    expect(response.status).toBe(200);
    return (await response.json()).result;
  };
  /** A quark's tool, called as the endpoint lists it and through
   * matter_quark_call by the quark's own name for it. */
  const both = (name: string, input: Record<string, unknown> = {}) =>
    Promise.all([
      rpc("tools/call", { name: `matter_fixture_${name}`, arguments: input }),
      rpc("tools/call", {
        name: MATTER_TOOLS.quarkCall,
        // As an agent names it: what follows the quark's prefix in the tool's name.
        arguments: { quark: "fixture", operation: name, input },
      }),
    ]);
  const untilCalls = (waiting: number, cancellations: number) =>
    callNowOn(supervisor, "fixture", crypto.randomUUID(), {
      service: "fixture.workspace",
      member: "awaitCalls",
      input: { waiting, cancellations },
    });
  /** An MCP client on the endpoint, as an outside agent's is. */
  const client = async () => {
    const agent = new Client({ name: "agent", version: "1" });
    await agent.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    cleanups.push(() => agent.close());
    return agent;
  };
  /** A session's stream, as an MCP client opens it once connected: the
   * messages Matter sends on it, as they come, and whether Matter ended it. */
  const listen = async (session?: Record<string, string>) => {
    const stop = new AbortController();
    cleanups.push(async () => stop.abort());
    const response = await fetch(url, {
      signal: stop.signal,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "text/event-stream",
        ...(session ?? (await sessionOf())),
      },
    });
    const stream = { status: response.status, heard: [] as unknown[], ended: false };
    const events = new EventEmitter();
    void (async () => {
      let unread = "";
      for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) {
        unread += chunk;
        for (let end = unread.indexOf("\n\n"); end >= 0; end = unread.indexOf("\n\n")) {
          const data = unread.slice(0, end).match(/^data: (.*)$/m)?.[1];
          unread = unread.slice(end + 2);
          if (data) stream.heard.push(JSON.parse(data));
          events.emit("heard");
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        stream.ended = true;
        events.emit("heard");
      });
    return {
      stream,
      /** Until it has heard `count` messages, or ended. */
      until: (count: number) =>
        untilEvent(events, "heard", () => stream.heard.length >= count || stream.ended),
      /** Until Matter ended it. */
      ended: () => untilEvent(events, "heard", () => stream.ended),
    };
  };
  /** A new outside session's header, as another client's `initialize` makes it. */
  const newSession = () => outsideSession(url, token);
  /** Ends the outside session `of`, as its client leaving does. */
  const leave = (of: Record<string, string>) =>
    fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${token}`, ...of } });
  return {
    supervisor,
    config,
    url,
    post,
    rpc,
    both,
    untilCalls,
    client,
    listen,
    newSession,
    leave,
  };
}
const data = (result: unknown) =>
  JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "");

it.live(
  "every advertised Matter, starter and fixture tool schema compiles as 2020-12, including a non-empty array",
  () =>
    Effect.promise(async () => {
      const tools = (await sourceMcpTools()) as Tool[];
      // Read every fixture service, including Tally's service declared in its entry.
      const modules = import.meta.glob<Record<string, unknown>>(
        ["./fixtures/**/src/service.ts", "./fixtures/effect-sdk/tally/src/index.ts"],
        { eager: true },
      );
      for (const [file, exports] of Object.entries(modules))
        for (const service of Object.values(exports)) {
          if (!service || typeof service !== "object" || !(SERVICE in service)) continue;
          const members = (service[SERVICE] as { members: Record<string, unknown> }).members;
          for (const member of Object.keys(members)) {
            const ref = (service as Record<string, AnyMethodRef>)[member];
            if (ref?.kind !== "method" || !ref.spec.tool) continue;
            tools.push({
              name: `matter_fixture_schema_${tools.length}`,
              title: ref.spec.tool.title,
              description: ref.spec.tool.description,
              inputSchema: inputJsonSchema(
                ref.input,
                Object.keys(ref.spec.input ?? {}).length,
                `${file}:${member}`,
              ) as Tool["inputSchema"],
            });
          }
        }
      const collect: Tool = {
        ...tools[0],
        name: "matter_fixture_collect",
        inputSchema: inputJsonSchema(
          Schema.Struct({ files: Schema.NonEmptyArray(Schema.String) }),
          1,
          "collect",
        ) as Tool["inputSchema"],
      };
      const { home, installed } = await fixture(await root(), {
        operationDefinitions: [...tools, collect],
      });
      const { rpc } = await matter(installed, home);
      const { tools: listed } = (await rpc("tools/list")) as { tools: Tool[] };
      expect(listed.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          ...Object.values(MATTER_TOOLS),
          ...tools.map(({ name }) => name),
          collect.name,
        ]),
      );
      const ajv = new Ajv2020({ strict: false, addUsedSchema: false });
      for (const tool of listed) {
        expect(validateToolSchema(tool.inputSchema, "input"), tool.name).toBeUndefined();
        // Matter can answer in a quark's place, so it advertises no output schema.
        expect(tool.outputSchema).toBeUndefined();
        const { $schema: _dialect, ...schema } = tool.inputSchema;
        expect(ajv.validateSchema(schema), `${tool.name}: ${ajv.errorsText()}`).toBe(true);
        expect(() => ajv.compile(schema), tool.name).not.toThrow();
      }
      const schema = listed.find(({ name }) => name === collect.name)?.inputSchema;
      expect(schema).toBeDefined();
      const validate = ajv.compile(schema ?? {});
      expect(validate({ files: ["note.txt", "next.txt"] })).toBe(true);
      expect(validate({ files: [] })).toBe(false);
      expect(validate({ files: ["note.txt", 1] })).toBe(false);
    }),
);

it.live(
  "exact tool identities are requested per listing; ordinary catalogs and operation results keep their bytes",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const { rpc } = await matter(installed, home);
      const headers = { [TOOL_NAME_HEADER.name]: TOOL_NAME_HEADER.value };
      const ordinary = await rpc("tools/list");
      expect(ordinary.tools.length).toBeGreaterThan(1);
      expect(ordinary.tools.every((tool: Tool) => !(TOOL_NAME_META in tool.inputSchema))).toBe(
        true,
      );
      const requested = await rpc("tools/list", {}, headers);
      for (const tool of requested.tools as Tool[])
        expect(tool.inputSchema[TOOL_NAME_META]).toBe(tool.name);
      const unstamped = (tool: Tool): Tool => {
        const { [TOOL_NAME_META]: _identity, ...inputSchema } = tool.inputSchema;
        return { ...tool, inputSchema };
      };
      expect(JSON.stringify({ tools: requested.tools.map(unstamped) })).toBe(
        JSON.stringify(ordinary),
      );
      // Reuse the MCP session: the choice belongs to this HTTP request alone.
      expect(JSON.stringify(await rpc("tools/list"))).toBe(JSON.stringify(ordinary));
      expect(JSON.stringify(await rpc("tools/list", {}, { [TOOL_NAME_HEADER.name]: "2" }))).toBe(
        JSON.stringify(ordinary),
      );
      const operations = (headers?: Record<string, string>, operation?: string) =>
        rpc(
          "tools/call",
          {
            name: MATTER_TOOLS.quarkOperations,
            arguments: { quark: "fixture", ...(operation ? { operation } : {}) },
          },
          headers,
        ).then(data);
      const plain = await operations();
      expect(plain.operations[0].inputSchema).not.toHaveProperty(TOOL_NAME_META);
      const annotated = await operations(headers);
      expect(annotated.operations[0].inputSchema[TOOL_NAME_META]).toBe("matter_fixture_get");
      expect(JSON.stringify({ operations: annotated.operations.map(unstamped) })).toBe(
        JSON.stringify(plain),
      );
      expect(await operations(headers, "get")).toEqual(annotated);
      expect(JSON.stringify(await operations())).toBe(JSON.stringify(plain));
      // Asking for a representation cannot make an unserved operation callable.
      const unknown = { name: "matter_not_served", arguments: {} };
      expect(await rpc("tools/call", unknown, headers)).toEqual(await rpc("tools/call", unknown));
      console.info("MCP representation bytes", {
        ordinary: Buffer.byteLength(JSON.stringify(ordinary)),
        requested: Buffer.byteLength(JSON.stringify(requested)),
        operations: Buffer.byteLength(JSON.stringify(plain)),
        requestedOperations: Buffer.byteLength(JSON.stringify(annotated)),
      });
    }),
);

it.live(
  "an engine that keeps only what fits lists Matter's own tools, and reaches a quark's by matter_quark_call",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const { rpc } = await matter(installed, home);
      const own = { [OWN_TOOLS_HEADER.name]: OWN_TOOLS_HEADER.value };
      const names = async (headers?: Record<string, string>) =>
        (await rpc("tools/list", {}, headers)).tools.map((tool: { name: string }) => tool.name);
      expect(await names()).toContain("matter_fixture_get");
      expect((await names(own)).sort()).toEqual([...MATTER_TOOL_NAMES].sort());
      const operations = await rpc(
        "tools/call",
        { name: MATTER_TOOLS.quarkOperations, arguments: { quark: "fixture" } },
        own,
      );
      expect(
        data(operations).operations.map((operation: { name: string }) => operation.name),
      ).toContain("get");
      const call = await rpc(
        "tools/call",
        { name: MATTER_TOOLS.quarkCall, arguments: { quark: "fixture", operation: "get" } },
        own,
      );
      expect(call.isError).toBeFalsy();
    }),
);

it.live(
  "while the quarks start again, the endpoint keeps its port, serves Matter's own tools, keeps the quarks' listed and says they are starting",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const { supervisor, config, rpc } = await matter(installed, home);
      const written = await readFile(config, "utf8");
      const names = async () =>
        (await rpc("tools/list")).tools.map((tool: { name: string }) => tool.name);
      expect(await names()).toContain("matter_fixture_get");
      await supervisor.stop();
      const between = await names();
      expect(between).toContain(MATTER_TOOLS.windows);
      // A session that starts now still has them, for when they run again.
      expect(between).toContain("matter_fixture_get");
      const call = await rpc("tools/call", {
        name: MATTER_TOOLS.quarkCall,
        arguments: { quark: "fixture", operation: "get" },
      });
      expect(data(call)).toMatchObject({ ok: false, code: "QUARKS_STARTING" });
      supervisor.start();
      await untilHost(supervisor, "ready");
      expect(await names()).toContain("matter_fixture_get");
      expect(await readFile(config, "utf8")).toBe(written);
    }),
);

it.live(
  "a quark that is still starting has its tools listed, and a call to one says it is starting",
  () =>
    Effect.promise(async () => {
      // Its start waits until the test lets it go.
      const { home, installed } = await fixture(await root(), { activation: "gated" });
      const { supervisor, rpc } = await matter(installed, home, {}, false);
      await untilState(supervisor, () =>
        supervisor.state.quarks.some(
          (quark) => quark.manifest.id === "fixture" && quark.status === "starting",
        ),
      );
      const names = async () =>
        (await rpc("tools/list")).tools.map((tool: { name: string }) => tool.name);
      // An agent whose session starts now has its tools, for when it is ready.
      expect(await names()).toContain("matter_fixture_get");
      expect(
        data(await rpc("tools/call", { name: "matter_fixture_get", arguments: {} })),
      ).toMatchObject({ ok: false, code: "QUARKS_STARTING", guidance: expect.any(String) });
      const folder = quarkDataDir(home, "fixture");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "release"), "");
      await untilHost(supervisor, "ready");
      expect(
        (await rpc("tools/call", { name: "matter_fixture_get", arguments: {} })).isError,
      ).toBeFalsy();
    }),
);

const LIST_CHANGED = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };

it.live(
  "a session's stream hears each time the tools it lists move, and never a start again on the same tools",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const { supervisor, rpc, listen, newSession, leave } = await matter(installed, home);
      const [quark] = installed;
      if (!quark) throw new Error("No fixture installed");
      const run = () => supervisor.state.quarks.find((each) => each.manifest.id === "fixture");
      const names = async () =>
        (await rpc("tools/list")).tools.map((tool: { name: string }) => tool.name);
      const mine = await newSession();
      const first = await listen(mine);
      expect(first.stream.status).toBe(200);
      // `initialize` says the list can move, as MCP has a server say it.
      const hello = await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      expect(hello.capabilities.tools).toEqual({ listChanged: true });

      // Built again with the same tools, as `matter-quark dev` does on each save: nothing moved.
      const before = run()?.run;
      await supervisor.apply([{ ...quark, revision: "rebuilt" }]);
      await untilState(supervisor, () => run()?.status === "ready" && run()?.run !== before);

      // A tool's description changes.
      const [get, ...others] = quark.manifest.operations;
      if (!get) throw new Error("The fixture has no operation");
      const described = {
        ...quark,
        revision: "described",
        manifest: {
          ...quark.manifest,
          operations: [
            { ...get, description: "Reads the fixture's value, described anew." },
            ...others,
          ],
        },
      };
      await supervisor.apply([described]);
      await first.until(1);
      // Turned off: its tools leave the list.
      await supervisor.apply([{ ...described, enabled: false }]);
      await first.until(2);
      expect(await names()).not.toContain("matter_fixture_get");
      // A session that still holds its name hears plainly that it is off.
      expect(
        data(await rpc("tools/call", { name: "matter_fixture_get", arguments: {} })),
      ).toMatchObject({ ok: false, code: "QUARK_NOT_RUNNING", message: "Fixture is turned off." });
      // A session that opens now hears only what moves from now.
      const later = await listen(await newSession());
      await supervisor.apply([described]);
      await Promise.all([first.until(3), later.until(1)]);
      expect(await names()).toContain("matter_fixture_get");

      // Its client leaving ends its stream, with everything it heard.
      expect((await leave(mine)).status).toBe(200);
      await first.ended();
      expect(first.stream.heard).toEqual([LIST_CHANGED, LIST_CHANGED, LIST_CHANGED]);
      expect(later.stream.heard).toEqual([LIST_CHANGED]);
      // A session Matter doesn't have gets no stream: its client connects again.
      expect((await listen(mine)).stream.status).toBe(404);
    }),
);

/** A free port below the range the system hands out for port 0, so no other
 * test's server takes it in the moment between two Matters. */
async function quietPort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
}

it.live(
  "the next Matter on a home takes the port its endpoint had, or another while that one is taken",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      // As an earlier Matter on this home left it.
      const port = await quietPort();
      await writeFile(
        join(home, "mcp.json"),
        JSON.stringify({ url: `http://127.0.0.1:${port}/mcp` }),
      );
      const first = await matter(installed, home);
      expect(Number(new URL(first.url).port)).toBe(port);
      await first.supervisor.close();
      const second = await matter(installed, home);
      expect(second.url).toBe(first.url);
      await second.supervisor.close();
      // Another program holds the port now.
      const holder = createServer();
      await new Promise<void>((resolve) =>
        holder.listen(Number(new URL(first.url).port), "127.0.0.1", resolve),
      );
      cleanups.push(() => new Promise((resolve) => holder.close(resolve)));
      const third = await matter(installed, home);
      expect(third.url).not.toBe(first.url);
      expect(JSON.parse(await readFile(third.config, "utf8")).url).toBe(third.url);
      expect((await third.post("tools/list")).status).toBe(200);
    }),
);

it.live(
  "matter mcp relays an outside agent to the Matter running on its home, wherever it listens",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const input = new PassThrough();
      const output = new PassThrough();
      const answers: { id?: unknown; result?: { tools?: unknown[] }; error?: { code: number } }[] =
        [];
      const received = new EventEmitter();
      createInterface({ input: output }).on("line", (line) => {
        answers.push(JSON.parse(line));
        received.emit("line");
      });
      const relayed = Effect.runPromise(relay(home, input, output, new PassThrough()));
      /** Sends `message` and gives its answer: a notification may come between. */
      const send = async (message: { id: number; method: string; params?: unknown }) => {
        input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        const answer = () => answers.find((each) => each.id === message.id);
        await untilEvent(received, "line", () => answer() !== undefined);
        return answer();
      };
      // Nothing listens yet: a request is answered, never left waiting.
      expect(await send({ id: 1, method: "tools/list" })).toMatchObject({
        id: 1,
        error: { code: -32000 },
      });

      const first = await matter(installed, home);
      expect(
        await send({
          id: 2,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        }),
      ).toMatchObject({ id: 2, result: { protocolVersion: expect.any(String) } });
      // A notification wants no answer: the next line answers the next request.
      input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const listed = await send({ id: 3, method: "tools/list" });
      expect(listed?.result?.tools?.length).toBeGreaterThan(0);

      // Matter starts again on another port, with the relay still running.
      const port = Number(new URL(first.url).port);
      await first.supervisor.close();
      const holder = createServer();
      await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", resolve));
      cleanups.push(() => new Promise((resolve) => holder.close(resolve)));
      const second = await matter(installed, home);
      expect(second.url).not.toBe(first.url);
      expect(await send({ id: 4, method: "tools/list" })).toMatchObject({
        id: 4,
        result: { tools: expect.any(Array) },
      });

      input.end();
      await relayed;
    }),
);

it.live(
  "matter mcp carries to its client what Matter tells its session unasked, in every session it opens",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const [quark] = installed;
      if (!quark) throw new Error("No fixture installed");
      const { supervisor } = await matter(installed, home);
      const input = new PassThrough();
      const output = new PassThrough();
      const lines: { id?: unknown; method?: string }[] = [];
      const received = new EventEmitter();
      createInterface({ input: output }).on("line", (line) => {
        lines.push(JSON.parse(line));
        received.emit("line");
      });
      const relayed = Effect.runPromise(relay(home, input, output, new PassThrough()));
      const heard = () => lines.filter((line) => line.method === LIST_CHANGED.method).length;
      const send = async (message: object) => {
        const before = lines.length;
        input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        await untilEvent(received, "line", () => lines.length > before);
      };
      await send({
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      });
      // Its stream opened before the client heard it was connected.
      await supervisor.apply([{ ...quark, enabled: false }]);
      await untilEvent(received, "line", () => heard() === 1);
      expect(lines.at(-1)).toEqual(LIST_CHANGED);

      // Matter starts again and forgets the session: the relay connects
      // again on the next message, whatever it is, and its client lists
      // again, since the new Matter may run other tools.
      await supervisor.close();
      const second = await matter(installed, home);
      await send({ id: 2, method: "ping" });
      await untilEvent(received, "line", () => heard() === 2);
      // And it listens in its new session.
      await second.supervisor.apply([{ ...quark, enabled: false }]);
      await untilEvent(received, "line", () => heard() === 3);
      input.end();
      await relayed;
    }),
);

it.live("a Matter that is quitting opens no endpoint: nothing would close it", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root());
    const supervisor = testSupervisor(installed, { launch, home, processes: processRecords(home) });
    const { url } = await supervisor.mcpEndpoint();
    await supervisor.close();
    // An agent still starting as Matter quits asks for it again.
    await expect(supervisor.mcpEndpoint()).rejects.toMatchObject({ code: "MATTER_QUITTING" });
    await expect(fetch(url)).rejects.toThrow();
  }),
);

it.live("an endpoint record Matter can't read stops its endpoint, and stays as it was", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root());
    const config = join(home, "mcp.json");
    await writeFile(config, "{ not json");
    const supervisor = testSupervisor(installed, { launch, home, processes: processRecords(home) });
    cleanups.push(() => supervisor.close());
    await expect(supervisor.mcpEndpoint()).rejects.toMatchObject({ code: "HOME_FILE_UNREADABLE" });
    expect(await readFile(config, "utf8")).toBe("{ not json");
    // One it can't open at all is no different.
    await rm(config);
    await mkdir(config);
    await expect(supervisor.mcpEndpoint()).rejects.toMatchObject({ code: "HOME_FILE_UNREADABLE" });
  }),
);

it.live(
  "an endpoint that couldn't start keeps Matter marked as failed at the next quark change, until a restart works",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const config = join(home, "mcp.json");
      await writeFile(config, "{ not json");
      const supervisor = testSupervisor(installed, {
        launch,
        home,
        processes: processRecords(home),
      });
      cleanups.push(() => supervisor.close());
      const states: string[] = [];
      supervisor.subscribe((state) => states.push(state.hostStatus));
      supervisor.start();
      await untilHost(supervisor, "failed");
      const why = supervisor.state.hostError;
      expect(why).toEqual(expect.any(String));
      // The host publishes this change as ready, knowing nothing of the endpoint.
      states.length = 0;
      await supervisor.apply([]);
      expect(states.length).toBeGreaterThan(0);
      expect(new Set(states)).toEqual(new Set(["failed"]));
      expect(supervisor.state.hostError).toBe(why);
      await rm(config);
      await supervisor.restart();
      await untilHost(supervisor, "ready");
      expect(supervisor.state.hostError).toBeUndefined();
    }),
);

it.live(
  "past the requests that run at once, a tool's call fails as coded data and anything else as the transport's busy",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const supervisor = testSupervisor(installed, {
        launch,
        home,
        processes: processRecords(home),
      });
      cleanups.push(() => supervisor.close());
      await supervisor.mcpEndpoint();
      const { url } = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
      const headers = {
        authorization: `Bearer ${(await readFile(join(home, "mcp-token"), "utf8")).trim()}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      };
      // Requests that have started and whose bodies never end hold their places.
      const holding = Array.from({ length: 16 }, () =>
        httpRequest(url, { method: "POST", headers }, () => {}).on("error", () => {}),
      );
      cleanups.push(async () => {
        for (const held of holding) held.destroy();
      });
      await Promise.all(
        holding.map(
          (held) =>
            new Promise<void>((resolve, reject) =>
              held.write("{", (error) => (error ? reject(error) : resolve())),
            ),
        ),
      );
      const send = (body: object) =>
        new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
          const post = httpRequest(url, { method: "POST", headers }, (answer) => {
            let text = "";
            answer.on("data", (chunk) => {
              text += chunk;
            });
            answer.on("end", () => resolve({ status: answer.statusCode, text }));
          });
          post.on("error", reject);
          post.end(JSON.stringify(body));
        });
      const call = {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "x", arguments: {} },
      };
      const answered = JSON.parse((await send(call)).text);
      expect(JSON.parse(answered.result.content[0].text)).toMatchObject({
        ok: false,
        code: "MATTER_BUSY",
      });
      expect(answered.id).toBe(7);
      expect((await send({ jsonrpc: "2.0", id: 8, method: "tools/list" })).status).toBe(503);
    }),
);

it.live(
  "an agent names a quark's tool one way: what follows the quark's prefix in the tool's own name",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { twoWordTool: true });
      const operation = installed[0]?.manifest.operations.find(
        (tool) => tool.member === "createProject",
      );
      expect(operation?.name).toBe("matter_fixture_create_project");
      const { rpc } = await matter(installed, home);
      const listed = (await rpc("tools/list")).tools;
      expect(listed.map((tool: { name: string }) => tool.name)).toContain(
        "matter_fixture_create_project",
      );
      expect(listed.map((tool: { name: string }) => tool.name)).not.toContain(
        "matter_fixture_createProject",
      );
      const operations = data(
        await rpc("tools/call", {
          name: MATTER_TOOLS.quarkOperations,
          arguments: { quark: "fixture" },
        }),
      );
      expect(operations.operations).toContainEqual({
        ...listed.find((tool: { name: string }) => tool.name === "matter_fixture_create_project"),
        name: "create_project",
      });
      const discovered = data(
        await rpc("tools/call", {
          name: MATTER_TOOLS.quarks,
          arguments: {},
        }),
      );
      expect(
        discovered.quarks.find((quark: { id: string }) => quark.id === "fixture"),
      ).not.toHaveProperty("tools");
      const advertised = operations.operations.map((tool: { name: string }) => tool.name);
      expect(advertised).toContain("create_project");
      expect(advertised).not.toContain("createProject");
      const direct = await rpc("tools/call", {
        name: "matter_fixture_create_project",
        arguments: { name: "Garden" },
      });
      expect(direct.content).toEqual([{ type: "text", text: "Garden" }]);
      expect(
        await rpc("tools/call", {
          name: MATTER_TOOLS.quarkCall,
          arguments: {
            quark: "fixture",
            operation: advertised.find((name: string) => name === "create_project"),
            input: { name: "Garden" },
          },
        }),
      ).toEqual(direct);
      expect(
        data(
          await rpc("tools/call", {
            name: "matter_fixture_createProject",
            arguments: { name: "Garden" },
          }),
        ),
      ).toMatchObject({ ok: false, code: "UNKNOWN_OPERATION" });
      // The name in the quark's code is its author's: refused, with the agent's name for it.
      expect(
        data(
          await rpc("tools/call", {
            name: MATTER_TOOLS.quarkCall,
            arguments: { quark: "fixture", operation: "createProject", input: { name: "Garden" } },
          }),
        ),
      ).toMatchObject({
        ok: false,
        code: "UNKNOWN_OPERATION",
        guidance: expect.stringContaining("create_project"),
      });
      // So is the tool's whole name, which the tools' list and every skill give an agent.
      const whole = data(
        await rpc("tools/call", {
          name: MATTER_TOOLS.quarkCall,
          arguments: {
            quark: "fixture",
            operation: "matter_fixture_create_project",
            input: { name: "Garden" },
          },
        }),
      );
      expect(whole).toMatchObject({ ok: false, code: "UNKNOWN_OPERATION" });
      expect(whole.guidance).toBe(
        "Its name is create_project.\nFixture has no operation matter_fixture_create_project.",
      );
    }),
);

it.live(
  "matter_quark_operations lists a running quark's tools as the endpoint does, and names what it can't",
  () =>
    Effect.promise(async () => {
      const folder = await root();
      await fixture(folder, { id: "broken", activation: "throw" });
      const { home } = await fixture(folder);
      const { rpc } = await matter(await loadInstalledQuarks(home), home);
      const listed = (await rpc("tools/list")).tools.filter(
        (tool: { name: string }) => tool.name === "matter_fixture_get",
      );
      const operations = (quark: string, operation?: string) =>
        rpc("tools/call", {
          name: MATTER_TOOLS.quarkOperations,
          arguments: { quark, ...(operation ? { operation } : {}) },
        }).then(data);
      expect(await operations("fixture")).toEqual({
        operations: listed.map((tool: object) => ({ ...tool, name: "get" })),
      });
      // One by name, for its schema alone.
      expect(await operations("fixture", "get")).toEqual({
        operations: listed.map((tool: object) => ({ ...tool, name: "get" })),
      });
      expect(await operations("fixture", "nothing")).toMatchObject({
        ok: false,
        code: "UNKNOWN_OPERATION",
      });
      expect(await operations("nobody")).toMatchObject({ ok: false, code: "UNKNOWN_QUARK" });
      expect(await operations("broken")).toMatchObject({ ok: false, code: "QUARK_NOT_RUNNING" });
      // Its own tool says so too, with where its log is.
      expect(
        data(await rpc("tools/call", { name: "matter_broken_get", arguments: {} })),
      ).toMatchObject({
        ok: false,
        code: "QUARK_NOT_RUNNING",
        log: expect.stringMatching(/broken\.log$/),
      });
      const unknown = await rpc("tools/call", {
        name: MATTER_TOOLS.quarkCall,
        arguments: { quark: "fixture", operation: "nothing" },
      });
      expect(data(unknown)).toMatchObject({ ok: false, code: "UNKNOWN_OPERATION" });
    }),
);

it.live(
  "matter_quark_call answers exactly as the tool itself: its result, its input check and its quark's switch",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { permission: "act" });
      const { supervisor, both } = await matter(installed, home);
      const [off, offThrough] = await both("get");
      expect(data(off)).toMatchObject({ ok: false, code: "PERMISSION_OFF" });
      expect(offThrough).toEqual(off);
      supervisor.setPermissions({
        installations: { [installed[0]?.installation ?? "missing"]: { act: true } },
        seeWindows: true,
      });
      const [result, resultThrough] = await both("get");
      expect(data(result)).toMatchObject({ value: 0 });
      expect(resultThrough).toEqual(result);
      // Input that doesn't fit is a coded answer carrying the current inputSchema, the same both ways.
      const [invalid, invalidThrough] = await both("get", { unexpected: true });
      expect(data(invalid)).toMatchObject({
        ok: false,
        code: "INVALID_INPUT",
        guidance: expect.stringContaining("additional properties"),
        inputSchema: { type: "object", additionalProperties: false },
      });
      expect(invalidThrough).toEqual(invalid);
    }),
);

it.live(
  "a quark operation called with outdated field names returns its current inputSchema directly and through matter_quark_call",
  () =>
    Effect.promise(async () => {
      const schema = inputJsonSchema(
        Schema.Struct({ files: Schema.NonEmptyArray(Schema.String) }),
        1,
        "get",
      ) as Tool["inputSchema"];
      const { home, installed } = await fixture(await root(), {
        operationDefinitions: [{ name: "matter_fixture_get", inputSchema: schema }],
      });
      const { both } = await matter(installed, home);
      const [direct, through] = await both("get", { paths: ["a.txt"] });
      expect(data(direct)).toMatchObject({
        ok: false,
        code: "INVALID_INPUT",
        guidance: expect.stringContaining("files"),
        inputSchema: schema,
      });
      expect(through).toEqual(direct);
      // Following the returned inputSchema succeeds.
      const [ok, okThrough] = await both("get", { files: ["a.txt"] });
      expect(data(ok)).toMatchObject({ value: 0 });
      expect(okThrough).toEqual(ok);
    }),
);

it.live("matter_quark_call returns a method's answer as JSON", () =>
  Effect.promise(async () => {
    const result = {
      content: [
        { type: "text", text: '{"ok":false,"code":"DECLINED"}' },
        { type: "image", data: "eA==", mimeType: "image/png" },
      ],
    };
    const { home, installed } = await fixture(await root(), {
      mcp: { effect: "write", result, annotations: { openWorldHint: false } },
    });
    const [direct, through] = await (await matter(installed, home)).both("get");
    expect(data(direct)).toEqual(result);
    expect(through).toEqual(direct);
  }),
);

it.live("matter_quark_call runs under its tool's own deadline", () =>
  Effect.promise(async () => {
    // Far below 30 s, so the deadline shows within a test.
    const { home, installed } = await fixture(await root(), {
      operationMember: "wait",
      operationTimeoutMs: 300,
    });
    const quick = installed;
    const { both } = await matter(quick, home);
    const began = Date.now();
    const [late, lateThrough] = await both("get");
    expect(Date.now() - began).toBeLessThan(5_000);
    // A call past its deadline says which call and the limit.
    expect(data(late)).toMatchObject({
      ok: false,
      code: "QUARK_TIMEOUT",
    });
    expect(data(late).message).toContain("wait");
    expect(data(late).message).toContain("0.3");
    expect(lateThrough).toEqual(late);
  }),
);

it.live("a tool that answers nothing answers Done, both ways", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root(), { operationMember: "nothing" });
    const { both } = await matter(installed, home);
    const [direct, through] = await both("get");
    expect(direct.content).toEqual([{ type: "text", text: "Done." }]);
    expect(through).toEqual(direct);
  }),
);

it.live("an answer too large for an agent is refused, coded, both ways", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root(), { operationMember: "big" });
    const { both } = await matter(installed, home);
    const [direct, through] = await both("get");
    expect(data(direct)).toEqual({
      ok: false,
      code: "RESULT_TOO_LARGE",
      message: expect.stringContaining("matter_fixture_get"),
      guidance: expect.any(String),
    });
    // It says the limit the answer went over.
    expect(data(direct).message).toContain("64 KB");
    expect(through).toEqual(direct);
  }),
);

/** The two limits on an agent answer, tested without launching a process per size. */
function sized(answer: object, effect: "read" | "write" = "read") {
  try {
    tooLarge("fixture", jsonBytes(answer), 4 * 1024 * 1024, effect);
    tooLarge("fixture", contextBytes(answer), 64 * 1024, effect);
    return answer;
  } catch (error) {
    return failureContent(error);
  }
}

it.effect("a write's answer too large for an agent says the write ran, at either limit", () =>
  Effect.sync(() => {
    for (const content of [
      { type: "text", text: "x".repeat(70_000) },
      { type: "image", data: "A".repeat(4_300_000), mimeType: "image/png" },
    ]) {
      const direct = sized({ content: [content] }, "write");
      const through = sized({ content: [content] }, "write");
      expect(data(direct)).toMatchObject({
        ok: false,
        code: "RESULT_TOO_LARGE",
        // A write: calling it again would write again.
        effect: "write",
      });
      expect(through).toEqual(direct);
    }
  }),
);

it.effect(
  "an answer's images count only toward the call's limit: a page as an image goes through",
  () =>
    Effect.sync(() => {
      const page = { type: "image", data: "A".repeat(1_400_000), mimeType: "image/png" };
      const answer = { content: [page, { type: "text", text: "Page 3, with her comment" }] };
      const direct = sized(answer);
      const through = sized(answer);
      expect(direct).toEqual(answer);
      expect(through).toEqual(direct);
    }),
);

it.effect("an answer's text counts as the agent reads it, not as JSON escapes it", () =>
  Effect.sync(() => {
    // 40 KB of quotes, as JSON text often has, would be 80 KB escaped again.
    const answer = { content: [{ type: "text", text: '"'.repeat(40_000) }] };
    const direct = sized(answer);
    expect(direct).toEqual(answer);
    // Structured data arrives as JSON, escapes and all.
    const structured = { content: [], structuredContent: { text: '"'.repeat(40_000) } };
    const refused = sized(structured);
    expect(data(refused)).toMatchObject({ ok: false, code: "RESULT_TOO_LARGE" });
  }),
);

it.effect("text anywhere in an answer counts toward its 64 KB, an embedded file's text too", () =>
  Effect.sync(() => {
    const resource = {
      uri: "file:///notes.md",
      mimeType: "text/markdown",
      text: "x".repeat(70_000),
    };
    const direct = sized({ content: [{ type: "resource", resource }] });
    expect(data(direct)).toMatchObject({ ok: false, code: "RESULT_TOO_LARGE" });
  }),
);

it.live("matter_quark_call is cancelled with its request, as the tool itself is", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root(), { operationMember: "wait" });
    const { post, untilCalls } = await matter(installed, home);
    for (const [index, params] of [
      { name: "matter_fixture_get", arguments: {} },
      {
        name: MATTER_TOOLS.quarkCall,
        arguments: { quark: "fixture", operation: "get" },
      },
    ].entries()) {
      const request = new AbortController();
      const pending = post("tools/call", params, request.signal).catch(() => null);
      await untilCalls(1, index);
      request.abort();
      await pending;
      await untilCalls(0, index + 1);
    }
  }),
);

it.live(
  "matter mcp cancels a call its client cancels, and every call still open when the client leaves",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { operationMember: "wait" });
      const { untilCalls } = await matter(installed, home);
      const input = new PassThrough();
      const output = new PassThrough();
      const answers: unknown[] = [];
      createInterface({ input: output }).on("line", (line) => answers.push(JSON.parse(line)));
      const relayed = Effect.runPromise(relay(home, input, output, new PassThrough()));
      const send = (message: object) =>
        input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      send({ id: 1, method: "tools/call", params: { name: "matter_fixture_get", arguments: {} } });
      await untilCalls(1, 0);
      send({ method: "notifications/cancelled", params: { requestId: 1 } });
      await untilCalls(0, 1);
      send({ id: 2, method: "tools/call", params: { name: "matter_fixture_get", arguments: {} } });
      await untilCalls(1, 1);
      input.end();
      await relayed;
      await untilCalls(0, 2);
      // A cancelled call is answered by nobody.
      expect(answers).toEqual([]);
    }),
);

/** `<home>/bin/matter mcp` on `home` as the command runs it, in a process of
 * its own, connected as a client connects: what it answers, by line. */
async function bridgeProcess(home: string) {
  const { matter: launcher } = await installHomeLaunchers(home);
  const [file, args, options] = commandLine(launcher, ["mcp"]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== "MATTER_HOME"),
  );
  const bridge = spawn(file, args, { ...options, env, stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    bridge.once("exit", (code, signal) => resolve({ code, signal })),
  );
  cleanups.push(async () => {
    if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill("SIGKILL");
    await exited;
  });
  const lines: string[] = [];
  const received = new EventEmitter();
  createInterface({ input: bridge.stdout }).on("line", (line) => {
    lines.push(line);
    received.emit("line");
  });
  const untilLine = (count: number) => untilEvent(received, "line", () => lines.length >= count);
  const send = (message: object) =>
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
  });
  await untilLine(1);
  send({ method: "notifications/initialized" });
  return { bridge, exited, lines, send, untilLine };
}

/** An endpoint on `home` in Matter's place: it gives a session, answers a tool
 * call with `reply`, and answers a session's end only if `answersEnd`. What
 * it holds is each end it heard. */
async function standIn(home: string, { reply = "", answersEnd = true } = {}) {
  const ends: IncomingMessage[] = [];
  const received = new EventEmitter();
  const endpoint = createHttpServer(async (request, response) => {
    if (request.method === "DELETE") {
      ends.push(request);
      received.emit("end");
      if (answersEnd) response.writeHead(200).end();
      return;
    }
    // It keeps no stream for a session, as MCP lets a server say.
    if (request.method === "GET") {
      response.writeHead(405).end();
      return;
    }
    const message = JSON.parse(await text(request));
    const answer = (result: unknown, headers = {}) =>
      response
        .writeHead(200, { "content-type": "application/json", ...headers })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    if (message.method === "initialize") answer({}, { "mcp-session-id": "a".repeat(64) });
    else if (message.method === "tools/call") answer({ content: [{ type: "text", text: reply }] });
    else response.writeHead(202).end();
  });
  endpoint.listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  cleanups.push(async () => {
    endpoint.closeAllConnections();
    await new Promise((resolve) => endpoint.close(resolve));
  });
  await writeFile(join(home, "mcp-token"), "b".repeat(64));
  const { port } = endpoint.address() as AddressInfo;
  await Effect.runPromise(saveEndpoint(home, { url: `http://127.0.0.1:${port}/mcp` }));
  return { ends, untilEnd: () => untilEvent(received, "end", () => ends.length > 0) };
}

it.live.each([
  "its end of stdin" as const,
  // On Windows Node's kill ends a process outright, whatever the signal; a
  // client there ends stdin, as Claude Code does.
  ...(process.platform === "win32" ? [] : (["SIGTERM", "SIGINT", "SIGHUP"] as const)),
])(
  "matter mcp stopped by %s ends its client's session, and the quarks it called hear the agent is gone",
  (way) =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const ended: string[] = [];
      let supervisor: Supervisor | undefined;
      ({ supervisor } = await matter(installed, home, {
        // As main has it: the quarks an outside agent called hear its client left.
        outsideEnded: (session) => {
          ended.push(session);
          supervisor?.callAgentGone(
            (agent) => agent.kind === "outside" && agent.session === session,
          );
        },
      }));
      const { bridge, exited, send, untilLine } = await bridgeProcess(home);
      send({ id: 2, method: "tools/call", params: { name: "matter_fixture_get", arguments: {} } });
      await untilLine(2);
      // A signal comes with stdin still open, as Claude Code sends it.
      if (way === "its end of stdin") bridge.stdin.end();
      else bridge.kill(way);
      // It ends on its own, having ended the session first.
      expect(await exited).toEqual({ code: 0, signal: null });
      expect(ended).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
      const heard = () =>
        supervisor &&
        callNowOn(supervisor, "fixture", crypto.randomUUID(), {
          service: "fixture.workspace",
          member: "awaitAgentGone",
          input: { agent: `outside:${ended[0]}` },
        });
      expect(await heard()).toContainEqual({ agent: `outside:${ended[0]}`, gone: true });
    }),
);

it.live.skipIf(process.platform === "win32")(
  "matter mcp stopped while Matter doesn't answer its session's end exits within its second all the same",
  () =>
    Effect.promise(async () => {
      const home = await root();
      const { ends } = await standIn(home, { answersEnd: false });
      const { bridge, exited } = await bridgeProcess(home);
      const stopped = performance.now();
      bridge.kill("SIGTERM");
      expect(await exited).toEqual({ code: 0, signal: null });
      expect(ends).toHaveLength(1);
      // Within its second, not the five its request to Matter would wait.
      expect(performance.now() - stopped).toBeLessThan(3_000);
    }),
);

it.live(
  "matter mcp writes out an answer it gave before it exits, to a client that left and reads it late",
  () =>
    Effect.promise(async () => {
      const home = await root();
      // Far past what a pipe holds, so most of it waits in the bridge.
      const reply = "x".repeat(4 * 1024 * 1024);
      const { ends, untilEnd } = await standIn(home, { reply });
      const { bridge, exited, lines, send } = await bridgeProcess(home);
      bridge.stdout.pause();
      send({ id: 2, method: "tools/call", params: { name: "big", arguments: {} } });
      // The answer has started out, so the bridge holds the rest.
      if (!bridge.stdout.readableLength) await once(bridge.stdout, "readable");
      bridge.stdin.end();
      await untilEnd();
      expect(ends).toHaveLength(1);
      bridge.stdout.resume();
      expect(await exited).toEqual({ code: 0, signal: null });
      expect(JSON.parse(lines[1] ?? "")).toMatchObject({
        id: 2,
        result: { content: [{ text: reply }] },
      });
    }),
);

it.live(
  "a quark installed mid-session answers through the same endpoint, by name and through matter_quark_call",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      // The agent's session started on a Matter with no quarks.
      const { supervisor, url, rpc } = await matter([], home);
      expect(
        data(
          await rpc("tools/call", {
            name: MATTER_TOOLS.quarkCall,
            arguments: { quark: "fixture", operation: "get" },
          }),
        ),
      ).toMatchObject({ ok: false });
      await supervisor.restart(installed);
      await untilHost(supervisor, "ready");
      const config = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
      expect(config.url).toBe(url);
      const viaMatter = await rpc("tools/call", {
        name: MATTER_TOOLS.quarkCall,
        arguments: { quark: "fixture", operation: "get" },
      });
      expect(viaMatter.isError).not.toBe(true);
      expect(data(viaMatter)).not.toMatchObject({ ok: false });
    }),
);

it.live(
  "each running quark's skill is listed with when to use it, and read by its name alone",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), {
        skill: {
          name: "count",
          description: "Use when the person counts things.",
          body: "Call matter_fixture_get first.",
          file: "notes.md",
        },
      });
      const { rpc, supervisor } = await matter(installed, home);
      const initialize = {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      };
      // Read on demand: an outside client's instructions are Matter's alone, and
      // matter_skill lists the skills, each with when to use it.
      const { instructions } = await rpc("initialize", initialize);
      expect(instructions).toBe(MATTER_INSTRUCTIONS);
      const index = (await rpc("tools/call", { name: MATTER_TOOLS.skill, arguments: {} }))
        .content[0].text;
      expect(index).toContain("- fixture, count: Use when the person counts things.");
      // Matter's own agent has them natively: its instructions are Matter's alone.
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const own = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: initialize }),
      });
      expect((await own.json()).result.instructions).toBe(MATTER_INSTRUCTIONS);
      expect(JSON.stringify((await rpc("tools/list")).tools)).toMatchSnapshot(
        "Matter tool catalog bytes",
      );
      const tools: { name: string; description: string }[] = (await rpc("tools/list")).tools;
      expect(tools.find((tool) => tool.name === MATTER_TOOLS.skill)?.description).not.toContain(
        "Use when the person counts things.",
      );
      const read = (skill: string, quark = "fixture") =>
        rpc("tools/call", { name: MATTER_TOOLS.skill, arguments: { quark, skill } });
      const text: string = (await read("count")).content[0].text;
      expect(text.startsWith("Call matter_fixture_get first.")).toBe(true);
      expect(text).toContain(join("skills", "count"));
      // The quarks' list names each one's skills; matter_skill reads them.
      const listed = JSON.parse(
        (await rpc("tools/call", { name: MATTER_TOOLS.quarks, arguments: {} })).content[0].text,
      );
      expect(listed.quarks).toMatchObject([{ id: "fixture", skills: ["count"] }]);
      // The instructions are as the session began: with no input, the skills running now.
      const now = await rpc("tools/call", { name: MATTER_TOOLS.skill, arguments: {} });
      expect(now.content[0].text).toContain("- fixture, count: Use when the person counts things.");
      const half = await rpc("tools/call", {
        name: MATTER_TOOLS.skill,
        arguments: { quark: "fixture" },
      });
      expect(data(half)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
      expect(
        tools.find((tool) => tool.name === MATTER_TOOLS.skill) as {
          inputSchema?: { type?: string };
        },
      ).toMatchObject({ inputSchema: { type: "object" } });
      // A path is never a skill's name, and a quark that isn't installed has none.
      expect(data(await read("../../quark.json"))).toMatchObject({
        ok: false,
        code: "UNKNOWN_SKILL",
      });
      expect(data(await read("count", "elsewhere"))).toMatchObject({
        ok: false,
        code: "UNKNOWN_QUARK",
      });
    }),
);

it.live("a skill with Windows line endings is read without its front matter", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root(), {
      skill: {
        name: "count",
        description: "Use when the person counts things.",
        body: "Call matter_fixture_get first.",
        crlf: true,
      },
    });
    const { rpc } = await matter(installed, home);
    const read = await rpc("tools/call", {
      name: MATTER_TOOLS.skill,
      arguments: { quark: "fixture", skill: "count" },
    });
    expect(read.content[0].text).toBe("Call matter_fixture_get first.");
  }),
);

it.live(
  "a skill whose file can't be read answers plainly, keeping its file and the system's reason for the agent",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), {
        skill: {
          name: "count",
          description: "Use when the person counts things.",
          body: "Call matter_fixture_get first.",
        },
      });
      const { rpc, supervisor } = await matter(installed, home);
      const folder = supervisor.state.quarks.find((quark) => quark.manifest.id === "fixture")
        ?.skillsFolder as string;
      const file = join(folder, "count", "SKILL.md");
      await rm(file);
      const read = await rpc("tools/call", {
        name: MATTER_TOOLS.skill,
        arguments: { quark: "fixture", skill: "count" },
      });
      // Coded data, where it was `{ error }` marked `isError`.
      expect(read.isError).toBeUndefined();
      expect(data(read)).toEqual({
        ok: false,
        code: "FILE_UNREADABLE",
        message: "The quark's skill couldn't be read.",
        guidance: `Check the installed skill file and folder before trying matter_skill again.\n${file}: ENOENT: no such file or directory, open '${file}'`,
      });
    }),
);

it.live(
  "an MCP client calls a tool with an output schema when Matter answers in its place: its switch off, or a task",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { permission: "act" });
      const outputSchema = { type: "object" as const, properties: { value: { type: "number" } } };
      // Its tool asks under a switch, and one beside it asks the person, who takes
      // their time, so its call answers with a task.
      const structured = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          services: {
            ...quark.manifest.services,
            "fixture.agent": {
              ...quark.manifest.services?.["fixture.agent"],
              deploy: { input: { type: "object", properties: {}, additionalProperties: false } },
            },
          },
          operations: quark.manifest.operations.flatMap(({ permission: _, ...operation }) => [
            { ...operation, permission: "act", outputSchema },
            { ...operation, name: "matter_fixture_slow", member: "deploy", outputSchema },
          ]),
        },
      }));
      const { client } = await matter(structured, home, {
        // Its switch kept off: refused, with no card asking to turn it on.
        permissions: {
          installations: Object.fromEntries(
            structured.map(({ installation }) => [installation, { act: false }]),
          ),
          seeWindows: true,
        },
        confirmations: (_quark, _input, signal) => ({
          waiting: true,
          outcome: new Promise((resolve) =>
            signal.addEventListener("abort", () => resolve({ decision: "timeout" }), {
              once: true,
            }),
          ),
        }),
      });
      const agent = await client();
      await agent.listTools();
      const call = async (name: string) =>
        data((await agent.callTool({ name, arguments: {} })) as { content: { text: string }[] });
      expect(await call("matter_fixture_get")).toMatchObject({ ok: false, code: "PERMISSION_OFF" });
      expect(await call("matter_fixture_slow")).toMatchObject({
        ok: true,
        task: expect.any(String),
      });
    }),
);

it.live(
  "a tool's card goes to the conversation that called, named on its answer; an agent outside Matter gets none",
  () =>
    Effect.promise(async () => {
      const result = { points: [3, 5] };
      const { home, installed } = await fixture(await root(), {
        mcp: { effect: "read", result, annotations: {} },
      });
      const outputSchema = { type: "object" as const, properties: { points: { type: "array" } } };
      const charting = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          cards: { chart: { title: "Build chart" } },
          operations: quark.manifest.operations.map((operation) => ({
            ...operation,
            outputSchema,
            card: "chart",
          })),
        },
      }));
      const shown: { to: unknown; shown: UnderCall }[] = [];
      /** The record under the builder's key, which changes as its agent is made again. */
      let life = "life-1";
      const { supervisor, rpc } = await matter(charting, home, {
        underCalls: (to, under) => {
          shown.push({ to, shown: under });
          // Made again the moment its first card is out.
          if (shown.length === 5) life = "life-2";
        },
        describeAgent: async () => ({
          record: life,
          quark: { id: "projects", title: "Projects" },
          name: "Builder",
        }),
      });
      const endpoint = await supervisor.mcpEndpoint();
      const { url, agentToken } = endpoint;
      const as = async (token: string, meta: Record<string, unknown>) => {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "matter_fixture_get", arguments: {}, _meta: meta },
          }),
        });
        return (await response.json()).result;
      };
      // Claude names its call on the request; the card is the call's, and its
      // answer needs to name nothing.
      const asMatterAgent = (meta: Record<string, unknown>) => as(agentToken, meta);
      const answered = await asMatterAgent({ "claudecode/toolUseId": "toolu_1" });
      expect(data(answered)).toEqual(result);
      expect(shown).toMatchObject([
        {
          to: { kind: "matter" },
          shown: {
            call: { engine: "claude", call: "toolu_1" },
            shows: {
              card: {
                quark: { id: "fixture", title: "Fixture" },
                view: "chart",
                revision: charting[0]?.revision,
                caller: { kind: "matter-agent" },
                data: { input: {}, result: { points: [3, 5] } },
              },
            },
          },
        },
      ]);
      expect(answered).not.toHaveProperty("_meta");
      // Codex names its call and thread by keys of its own; `itemId` is another thing.
      const codex = await asMatterAgent({
        callId: "exec-1",
        threadId: "thread-1",
        itemId: "ctc_1",
      });
      expect(shown[1]?.shown.call).toEqual({ engine: "codex", call: "exec-1", thread: "thread-1" });
      expect(codex).not.toHaveProperty("_meta");
      // An engine that names no call, or names it without its thread, still
      // gets the card under the ID its answer carries.
      for (const meta of [{}, { callId: "exec-2" }]) {
        const unnamed = await asMatterAgent(meta);
        const last = shown.at(-1)?.shown;
        expect(last).not.toHaveProperty("call");
        expect(unnamed._meta).toEqual({ "matter/card": last?.id });
      }
      // Outside Matter there is no conversation here to show it in.
      const outside = await rpc("tools/call", { name: "matter_fixture_get", arguments: {} });
      expect(outside).not.toHaveProperty("_meta");
      expect(shown).toHaveLength(4);
      // Another quark's agent: the card goes to the life of its key that called,
      // as Matter's record had it when the call arrived.
      const builder = { installation: "inst-projects", key: "builder" };
      await as(endpoint.issueAgentToken(builder), {});
      expect(shown[4]).toMatchObject({
        to: { kind: "quark", ...builder, record: "life-1" },
        shown: { shows: { card: { caller: { kind: "agent", name: "Builder" } } } },
      });
      // Whatever the call shows after its agent was made again still goes to
      // the life that called, never the new one.
      expect(shown.slice(4).map(({ to }) => to)).toEqual(
        shown.slice(4).map(() => ({ kind: "quark", ...builder, record: "life-1" })),
      );
    }),
);

it.live(
  "a call's pictures for its agent alone reach the agent marked for the model, and its conversation hears them withheld before the answer",
  () =>
    Effect.promise(async () => {
      const person = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");
      const agentOnly = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]).toString("base64");
      const { home, installed } = await fixture(await root(), {
        mcp: {
          effect: "read",
          result: "Looked",
          annotations: {},
          pictures: [{ image: person }, { image: agentOnly, audience: "agent" }],
        },
      });
      const events: string[] = [];
      const withheld: { to: unknown; pictures: readonly string[] }[] = [];
      const { supervisor, rpc } = await matter(installed, home, {
        underCalls: () => {},
        withheld: (to, pictures) => {
          events.push("withheld");
          withheld.push({ to, pictures });
        },
      });
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "matter_fixture_get", arguments: {} },
        }),
      });
      events.push("answered");
      const { content } = (await response.json()).result;
      // The model gets both pictures, unchanged; the agent's is marked as MCP marks one for it.
      expect(content.slice(1)).toEqual([
        { type: "image", data: person, mimeType: "image/png" },
        {
          type: "image",
          data: agentOnly,
          mimeType: "image/png",
          annotations: { audience: ["assistant"] },
        },
      ]);
      const sha = createHash("sha256").update(Buffer.from(agentOnly, "base64")).digest("hex");
      expect(withheld).toEqual([{ to: { kind: "matter" }, pictures: [sha] }]);
      expect(events).toEqual(["withheld", "answered"]);
      // An agent outside Matter has no conversation here to withhold them from.
      await rpc("tools/call", { name: "matter_fixture_get", arguments: {} });
      expect(withheld).toHaveLength(1);
    }),
);

it.live(
  "a card tool's call that goes on as a task, as one asking the person does, keeps its card for its report once it finished; a declined one keeps none",
  () =>
    Effect.promise(async () => {
      const result = { points: [3, 5] };
      const { home, installed } = await fixture(await root(), {
        mcp: { effect: "read", result, annotations: {} },
        operationMember: "askFirst",
      });
      const outputSchema = { type: "object" as const, properties: { points: { type: "array" } } };
      const charting = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          cards: { chart: { title: "Build chart" } },
          operations: quark.manifest.operations.map((operation) => ({
            ...operation,
            outputSchema,
            card: "chart",
          })),
        },
      }));
      // The person takes a moment, so each call goes on as a task: yes, then no.
      const decisions = heldDecisions();
      const shown: UnderCall[] = [];
      const { supervisor } = await matter(charting, home, {
        underCalls: (_to, under) => shown.push(under),
        confirmations: decisions.ask,
      });
      const ended: Task[] = [];
      const taskEnds = new EventEmitter();
      supervisor.onTaskEnded((task) => {
        ended.push(task);
        taskEnds.emit("ended");
      });
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const asMatterAgent = async () => {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${agentToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "matter_fixture_get", arguments: {} },
          }),
        });
        return JSON.parse((await response.json()).result.content[0].text);
      };
      expect(await asMatterAgent()).toMatchObject({ ok: true, task: expect.any(String) });
      const firstEnded = once(taskEnds, "ended");
      decisions.answer("confirmed");
      await firstEnded;
      expect(ended).toHaveLength(1);
      expect(taskReport(ended[0] as Task).task).toEqual({
        id: expect.any(String),
        owner: { id: "fixture", title: "Fixture" },
        tool: "matter_fixture_get",
        status: "done",
        card: {
          quark: { id: "fixture", title: "Fixture" },
          view: "chart",
          title: "Build chart",
          revision: charting[0]?.revision,
          caller: { kind: "matter-agent", address: expect.any(String) },
          call: expect.any(String),
          data: { input: {}, result: { points: [3, 5] } },
        },
      });
      expect(await asMatterAgent()).toMatchObject({ ok: true, task: expect.any(String) });
      const secondEnded = once(taskEnds, "ended");
      decisions.answer("cancelled");
      await secondEnded;
      expect(ended).toHaveLength(2);
      expect(taskReport(ended[1] as Task).task).toMatchObject({ status: "declined" });
      expect(taskReport(ended[1] as Task).task).not.toHaveProperty("card");
      // Its card goes in the report alone: none is shown as a call's.
      expect(shown).toEqual([]);
    }),
);

it.live(
  "a card that draws while its call runs shows from the call's start, then in place with its answer",
  () =>
    Effect.promise(async () => {
      const result = { points: [3, 5] };
      const { home, installed } = await fixture(await root(), {
        mcp: { effect: "read", result, annotations: {} },
      });
      const outputSchema = { type: "object" as const, properties: { points: { type: "array" } } };
      const charting = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          cards: { chart: { title: "Build chart", running: true as const } },
          operations: quark.manifest.operations.map((operation) => ({
            ...operation,
            outputSchema,
            card: "chart",
          })),
        },
      }));
      const shown: UnderCall[] = [];
      const { supervisor } = await matter(charting, home, {
        underCalls: (_to, under) => shown.push(under),
        // The conversation says which turn runs as the call starts.
        turnNow: () => "turn-7",
      });
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "matter_fixture_get",
            arguments: {},
            _meta: { "claudecode/toolUseId": "toolu_1" },
          },
        }),
      });
      const answered = (await response.json()).result;
      const card = {
        quark: { id: "fixture", title: "Fixture" },
        view: "chart",
        title: "Build chart",
      };
      expect(shown).toEqual([
        {
          id: expect.any(String),
          call: { engine: "claude", call: "toolu_1" },
          owner: { id: "fixture", title: "Fixture" },
          tool: "matter_fixture_get",
          turn: "turn-7",
          shows: {
            card: {
              ...card,
              revision: expect.any(String),
              caller: expect.anything(),
              call: shown[0]?.id,
              phase: "running",
              data: { input: {} },
            },
          },
        },
        {
          id: shown[0]?.id,
          call: { engine: "claude", call: "toolu_1" },
          owner: { id: "fixture", title: "Fixture" },
          tool: "matter_fixture_get",
          turn: "turn-7",
          shows: {
            card: {
              ...card,
              revision: expect.any(String),
              caller: expect.anything(),
              call: shown[0]?.id,
              data: { input: {}, result: { points: [3, 5] } },
            },
          },
        },
      ]);
      expect(answered).not.toHaveProperty("_meta");
    }),
);

it.live(
  "a window an agent's call opened shows under the call, whether Matter's tool or its quark's handler opened it; an open the window refused shows nothing",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { operationMember: "open" });
      const shown: UnderCall[] = [];
      let refusing = false;
      const { supervisor } = await matter(installed, home, {
        underCalls: (_to, under) => shown.push(under),
        turnNow: () => "turn-3",
        windows: async (request) =>
          refusing
            ? { ok: false, code: "UNKNOWN_QUARK", message: "Fixture isn't on." }
            : request.action === "open"
              ? {
                  ok: true,
                  window: {
                    id: "quark:fixture",
                    quark: "fixture",
                    title: "Fixture",
                    view: "main",
                    params: {},
                    placement: "left",
                    focused: false,
                    minimized: false,
                    onScreen: true,
                  },
                }
              : { ok: true },
      });
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const call = (name: string, input: Record<string, unknown>, toolUse: string) =>
        fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${agentToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: input, _meta: { "claudecode/toolUseId": toolUse } },
          }),
        }).then(async (response) => (await response.json()).result);
      const opened = {
        quark: { id: "fixture", title: "Fixture" },
        at: { view: "main", params: {} },
      };
      await call(MATTER_TOOLS.open, { quark: "fixture", view: "main" }, "toolu_1");
      await call("matter_fixture_get", {}, "toolu_2");
      const handlers = {
        id: shown[1]?.id,
        call: { engine: "claude", call: "toolu_2" },
        owner: { id: "fixture", title: "Fixture" },
        tool: "matter_fixture_get",
        turn: "turn-3",
        shows: { opened },
      };
      expect(shown).toEqual([
        {
          id: expect.any(String),
          call: { engine: "claude", call: "toolu_1" },
          owner: { id: ":matter", title: "Matter" },
          tool: MATTER_TOOLS.open,
          turn: "turn-3",
          shows: { opened },
        },
        // As the window opens, and again with the call's answer, which keeps it.
        handlers,
        handlers,
      ]);
      // Refused, both kinds of open leave nothing under their call.
      refusing = true;
      shown.length = 0;
      await call(MATTER_TOOLS.open, { quark: "fixture", view: "main" }, "toolu_3");
      await call("matter_fixture_get", {}, "toolu_4");
      expect(shown).toEqual([]);
    }),
);

it.live(
  "a call that went on as a task, with nothing shown yet, names its ID in its answer, so the window its handler opens after the person's yes joins it on an engine that names no call",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), {
        operationMember: "confirmThenOpen",
      });
      const decisions = heldDecisions();
      const shown: UnderCall[] = [];
      const { supervisor } = await matter(installed, home, {
        underCalls: (_to, under) => shown.push(under),
        confirmations: decisions.ask,
        windows: async (request) =>
          request.action === "open"
            ? {
                ok: true,
                window: {
                  id: "quark:fixture",
                  quark: "fixture",
                  title: "Fixture",
                  view: "main",
                  params: {},
                  placement: "left",
                  focused: false,
                  minimized: false,
                  onScreen: true,
                },
              }
            : { ok: true },
      });
      const ended = new EventEmitter();
      supervisor.onTaskEnded(() => ended.emit("ended"));
      const { url, agentToken } = await supervisor.mcpEndpoint();
      // As a Codex that names no call on its request.
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "matter_fixture_get", arguments: {} },
        }),
      });
      const answered = (await response.json()).result;
      expect(JSON.parse(answered.content[0].text)).toMatchObject({ task: expect.any(String) });
      expect(shown).toEqual([]);
      const id = answered._meta?.["matter/card"];
      expect(id).toEqual(expect.any(String));
      const done = once(ended, "ended");
      decisions.answer("confirmed");
      await done;
      // The window, under the ID the task's answer named.
      expect(shown.map((under) => [under.id, "opened" in under.shows])).toEqual([[id, true]]);
    }),
);

it.live(
  "a card that draws while its call runs stays where it drew once its call went on as a task: answered in place once it finishes, its report carrying it too; declined or cancelled, the failure's own words take its place",
  () =>
    Effect.promise(async () => {
      const result = { points: [3, 5] };
      const { home, installed } = await fixture(await root(), {
        mcp: { effect: "read", result, annotations: {} },
        operationMember: "askFirst",
      });
      const outputSchema = { type: "object" as const, properties: { points: { type: "array" } } };
      const charting = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          cards: { chart: { title: "Build chart", running: true as const } },
          operations: quark.manifest.operations.map((operation) => ({
            ...operation,
            outputSchema,
            card: "chart",
          })),
        },
      }));
      const decisions = heldDecisions();
      const shown: UnderCall[] = [];
      const showings = new EventEmitter();
      const { supervisor } = await matter(charting, home, {
        underCalls: (_to, under) => {
          shown.push(under);
          showings.emit("shown");
        },
        confirmations: decisions.ask,
      });
      const ended: Task[] = [];
      const taskEnds = new EventEmitter();
      supervisor.onTaskEnded((task) => {
        ended.push(task);
        taskEnds.emit("ended");
      });
      const { url, agentToken } = await supervisor.mcpEndpoint();
      const asMatterAgent = async (name = "matter_fixture_get", args = {}) => {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${agentToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        return (await response.json()).result;
      };
      const phases = () =>
        shown.map(({ id, shows }) => ({
          id,
          showing: "card" in shows && (shows.card ? cardShowing(shows.card).kind : null),
          ...("ended" in shows ? { ended: shows.ended } : {}),
        }));
      const first = await asMatterAgent();
      expect(JSON.parse(first.content[0].text)).toMatchObject({
        ok: true,
        task: expect.any(String),
      });
      // The task's answer names the card, so an engine that names no call joins it.
      expect(first._meta).toEqual({ "matter/card": shown[0]?.id });
      const firstEnded = once(taskEnds, "ended");
      decisions.answer("confirmed");
      await firstEnded;
      expect(ended).toHaveLength(1);
      expect(phases()).toEqual([
        { id: shown[0]?.id, showing: "running" },
        { id: shown[0]?.id, showing: "answered" },
      ]);
      // Where the conversation drew it is the conversation's to know: the
      // report carries it for a task's line to draw where it drew nowhere.
      expect(taskReport(ended[0] as Task).task).toMatchObject({
        status: "done",
        card: { call: shown[0]?.id, data: { result } },
      });
      await asMatterAgent();
      const secondEnded = once(taskEnds, "ended");
      decisions.answer("cancelled");
      await secondEnded;
      expect(ended).toHaveLength(2);
      const declined = ended[1]?.result && codedFailureIn(ended[1].result)?.message;
      expect(declined).toEqual(expect.any(String));
      expect(phases().slice(2)).toEqual([
        { id: shown[2]?.id, showing: "running" },
        { id: shown[2]?.id, showing: null, ended: declined },
      ]);
      expect(taskReport(ended[1] as Task).task).not.toHaveProperty("card");
      // Cancelled by its agent while it waits for the person.
      const third = JSON.parse((await asMatterAgent()).content[0].text);
      const cancelledShown = once(showings, "shown");
      await asMatterAgent(MATTER_TOOLS.taskCancel, { task: third.task });
      await cancelledShown;
      expect(phases().slice(4)).toEqual([
        { id: shown[4]?.id, showing: "running" },
        {
          id: shown[4]?.id,
          showing: null,
          ended: "The task was cancelled; it may have taken effect before it stopped.",
        },
      ]);
    }),
);

it.live(
  "a card is an MCP App: the endpoint declares the extension, names each card tool's resource and serves its document",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const outputSchema = { type: "object" as const, properties: {} };
      const charting = installed.map((quark) => ({
        ...quark,
        manifest: {
          ...quark.manifest,
          cards: { chart: { title: "Build chart" } },
          operations: quark.manifest.operations.map((operation) => ({
            ...operation,
            outputSchema,
            card: "chart",
          })),
        },
      }));
      const document = "<!doctype html><title>Build chart</title>";
      const [quark] = charting;
      if (!quark) throw new Error("No fixture installed");
      await mkdir(join(quark.directory, "matter", "cards"), { recursive: true });
      await writeFile(join(quark.directory, "matter", "cards", "chart.html"), document);
      const { rpc, post } = await matter(charting, home);
      const initialize = await (
        await post("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "host", version: "1" },
        })
      ).json();
      expect(initialize.result.capabilities.extensions).toHaveProperty(
        "io.modelcontextprotocol/ui",
      );
      const { tools } = await rpc("tools/list");
      const chart = tools.find((tool: { name: string }) => tool.name === "matter_fixture_get");
      expect(chart._meta.ui).toEqual({ resourceUri: "ui://matter/fixture/chart" });
      expect((await rpc("resources/list")).resources).toEqual([
        {
          uri: "ui://matter/fixture/chart",
          name: "fixture-chart",
          title: "Fixture: Build chart",
          mimeType: "text/html;profile=mcp-app",
        },
      ]);
      expect((await rpc("resources/read", { uri: "ui://matter/fixture/chart" })).contents).toEqual([
        { uri: "ui://matter/fixture/chart", mimeType: "text/html;profile=mcp-app", text: document },
      ]);
      // A card the quark doesn't have, or another server's resource, is no document of Matter's.
      for (const uri of ["ui://matter/fixture/other", "ui://elsewhere/chart"]) {
        const refused = await (await post("resources/read", { uri })).json();
        expect(refused.error.code).toBe(-32602);
      }
    }),
);

it.live(
  "each outside client that connects gets a session of its own, which Matter forgets when it leaves",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      const ended: string[] = [];
      const { url, post } = await matter(installed, home, {
        outsideEnded: (session) => ended.push(session),
      });
      const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
      const initialize = () =>
        post("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        });
      const first = (await initialize()).headers.get("mcp-session-id");
      const second = (await initialize()).headers.get("mcp-session-id");
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(second).toMatch(/^[0-9a-f]{64}$/);
      expect(second).not.toBe(first);
      const list = (session?: string, method = "POST") =>
        fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session ? { "mcp-session-id": session } : {}),
          },
          ...(method === "POST"
            ? { body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }
            : {}),
        });
      expect((await list(first ?? "")).status).toBe(200);
      // A client that keeps no session isn't served: no two clients share an identity.
      expect(await (await list()).json()).toMatchObject({ id: 2, error: { code: -32000 } });
      // One Matter never gave, or forgot, has the client connect again.
      expect((await list("ab".repeat(32))).status).toBe(404);
      expect(ended).toEqual([]);
      expect((await list(first ?? "", "DELETE")).status).toBe(200);
      // Matter hears it ended, by an ID that isn't the session's secret key.
      expect(ended).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
      expect((await list(first ?? "")).status).toBe(404);
      expect((await list(second ?? "")).status).toBe(200);
    }),
);

it.live(
  "a client connected through a relay from before the update, which keeps no session, is told to start again, and nothing it asks runs",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root());
      await matter(installed, home);
      const { url } = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
      const endpoint = { url, token: (await readFile(join(home, "mcp-token"), "utf8")).trim() };
      /** What the client hears through main's relay (2026.11.03.21): a 200
       * answer as it is, and any other status as "Matter answered …". */
      const throughOldRelay = async (message: { id: number; method: string; params?: unknown }) => {
        const { status, text } = await Effect.runPromise(
          postToMatter(endpoint, { jsonrpc: "2.0", ...message }),
        );
        return status === 200
          ? JSON.parse(text)
          : {
              id: message.id,
              error: { code: -32000, message: `Matter answered ${status}: ${text}` },
            };
      };
      const restart =
        "Matter was updated: restart this agent's connection to Matter (start the agent again).";
      const called = await throughOldRelay({
        id: 1,
        method: "tools/call",
        params: { name: "matter_fixture_get", arguments: {} },
      });
      expect(JSON.parse(called.result.content[0].text)).toEqual({
        ok: false,
        code: "MATTER_UPDATED",
        message: restart,
      });
      expect(await throughOldRelay({ id: 2, method: "tools/list" })).toEqual({
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32000, message: restart },
      });
    }),
);

it.live("matter-quark's own commands call Matter in a session of their own, which they end", () =>
  Effect.promise(async () => {
    const { home, installed } = await fixture(await root());
    const ended: string[] = [];
    await matter(installed, home, { outsideEnded: (session) => ended.push(session) });
    const { url } = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
    const endpoint = { url, token: (await readFile(join(home, "mcp-token"), "utf8")).trim() };
    const session = await Effect.runPromise(beginSession(endpoint));
    const listed = await Effect.runPromise(
      postToMatter(
        endpoint,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { "mcp-session-id": session },
      ),
    );
    expect(listed.status).toBe(200);
    await Effect.runPromise(endSession(home, session));
    expect(ended).toHaveLength(1);
  }),
);

/** A person answers only after the endpoint has returned the task. */
function heldDecisions() {
  let answer: (value: { decision: "confirmed" | "cancelled" }) => void;
  return {
    ask: () => ({
      waiting: true as const,
      outcome: new Promise<{ decision: "confirmed" | "cancelled" }>((resolve) => {
        answer = resolve;
      }),
    }),
    answer: (decision: "confirmed" | "cancelled") => answer({ decision }),
  };
}

it.live(
  "a tool handler sees the ID its card is drawn under, with or without an engine call ID",
  () =>
    Effect.promise(async () => {
      const { home, installed } = await fixture(await root(), { operationMember: "toolCall" });
      const shown: UnderCall[] = [];
      const { supervisor } = await matter(
        installed.map((quark) => ({
          ...quark,
          manifest: {
            ...quark.manifest,
            cards: { identity: { title: "Call identity", running: true } },
            operations: quark.manifest.operations.map((operation) => ({
              ...operation,
              card: "identity",
            })),
          },
        })),
        home,
        { underCalls: (_to, under) => shown.push(under) },
      );
      const { url, agentToken } = await supervisor.mcpEndpoint();
      for (const meta of [{ "claudecode/toolUseId": "engine-call" }, {}]) {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${agentToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "matter_fixture_get",
              arguments: {},
              _meta: meta,
            },
          }),
        });
        const result = (await response.json()).result;
        expect(result.content[0].text).toEqual(expect.any(String));
        expect(result.content[0].text).toBe(shown.at(-1)?.id);
      }
    }),
);

it("mcp.json stores only url and reads mcp-token by its fixed name so a moved home works before first start, refusing tokenFile", async () => {
  const first = await tempFolder("mcp-rel-first");
  const moved = await tempFolder("mcp-rel-moved");
  const token = await Effect.runPromise(endpointToken(first));
  await Effect.runPromise(saveEndpoint(first, { url: "http://127.0.0.1:47123/mcp" }));
  expect(JSON.parse(await readFile(join(first, "mcp.json"), "utf8"))).toEqual({
    url: "http://127.0.0.1:47123/mcp",
  });
  await writeFile(join(moved, "mcp.json"), await readFile(join(first, "mcp.json"), "utf8"));
  await writeFile(join(moved, "mcp-token"), await readFile(join(first, "mcp-token"), "utf8"));
  expect(await Effect.runPromise(endpointCredentials(moved))).toEqual({
    url: "http://127.0.0.1:47123/mcp",
    token,
  });
  // An old mcp.json carrying tokenFile is refused.
  await writeFile(
    join(moved, "mcp.json"),
    JSON.stringify({ url: "http://127.0.0.1:47123/mcp", tokenFile: "mcp-token" }),
  );
  await expect(Effect.runPromise(endpointCredentials(moved))).rejects.toMatchObject({
    code: "HOME_FILE_UNREADABLE",
  });
});

/** Wait on the supervisor's state publications, including one already received. */
function untilHost(supervisor: Supervisor, status: string) {
  return untilState(supervisor, () => supervisor.state.hostStatus === status);
}
function untilState(supervisor: Supervisor, ready: () => boolean) {
  if (ready()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = supervisor.subscribe(() => {
      if (ready()) {
        unsubscribe();
        resolve();
      }
    });
  });
}
function untilEvent(emitter: EventEmitter, event: string, ready: () => boolean) {
  if (ready()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const observe = () => {
      if (ready()) {
        emitter.off(event, observe);
        resolve();
      }
    };
    emitter.on(event, observe);
  });
}
