import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { JsonValue } from "../../sdk/json.ts";
import type { ServerIdentity } from "../../sdk/mcp-apps.ts";
import type { EngineEvent, ReportedImage, ToolReport } from "./engine.ts";
import { identityOf, reachedBy } from "./mcp-apps.ts";
import { shownPath } from "./shown-path.ts";

/** Claude Code's tools that Matter draws as something other than a call: the
 * task list as the turn's plan, the plan-mode exit as the plan card, and a
 * subagent's hand-back as the result of the call that started it. */
const DRAWN_ELSEWHERE = new Set([
  "TodoWrite",
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "ExitPlanMode",
  "SubagentHandback",
]);

/** Whether a call of `name` shows as a call of its own. */
export function shownAsCall(name: string): boolean {
  return !DRAWN_ELSEWHERE.has(name);
}

/** Whether a call of `name` is of an MCP server's tool, as Claude names those. */
export const isMcpTool = (name: string) => name.startsWith("mcp__");

/** The MCP server and tool a call of `name` is, read from Claude Code's own
 * naming (`mcp__<server>__<tool>`, claudeToolName): the server ends at the
 * first separator, since a tool's name may hold `__` itself. */
export function mcpToolOf(name: string): { server: string; tool: string } | undefined {
  const [, server, tool] = /^mcp__([\w-]+?)__(.+)$/.exec(name) ?? [];
  return server !== undefined && tool !== undefined ? { server, tool } : undefined;
}

/** Claude's name for `server`'s tool `tool`: each normalized as Claude Code
 * normalizes them, any character outside [a-zA-Z0-9_-] an underscore, and a
 * claude.ai connector's name without its runs and ends of them. */
export function claudeToolName(server: string, tool: string): string {
  const normal = (name: string) => {
    const kept = name.replace(/[^a-zA-Z0-9_-]/g, "_");
    return name.startsWith("claude.ai ") ? kept.replace(/_+/g, "_").replace(/^_|_$/g, "") : kept;
  };
  return `mcp__${normal(server)}__${normal(tool)}`;
}

/** Where Claude Code's configuration declares a server, by its scope, as the person reads it. */
const DECLARED: Record<string, string> = {
  project: "the project's .mcp.json",
  local: "your settings for the project",
  user: "your settings",
  claudeai: "claude.ai",
  managed: "your organization's settings",
  enterprise: "your organization's settings",
};

/** Which server Claude Code's status says `server` is, in a session working
 * in `folder`: its scope and source, where its configuration came from (the
 * folder, for a project's or its local settings' server), the directory a
 * command runs in (the folder too), and how it is reached, without its
 * environment or headers. */
export function claudeServerIdentity(server: McpServerStatus, folder: string): ServerIdentity {
  const config = server.config;
  const scope = server.scope ?? null;
  const source = server.source ?? null;
  const inFolder = scope === "project" || scope === "local";
  const runs = config !== undefined && (config.type === undefined || config.type === "stdio");
  const declared = scope === null ? "Claude Code" : (DECLARED[scope] ?? scope);
  return identityOf(
    {
      scope,
      source,
      where: inFolder ? folder : null,
      directory: runs ? folder : null,
      reached: config ? transportOf(config) : null,
    },
    {
      declared: [declared, source && source !== scope ? source : "", inFolder ? folder : ""]
        .filter(Boolean)
        .join(" · "),
      reached: !config
        ? "Claude Code"
        : config.type === "claudeai-proxy"
          ? "claude.ai"
          : config.type === "sdk"
            ? "Claude Code"
            : reachedBy("url" in config ? { url: config.url } : { command: config.command }),
    },
  );
}

/** How a server's configuration reaches it, whole, for its digest. */
function transportOf(config: NonNullable<McpServerStatus["config"]>): JsonValue {
  switch (config.type) {
    case undefined:
    case "stdio":
      return { type: "stdio", command: config.command, args: config.args ?? [] };
    case "sdk":
      return { type: config.type, name: config.name };
    case "claudeai-proxy":
      return { type: config.type, url: config.url, id: config.id };
    default:
      return { type: config.type, url: config.url };
  }
}

/** The tools that start a subagent, whose task carries the subagent's life. */
export function startsSubagent(name: string): boolean {
  return name === "Agent" || name === "Task";
}

// Each tool's input as far as its title and diffs read it. Input that doesn't
// parse (still streaming, or a shape this version doesn't know) gets the
// tool's name as its title.
const inputs = {
  command: Schema.Struct({
    command: Schema.NonEmptyString,
    description: Schema.optional(Schema.NonEmptyString),
  }),
  read: Schema.Struct({ file_path: Schema.NonEmptyString, offset: Schema.optional(Schema.Int) }),
  write: Schema.Struct({ file_path: Schema.NonEmptyString, content: Schema.String }),
  edit: Schema.Struct({
    file_path: Schema.NonEmptyString,
    old_string: Schema.String,
    new_string: Schema.String,
  }),
  notebook: Schema.Struct({ notebook_path: Schema.NonEmptyString }),
  pattern: Schema.Struct({ pattern: Schema.NonEmptyString, path: Schema.optional(Schema.String) }),
  fetch: Schema.Struct({ url: Schema.NonEmptyString }),
  search: Schema.Struct({ query: Schema.NonEmptyString }),
  agent: Schema.Struct({ description: Schema.NonEmptyString }),
  skill: Schema.Struct({ skill: Schema.NonEmptyString }),
};

/** The command a shell call runs, once its input says it. */
export function commandOf(name: string, input: unknown): string | undefined {
  if (name !== "Bash" && name !== "PowerShell") return undefined;
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(inputs.command)(input));
  return parsed !== undefined ? parsed.command : undefined;
}

/** A subagent's call before its input has streamed: the tool's own name, "Agent",
 * would read as the agent the person is talking to. */
const SUBAGENT_TITLE = "Subagent";

/** What a call is, from its tool's name and input. MCP tools and tools this
 * version doesn't know keep their name as their title; an MCP tool says
 * which it is in `mcp`. */
export function callReport(name: string, input: unknown, folder: string): ToolReport {
  const mcp = mcpToolOf(name);
  const report: ToolReport = {
    title: name,
    toolKind: "other",
    input: JSON.stringify(input, null, 2),
    ...(mcp ? { mcp } : {}),
  };
  const parse = <T>(schema: Schema.Codec<T>) => {
    const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(schema)(input));
    return parsed !== undefined ? parsed : undefined;
  };
  switch (name) {
    case "Bash":
    case "PowerShell": {
      // Claude says what each command is for: that is its title, and the
      // command itself what it took. Until its input is whole, it runs a command.
      const bash = parse(inputs.command);
      return {
        ...report,
        toolKind: "execute",
        ...(bash
          ? { title: bash.description ?? bash.command, input: bash.command }
          : { title: "Run a command" }),
      };
    }
    case "Read": {
      const read = parse(inputs.read);
      if (!read) return { ...report, toolKind: "read" };
      return {
        ...report,
        title: `Read ${shownPath(read.file_path, folder)}`,
        toolKind: "read",
        locations: [{ path: read.file_path, ...(read.offset ? { line: read.offset } : {}) }],
      };
    }
    case "Write": {
      const write = parse(inputs.write);
      if (!write) return { ...report, toolKind: "edit" };
      return {
        ...report,
        title: `Write ${shownPath(write.file_path, folder)}`,
        toolKind: "edit",
        locations: [{ path: write.file_path }],
        diffs: [{ path: write.file_path, before: null, after: write.content }],
      };
    }
    case "Edit": {
      const edit = parse(inputs.edit);
      if (!edit) return { ...report, toolKind: "edit" };
      return {
        ...report,
        title: `Edit ${shownPath(edit.file_path, folder)}`,
        toolKind: "edit",
        locations: [{ path: edit.file_path }],
        diffs: [{ path: edit.file_path, before: edit.old_string, after: edit.new_string }],
      };
    }
    case "NotebookEdit": {
      const notebook = parse(inputs.notebook);
      if (!notebook) return { ...report, toolKind: "edit" };
      return {
        ...report,
        title: `Edit ${shownPath(notebook.notebook_path, folder)}`,
        toolKind: "edit",
        locations: [{ path: notebook.notebook_path }],
      };
    }
    case "Glob":
    case "Grep": {
      const search = parse(inputs.pattern);
      const where = search?.path ? ` in ${shownPath(search.path, folder)}` : "";
      return {
        ...report,
        toolKind: "search",
        ...(search
          ? { title: `${name === "Glob" ? "Find" : "Search"} ${search.pattern}${where}` }
          : {}),
      };
    }
    case "WebFetch": {
      const fetch = parse(inputs.fetch);
      return { ...report, toolKind: "fetch", ...(fetch ? { title: `Fetch ${fetch.url}` } : {}) };
    }
    case "WebSearch": {
      const search = parse(inputs.search);
      return {
        ...report,
        toolKind: "fetch",
        ...(search ? { title: `Search ${search.query}` } : {}),
      };
    }
    case "Agent":
    case "Task": {
      const agent = parse(inputs.agent);
      return { ...report, toolKind: "think", title: agent?.description ?? SUBAGENT_TITLE };
    }
    // Claude asking the person, whose card stands under it.
    case "AskUserQuestion":
      return { ...report, title: "Ask a question", toolKind: "other" };
    // Claude loading the tools it was told of by name, Matter's among them.
    case "ToolSearch":
      return { ...report, title: "Find tools", toolKind: "search" };
    case "Skill": {
      const skill = parse(inputs.skill);
      return { ...report, ...(skill ? { title: `Skill ${skill.skill}` } : {}) };
    }
    default:
      return report;
  }
}

/** A `tool_result` block as the SDK reports it. */
export interface ToolResult {
  content?: unknown;
  is_error?: boolean;
}

const textBlocks = Schema.Array(
  Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
);

const resultBlock = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("image"),
    source: Schema.Struct({
      type: Schema.Literal("base64"),
      media_type: Schema.String,
      data: Schema.String,
    }),
  }),
]);

/** An MCP call's result as its app reads it, from the `tool_result` the model
 * read: its text and images, in MCP's shape. Claude reports no structured
 * content of a call the model made, so an app gets none for it. */
export function mcpResult(result: ToolResult): JsonValue {
  const blocks =
    typeof result.content === "string"
      ? [{ type: "text" as const, text: result.content }]
      : Array.isArray(result.content)
        ? result.content
        : [];
  return {
    content: blocks.flatMap((block): JsonValue[] => {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(resultBlock)(block));
      if (parsed === undefined) return [];
      const one = parsed;
      return one.type === "text"
        ? [{ type: "text", text: one.text }]
        : [{ type: "image", data: one.source.data, mimeType: one.source.media_type }];
    }),
    ...(result.is_error ? { isError: true } : {}),
  };
}

/** A result's own text: a string, or its text blocks. */
function resultText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  const blocks = Option.getOrUndefined(Schema.decodeUnknownOption(textBlocks)(content));
  if (blocks === undefined) return undefined;
  const texts = blocks.flatMap((block) =>
    block.type === "text" && block.text !== undefined ? [block.text] : [],
  );
  return texts.length ? texts.join("\n") : undefined;
}

// The structured outputs whose text reads better than the model's: a read
// without its line numbers and reminders, a command's streams, a subagent's
// report without its trailer.
const readOutput = Schema.Struct({
  type: Schema.Literal("text"),
  file: Schema.Struct({ content: Schema.String }),
});
const commandOutput = Schema.Struct({ stdout: Schema.String, stderr: Schema.String });
/** A subagent's report handed back through its SubagentHandback call, which
 * its call's result and its end carry; the text it had for the model only
 * says where the report went. */
const handback = Schema.Struct({ text: Schema.String, warning: Schema.optional(Schema.String) });

/** A handed-back report as the person reads it: its warning, when auto
 * mode's review flagged it, above it. */
export function handbackText(report: unknown): string | undefined {
  const read = Option.getOrUndefined(Schema.decodeUnknownOption(handback)(report));
  if (read === undefined) return undefined;
  const { text, warning } = read;
  return warning ? `${warning}\n\n${text}` : text;
}

const agentOutput = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("completed"),
    content: textBlocks,
    handbackReport: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({ status: Schema.Literal("async_launched") }),
]);

/** What a call's result adds: how it ended, its output, and the pictures it
 * holds, a picture read or any tool's image blocks. `structured` is the
 * SDK's `tool_use_result`, the tool's own output object. */
export function resultReport(name: string, result: ToolResult, structured: unknown): ToolReport {
  const images = resultImages(result.content);
  return {
    status: result.is_error ? "failed" : "completed",
    ...outputOf(name, result, structured),
    ...(images.length ? { images } : {}),
  };
}

/** A result's output: its structured output's text, where that reads better. */
function outputOf(name: string, result: ToolResult, structured: unknown): { output?: string } {
  if (!result.is_error) {
    const output = structuredText(name, structured);
    // A subagent sent to run on its own has no output here: its report
    // arrives with its end.
    if (output === null) return {};
    if (output !== undefined) return { output };
  }
  const output = resultText(result.content);
  return output !== undefined ? { output } : {};
}

/** A result's image blocks, in order. */
function resultImages(content: unknown): ReportedImage[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(resultBlock)(block));
    return parsed !== undefined && parsed.type === "image" ? [{ base64: parsed.source.data }] : [];
  });
}

/** The structured output's text; null when there is none to show yet. */
function structuredText(name: string, structured: unknown): string | null | undefined {
  switch (name) {
    case "Read": {
      const read = Option.getOrUndefined(Schema.decodeUnknownOption(readOutput)(structured));
      return read?.file.content ? read.file.content : undefined;
    }
    case "Bash":
    case "PowerShell": {
      const command = Option.getOrUndefined(Schema.decodeUnknownOption(commandOutput)(structured));
      if (command === undefined) return undefined;
      const { stdout, stderr } = command;
      return stdout && stderr ? `${stdout}\n${stderr}` : stdout || stderr;
    }
    case "Agent":
    case "Task": {
      const agent = Option.getOrUndefined(Schema.decodeUnknownOption(agentOutput)(structured));
      if (agent === undefined) return undefined;
      if (agent.status === "async_launched") return null;
      return handbackText(agent.handbackReport) ?? resultText(agent.content);
    }
    default:
      return undefined;
  }
}

type PlanStep = Extract<EngineEvent, { kind: "plan" }>["steps"][number];
const stepStatus = Schema.Literals(["pending", "in_progress", "completed"]);

const todoInput = Schema.Struct({
  todos: Schema.Array(
    Schema.Struct({ content: Schema.String, status: stepStatus, activeForm: Schema.String }),
  ),
});
const taskCreate = Schema.Struct({
  input: Schema.Struct({ subject: Schema.String, activeForm: Schema.optional(Schema.String) }),
  output: Schema.Struct({ task: Schema.Struct({ id: Schema.String }) }),
});
const taskUpdate = Schema.Struct({
  input: Schema.Struct({
    taskId: Schema.String,
    subject: Schema.optional(Schema.String),
    activeForm: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Union([stepStatus, Schema.Literal("deleted")])),
  }),
  output: Schema.Struct({ success: Schema.Literal(true) }),
});
const taskList = Schema.Struct({
  tasks: Schema.Array(
    Schema.Struct({ id: Schema.String, subject: Schema.String, status: stepStatus }),
  ),
});

interface Task {
  subject: string;
  activeForm?: string;
  status: PlanStep["status"];
}

/**
 * The session's task list, from Claude Code's task tools: TodoWrite gives
 * the whole list at once, the Task tools change it a task at a time and say
 * what they did in their structured output. Each change that lands is the
 * plan as it now is.
 */
export class TaskList {
  private tasks = new Map<string, Task>();

  /** A task tool's call and its structured output; the steps when it changed the list. */
  apply(name: string, input: unknown, output: unknown): PlanStep[] | undefined {
    switch (name) {
      case "TodoWrite": {
        const todo = Option.getOrUndefined(Schema.decodeUnknownOption(todoInput)(input));
        if (todo === undefined) return undefined;
        this.tasks = new Map(
          todo.todos.map((entry, index) => [
            String(index),
            { subject: entry.content, activeForm: entry.activeForm, status: entry.status },
          ]),
        );
        return this.steps();
      }
      case "TaskCreate": {
        const created = Option.getOrUndefined(
          Schema.decodeUnknownOption(taskCreate)({ input, output }),
        );
        if (created === undefined) return undefined;
        const { subject, activeForm } = created.input;
        this.tasks.set(created.output.task.id, {
          subject,
          ...(activeForm ? { activeForm } : {}),
          status: "pending",
        });
        return this.steps();
      }
      case "TaskUpdate": {
        const updated = Option.getOrUndefined(
          Schema.decodeUnknownOption(taskUpdate)({ input, output }),
        );
        if (updated === undefined) return undefined;
        const { taskId, status, subject, activeForm } = updated.input;
        const task = this.tasks.get(taskId);
        if (!task) return undefined;
        if (status === "deleted") this.tasks.delete(taskId);
        else
          this.tasks.set(taskId, {
            subject: subject ?? task.subject,
            ...((activeForm ?? task.activeForm)
              ? { activeForm: activeForm ?? task.activeForm }
              : {}),
            status: status ?? task.status,
          });
        return this.steps();
      }
      case "TaskList": {
        const listed = Option.getOrUndefined(Schema.decodeUnknownOption(taskList)(output));
        if (listed === undefined) return undefined;
        this.tasks = new Map(
          listed.tasks.map((task) => [
            task.id,
            {
              subject: task.subject,
              activeForm: this.tasks.get(task.id)?.activeForm,
              status: task.status,
            },
          ]),
        );
        return this.steps();
      }
      default:
        return undefined;
    }
  }

  /** A running task reads as what is being done now. */
  private steps(): PlanStep[] {
    return [...this.tasks.values()].map((task) => ({
      content: task.status === "in_progress" && task.activeForm ? task.activeForm : task.subject,
      status: task.status,
    }));
  }
}
