import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough, Readable } from "node:stream";
import type {
  AgentInfo,
  CanUseTool,
  FastModeState,
  McpServerStatus,
  ModelInfo,
  Options,
  SDKMessage,
  SDKRateLimitInfo,
  SDKUserMessage,
  SlashCommand,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { type ClaudeDriverDeps, claudeDriver } from "../src/agent/drivers/claude.ts";
import type { Sdk } from "../src/agent/drivers/claude-sdk.ts";
import { ClaudeStream, type StreamHost } from "../src/agent/drivers/claude-stream.ts";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  EngineEvent,
  SteerOutcome,
  TurnEnd,
} from "../src/agent/drivers/engine.ts";
import { type Ended, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { run, type TestHost, testDriver } from "./claude-effect.ts";
import { sdkSource } from "./fake-engine.ts";

/** An app's call its conversation lets go. */

export const go = async () => {};

/** A recorded session, step by step: what the SDK said, and what Matter did
 * in between. Recorded from real runs, trimmed to what the driver reads. */
export type Step =
  | { sdk: SDKMessage }
  | { wrote: string; as: "prompt" | "steer" | "command" }
  | { asks: { tool: string; call: string; task?: string; input: Record<string, unknown> } }
  | { interrupt: true }
  | { receipt: string[] };

export function fixture(name: string): Step[] {
  const file = new URL(`./fixtures/claude-driver/${name}.jsonl`, import.meta.url);
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Step);
}

/** Everything a stream said, in order. */
export type Said =
  | { event: EngineEvent }
  | { started: string; message?: string }
  | { turnEnded: string; end: TurnEnd }
  | { dropped: string; code: string }
  | { steerSettled: string; outcome: SteerOutcome["kind"] }
  | { commandEnded: string; end: TurnEnd }
  | { log: string };

/** The turns that started, in order. */
export const startedIn = (said: Said[]) =>
  said.flatMap((entry) => ("started" in entry ? [entry.started] : []));

export function listening(more: Partial<StreamHost> = {}) {
  const said: Said[] = [];
  const host: StreamHost = {
    ...more,
    event: (event) =>
      said.push(
        event.kind === "turn-started"
          ? { started: event.turn, ...(event.message ? { message: event.message } : {}) }
          : event.kind === "turn-ended"
            ? { turnEnded: event.turn, end: event.end }
            : { event },
      ),
    promptDropped: (dropped, code) => said.push({ dropped, code }),
    steerSettled: (steerSettled, outcome) => said.push({ steerSettled, outcome }),
    commandEnded: (commandEnded, end) => said.push({ commandEnded, end }),
    log: (log) => said.push({ log }),
  };
  return { said, stream: new ClaudeStream(host, "/work", "default") };
}

/** Feeds a recorded session to a stream as the driver does. Matter's
 * prompts are its turns `turn-1`, `turn-2`…; its steers, messages `steer-1`… */
export function replay(steps: Step[], { said, stream } = listening()) {
  let prompts = 0;
  let steers = 0;
  for (const step of steps) {
    if ("sdk" in step) stream.read(step.sdk);
    else if ("wrote" in step) {
      if (step.as === "prompt") stream.prompted(step.wrote, `turn-${++prompts}`);
      else if (step.as === "steer") stream.steered(step.wrote, `steer-${++steers}`);
      else stream.commanded(step.wrote);
    } else if ("asks" in step)
      stream.asks(step.asks.call, step.asks.tool, step.asks.input, step.asks.task);
    else if ("interrupt" in step) stream.interrupting();
    else stream.interrupted(step.receipt);
  }
  return said;
}

export const events = <K extends EngineEvent["kind"]>(said: Said[], kind: K) =>
  said.flatMap((entry) =>
    "event" in entry && entry.event.kind === kind
      ? [entry.event as Extract<EngineEvent, { kind: K }>]
      : [],
  );
export const text = (pieces: { delta: string }[]) => pieces.map((piece) => piece.delta).join("");
export const position = (said: Said[], match: (entry: Said) => boolean) => said.findIndex(match);

export function streamedThenCompleted(streamed: string, completed: string): SDKMessage[] {
  const base = { session_id: "s", parent_tool_use_id: null };
  return [
    {
      ...base,
      type: "stream_event",
      uuid: "e1",
      event: { type: "message_start", message: { id: "m1" } },
    },
    {
      ...base,
      type: "stream_event",
      uuid: "e2",
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    },
    {
      ...base,
      type: "stream_event",
      uuid: "e3",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: streamed },
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a1",
      message: { id: "m1", content: [{ type: "text", text: completed }] },
    },
  ] as unknown as SDKMessage[];
}

export const frame = {
  echo: (uuid: string) =>
    ({
      type: "user",
      uuid,
      session_id: "s",
      parent_tool_use_id: null,
      isReplay: true,
      message: { role: "user", content: "words" },
    }) as unknown as SDKMessage,
  result: (taken: string[], terminal?: "aborted_tools") =>
    ({
      type: "result",
      subtype: terminal ? "error_during_execution" : "success",
      uuid: randomUUID(),
      session_id: "s",
      is_error: terminal !== undefined,
      stop_reason: "end_turn",
      result: "",
      errors: [],
      ...(terminal ? { terminal_reason: terminal } : {}),
      user_message_uuids: taken,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    }) as unknown as SDKMessage,
  call: (id: string, name: string, parent: string | null = null) =>
    ({
      type: "assistant",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: parent,
      message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input: {} }] },
    }) as unknown as SDKMessage,
  returned: (id: string) =>
    ({
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
    }) as unknown as SDKMessage,
  said: (text: string, parent: string) =>
    ({
      type: "assistant",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: parent,
      message: { id: `m-${randomUUID()}`, content: [{ type: "text", text }] },
    }) as unknown as SDKMessage,
  task: (subtype: "task_started" | "task_notification", run: string, call: string) =>
    ({
      type: "system",
      subtype,
      uuid: randomUUID(),
      session_id: "s",
      task_id: "task-1",
      run_id: run,
      tool_use_id: call,
      description: "Echo",
      status: "completed",
      summary: `ended ${run}`,
      output_file: "",
    }) as unknown as SDKMessage,
};

export const ownWork = (text: string) =>
  ({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    message: { id: `m-${randomUUID()}`, content: [{ type: "text", text }] },
  }) as unknown as SDKMessage;

export const limit = (info: SDKRateLimitInfo & Record<string, unknown>): SDKMessage => ({
  type: "rate_limit_event",
  uuid: randomUUID(),
  session_id: "s",
  rate_limit_info: info,
});

export function fakeEngine({
  commands = [],
  agents = [],
  models = [{ value: "default", displayName: "Default", description: "" }],
  fast,
  init,
  sessions = [],
  usage = async () => ({ totalTokens: 1000, maxTokens: 200000 }),
  servers = [],
  resources = {},
  mcpCall,
  reconnect = async () => {},
  stopTask = async () => {},
}: {
  commands?: SlashCommand[];
  agents?: AgentInfo[];
  models?: ModelInfo[];
  /** Fast mode as the engine reports it when the session starts. */
  fast?: FastModeState;
  init?: () => Promise<never>;
  /** The sessions Claude Code keeps for the folder. */
  sessions?: string[];
  usage?: () => Promise<{ totalTokens: number; maxTokens: number }>;
  /** Its MCP servers, with their tools' `_meta`, as `mcpServerStatus` says. */
  /** Its MCP servers, or how a status reading goes, which may throw. */
  servers?: McpServerStatus[] | (() => McpServerStatus[]);
  /** What `readMcpResource` serves, by server and URI. */
  resources?: Record<
    string,
    { uri: string; mimeType?: string; text: string; _meta?: Record<string, unknown> }
  >;
  /** What an `mcp_call` answers. */
  mcpCall?: (request: { tool: string; arguments: object }) => unknown;
  /** How `reconnectMcpServer` goes, which may throw. */
  reconnect?: (server: string) => Promise<void>;
  stopTask?: (task: string) => Promise<void>;
} = {}) {
  const said: { message: SDKMessage; done(): void }[] = [];
  let failure: Error | undefined;
  let wake = () => {};
  const written: SDKUserMessage[] = [];
  const writes = new Map<number, ReturnType<typeof Deferred.makeUnsafe<SDKUserMessage>>>();
  let options: Options | undefined;
  const calls: unknown[][] = [];
  const state = { started: false, closed: false };
  const query: Sdk["query"] = ({ prompt, options: given }) => {
    options = given;
    state.started = true;
    given.spawnClaudeCodeProcess?.({
      command: "/claude",
      args: [],
      env: {},
      signal: new AbortController().signal,
    });
    void (async () => {
      for await (const message of prompt) {
        written.push(message);
        const waiting = writes.get(written.length);
        if (waiting) Deferred.doneUnsafe(waiting, Effect.succeed(message));
      }
    })();
    return {
      async *[Symbol.asyncIterator]() {
        // Closing ends the stream, as the SDK's own does.
        while (!state.closed) {
          const entry = said.shift();
          if (entry) {
            yield entry.message;
            entry.done();
          } else if (failure) throw failure;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      },
      stopTask: async (task: string) => {
        calls.push(["stopTask", task]);
        await stopTask(task);
      },
      initializationResult:
        init ??
        (async () => ({
          commands,
          agents,
          output_style: "default",
          available_output_styles: [],
          models,
          account: { email: "session@example.com", organization: "Private" },
          ...(fast ? { fast_mode_state: fast } : {}),
        })),
      getContextUsage: () => usage() as never,
      interrupt: async () => ({ still_queued: [] }),
      setPermissionMode: async (mode: string) => void calls.push(["setPermissionMode", mode]),
      setModel: async () => {},
      applyFlagSettings: async (settings: object) =>
        void calls.push(["applyFlagSettings", settings]),
      close: () => {
        state.closed = true;
        wake();
      },
      mcpServerStatus: async () => (typeof servers === "function" ? servers() : servers),
      reconnectMcpServer: async (server: string) => {
        calls.push(["reconnectMcpServer", server]);
        await reconnect(server);
      },
      readMcpResource: async (server: string, uri: string) => {
        // As Claude Code does, it reads only from a server that is connected.
        const listed = (typeof servers === "function" ? servers() : servers).find(
          (each) => each.name === server,
        );
        if (listed && listed.status !== "connected")
          throw new Error(`MCP server ${server} is not connected (status: ${listed.status})`);
        const found = resources[`${server} ${uri}`];
        if (!found) throw new Error(`${server} has no ${uri}`);
        return { contents: [found] };
      },
      request: async (request: { subtype: "mcp_call"; tool: string; arguments: object }) => {
        calls.push(["mcp_call", request.tool, request.arguments]);
        return { response: mcpCall?.(request) };
      },
    };
  };
  return {
    sdk: {
      query,
      getSessionInfo: async (id: string) => (sessions.includes(id) ? { sessionId: id } : undefined),
    },
    written,
    writtenAt(count: number) {
      const message = written[count - 1];
      if (message) return Effect.succeed(message);
      const done = writes.get(count) ?? Deferred.makeUnsafe<SDKUserMessage>();
      writes.set(count, done);
      return Deferred.await(done);
    },
    waitWritten(count: number) {
      const message = written[count - 1];
      if (message) return Promise.resolve(message);
      const done = Deferred.makeUnsafe<SDKUserMessage>();
      writes.set(count, done);
      return run(Deferred.await(done));
    },
    calls,
    state,
    /** What the driver started Claude Code with. */
    get options() {
      return options;
    },
    get canUseTool(): CanUseTool {
      if (!options?.canUseTool) throw new Error("not open");
      return options.canUseTool;
    },
    say(...messages: object[]) {
      const done = messages.map(
        (message) =>
          new Promise<void>((resolve) =>
            said.push({ message: message as SDKMessage, done: resolve }),
          ),
      );
      wake();
      return Promise.all(done);
    },
    fail(error: Error) {
      failure = error;
      wake();
    },
  };
}

const readers = new WeakMap<EngineEvent[], ((event: EngineEvent) => void)[]>();
export function waitEvent(events: EngineEvent[], predicate: (event: EngineEvent) => boolean) {
  const found = events.find(predicate);
  if (found) return Promise.resolve(found);
  const done = Deferred.makeUnsafe<EngineEvent>();
  const hear = (event: EngineEvent) => {
    if (predicate(event)) {
      Deferred.doneUnsafe(done, Effect.succeed(event));
    }
  };
  const listeners = readers.get(events) ?? [];
  readers.set(events, [...listeners, hear]);
  return run(Deferred.await(done));
}

export function hostFor(
  answer: (request: ApprovalRequest) => ApprovalAnswer = () => ({ cancelled: true }),
) {
  const events: EngineEvent[] = [];
  const approvals: ApprovalRequest[] = [];
  const ended: string[] = [];
  const finished = new Map<string, ReturnType<typeof Deferred.makeUnsafe<void>>>();
  const host: TestHost = {
    event: (event) => {
      events.push(event);
      for (const hear of readers.get(events) ?? []) hear(event);
      if (event.kind === "turn-ended") {
        const done = finished.get(event.turn);
        if (done) void run(Deferred.succeed(done, undefined));
      }
    },
    approve: async (request) => {
      approvals.push(request);
      return answer(request);
    },
    ask: async () => ({ action: "cancel" }),
    ended: (reason) => ended.push(reason),
  };
  /** How `turn` ended, once the engine says. */
  const end = async (turn: string) => {
    if (!events.some((event) => event.kind === "turn-ended" && event.turn === turn)) {
      const done = Deferred.makeUnsafe<void>();
      finished.set(turn, done);
      await run(Deferred.await(done));
    }
    const ended = events.find((event) => event.kind === "turn-ended" && event.turn === turn);
    return ended?.kind === "turn-ended" ? ended.end : undefined;
  };
  return { host, events, approvals, ended, end };
}

/** A process as Matter's launcher hands it over: it prints what it is given
 * and exits, or, given nothing, prints nothing until it is ended. */
class FakeProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout: Readable;
  killed = false;
  exitCode: number | null = null;
  looks = 0;
  /** Ended with every process it started, as the launcher's `end` does. */
  ended = false;
  readonly exited = Deferred.makeUnsafe<Ended>();
  constructor(output: string | undefined) {
    super();
    this.stdout = output === undefined ? new PassThrough() : Readable.from([output]);
    this.stdout.once("end", () =>
      Deferred.doneUnsafe(this.exited, Exit.succeed({ code: 0, signal: null })),
    );
  }
  kill() {
    this.killed = true;
    return true;
  }
  async track() {
    this.looks += 1;
  }
  async end() {
    this.ended = true;
  }
}

/** Matter's launcher, with Claude Code saying `status` when asked who is
 * signed in, or, `silent`, saying nothing. A session's own process stays. */
function launcher(status: object | "silent" = { loggedIn: true, email: "person@example.com" }) {
  const started: FakeProcess[] = [];
  return {
    started,
    spawn: (options: SpawnOptions) => {
      const auth = options.args[0] === "auth";
      const child = new FakeProcess(
        !auth || status === "silent" ? undefined : JSON.stringify(status),
      );
      started.push(child);
      return child;
    },
  };
}

export const START = {
  folder: "/work",
  endpoint: { url: "http://matter", token: "t" },
  choices: {},
};

export function driverWith(
  engine: ReturnType<typeof fakeEngine>,
  status?: object | "silent",
  more: Partial<ClaudeDriverDeps> = {},
) {
  const processes = launcher(status);
  const launchService: EngineLauncher["Service"] = {
    launch: (options) =>
      Effect.gen(function* () {
        const child = processes.spawn({
          ...options,
          args: [...options.args],
          env: { ...options.env },
          signal: new AbortController().signal,
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => child.end()));
        return {
          output: Stream.fromAsyncIterable(child.stdout, () => undefined).pipe(
            Stream.map((data) => Buffer.from(data)),
            Stream.orDie,
          ),
          write: (data: string | Uint8Array) =>
            Effect.sync(() => {
              child.stdin.write(data);
            }),
          exited: Deferred.await(child.exited),
          track: Effect.promise(() => child.track()),
        };
      }),
  };
  const driver = Effect.runSync(
    claudeDriver({
      executable: "/claude",
      version: "2.1.319",
      env: {},
      identifying: Semaphore.makeUnsafe(1),
      sdk: sdkSource(engine.sdk),
      // No organisation's MCP policy, whatever the machine running the tests has.
      managedMcp: "/no-managed-mcp/managed-mcp.json",
      linkSkills: Effect.void,
      ...more,
    }).pipe(Effect.provideService(EngineLauncher, launchService)),
  );
  return { driver: testDriver(driver, engine), engineDriver: driver, processes };
}

export async function opened(
  mode = "default",
  answer?: (request: ApprovalRequest) => ApprovalAnswer,
  engine = fakeEngine(),
) {
  const { host, ...seen } = hostFor(answer);
  const { driver, processes } = driverWith(engine);
  const session = await driver.open({ ...START, mode }, host);
  return { engine, session, processes, ...seen };
}

export { flushSdk } from "./claude-effect.ts";
export const asked = (toolUseID: string) => ({
  signal: new AbortController().signal,
  toolUseID,
  requestId: `r-${toolUseID}`,
});
