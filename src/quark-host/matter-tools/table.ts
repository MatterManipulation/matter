import { readdir, readFile } from "node:fs/promises";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { EngineCall } from "../../agent/protocol.ts";
import type { Home } from "../../home/home.ts";
import { inputJsonSchema, listedJsonSchema } from "../../sdk/build/wire-json-schema.ts";
import { type CodedFailure, matterFailure } from "../../sdk/coded-error.ts";
import type { MatterState } from "../../sdk/contracts.ts";
import type { Caller } from "../callers.ts";
import type { DeadlineWheel } from "../deadline-wheel.ts";
import type { Gluons } from "../gluon-hub.ts";
import type { JsonCheck } from "../json-check.ts";
import type { AskContext, MainRequests, Windows } from "../ports.ts";
import type { quarkGuide } from "../quark-guide.ts";
import { QuarkStates } from "../quark-states.ts";
import type { QuarksStarting } from "../quark-tools.ts";
import type { Scripts } from "../scripts.ts";
import type { Tasks } from "../tasks.ts";
import type { AgentSkillsRoot } from "./personal-skills.ts";

/** The quarks' own tools as one MCP request reaches them. Matter's
 * quark-call tool takes exactly the path a call of the tool itself takes. */
export interface QuarkTools {
  readonly list: (quark: string) => Effect.Effect<Tool[], CodedFailure | QuarksStarting>;
  /** One of them, by its name apart from its quark. */
  readonly one: (
    quark: string,
    operation: string,
  ) => Effect.Effect<Tool, CodedFailure | QuarksStarting>;
  readonly call: (
    quark: string,
    operation: string,
    input: unknown,
  ) => Effect.Effect<CallToolResult>;
}

/** One MCP request, as Matter's tools serve it. */
export interface McpRequest {
  /** The quarks' tools as this request reaches them. */
  readonly quarks: QuarkTools;
  readonly caller: Caller;
  /** The agent behind the request, as a card it raises names it and where it draws. */
  readonly asker?: AskContext["asker"];
  /** Its engine lists Matter's tools again once they move (`TOOLS_FOLLOW_HEADER`). */
  readonly follows?: true;
  /** The engine's own name for this call, where its request gives one. */
  readonly engineCall?: EngineCall;
  /** Told once the call goes on as a task (`asTask`), so a computer's call
   * through the door returns its task identity beside its text. */
  readonly becameTask?: (task: {
    readonly id: string;
    readonly status: "running" | "waiting";
  }) => Effect.Effect<void>;
}

/** What Matter's tools are served with, made once with their layer. */
export interface ToolKit {
  readonly home: string;
  /** The bound of each request of main's, paused while the person decides. */
  readonly wheel: DeadlineWheel;
  readonly guide: ReturnType<typeof quarkGuide>;
  /** Checks the params an agent opens a view with against the view's own. */
  readonly params: JsonCheck;
}

/** The services Matter's tools run over. */
export type ToolServices =
  | MainRequests
  | Windows
  | Gluons
  | QuarkStates
  | Tasks
  | Scripts
  | Home
  | AgentSkillsRoot;

/** One of Matter's own tools: what agents see listed, and its Effect. */
export interface MatterTool<Input, Failure> {
  readonly description: string;
  /** What the tool takes: agents see it as the tool's inputSchema, and every
   * call is decoded with it before the tool runs. */
  readonly input: Schema.Codec<Input, unknown>;
  /** What to do about refused input, where the inputSchema doesn't show the way. */
  readonly inputGuidance?: string;
  readonly annotations: Tool["annotations"];
  /** How long a call may take, when longer than a quark call's deadline. */
  readonly deadlineMs?: number;
  /** The tool puts Matter's own card to the person, over trusted IPC, on
   * every call that acts, and refuses before acting otherwise: the mode asks
   * nothing more of it (`askingTools`), but in the read-only mode. A tool may
   * leave out the card where its handler proves the person approved just that
   * before, and its mark says so. Listed as
   * `_meta["matter/asksThePerson"]`. True only of such a tool: each mark says
   * which handler asks, and how it was checked. */
  readonly asksThePerson?: true;
  /** The call, failing only with what the entry declares: each failure is
   * the agent's coded answer, or a plain error an unexpected one was. */
  readonly run: (
    input: Input,
    request: McpRequest,
    kit: ToolKit,
  ) => Effect.Effect<CallToolResult, Failure, ToolServices>;
}

/** A tool of Matter's that fails with `Failure` and nothing else: its
 * Effect failing with another class doesn't compile. */
export const matterTool =
  <Failure>() =>
  <Input>(tool: MatterTool<Input, Failure>): MatterTool<Input, Failure> =>
    tool;

/** A tool's input as agents see it listed, written as a quark's is
 * (`inputJsonSchema`), without the dialect's name, which no client reads and
 * every tool would repeat. */
export const toolSchema = (input: Schema.Constraint, name: string) => {
  const fields = input.ast._tag === "Objects" ? input.ast.propertySignatures.length : 1;
  const { $schema: _dialect, ...shape } = inputJsonSchema(input, fields, name);
  return listedJsonSchema(shape) as Tool["inputSchema"];
};

/** A skill file couldn't be read; its path and the system's reason stay
 * in the agent's guidance, and the original failure stays as its cause. */
export class FileUnreadable extends matterFailure<FileUnreadable>()("FILE_UNREADABLE", {
  fields: { reason: Schema.String, cause: Schema.Defect() },
  unsent: ["reason"],
  message: "The quark's skill couldn't be read.",
  agentGuidance: ({ reason }) =>
    `Check the installed skill file and folder before trying matter_skill again.\n${reason}`,
  guidance: "Ask your agent to check the quark.",
}) {}
const unreadable = (path: string) => (error: unknown) =>
  new FileUnreadable({
    reason: `${path}: ${error instanceof Error ? error.message : String(error)}`,
    cause: error,
  });

export const readText = (path: string) =>
  Effect.tryPromise({
    try: (signal) => readFile(path, { encoding: "utf8", signal }),
    catch: unreadable(path),
  });

export const listFolder = (path: string) =>
  Effect.tryPromise({ try: () => readdir(path), catch: unreadable(path) });

/** Matter's state as agents read it: as it is published, a failure standing over it. */
export const publishedState: Effect.Effect<MatterState, never, QuarkStates> = QuarkStates.use(
  (states) => SubscriptionRef.get(states.state),
);
