import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ownWords, type QuestionField } from "../../sdk/agent-questions.ts";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
  DECLINED_TO_ANSWER,
  type EngineEvent,
  type QuestionReply,
  type QuestionRequest,
  questionWords,
} from "./engine.ts";
import type { Event, FormField } from "./opencode-wire.ts";

type Asked = Extract<Event, { type: "permission.asked" }>["data"];
type Form = Extract<Event, { type: "form.created" }>["data"]["form"];

/** What OpenCode's built-in actions are, as Matter shows a step. */
const KINDS: Record<string, NonNullable<ApprovalRequest["toolKind"]>> = {
  shell: "execute",
  read: "read",
  write: "edit",
  edit: "edit",
  patch: "edit",
  glob: "search",
  grep: "search",
  list: "search",
  webfetch: "fetch",
  websearch: "fetch",
};
export const toolKindOf = (name: string) => KINDS[name] ?? "other";

const TITLES: Record<string, string> = {
  shell: "Run a command",
  edit: "Change files",
  read: "Read a file",
  external_directory: "Reach outside the conversation's folder",
  webfetch: "Fetch a page",
  websearch: "Search the web",
  question: "Ask you a question",
  subagent: "Start a subagent",
};

export const field = (input: unknown, key: string) => {
  const value = (input as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
};

/** The MCP tool an action names: OpenCode names a server's tool's action
 * `<server>_<tool>`, so the server is the longest of the session's servers
 * the action starts with, followed by `_`. The list of servers is
 * structured; only the join is a rule, and a tool of no listed server is
 * none of theirs. */
export function mcpOf(
  action: string,
  servers: readonly string[],
): { server: string; tool: string } | undefined {
  const server = servers
    .filter((name) => action.startsWith(`${name}_`) && action.length > name.length + 1)
    .sort((a, b) => b.length - a.length)[0];
  return server ? { server, tool: action.slice(server.length + 1) } : undefined;
}

/** OpenCode's own action for a call that reaches outside the session's folder. */
const OUTSIDE = "external_directory";
const ALLOW = "once";
const DECLINE = "reject";

/** The request OpenCode's `asked` is, on the call `call` names when Matter
 * reported it, in a session whose folder is `folder`. Only allowing once is
 * offered: OpenCode's "always" saves a rule in its own store, beyond Matter's
 * modes and past this conversation. `called` is the call's input, where Matter
 * heard it: a command's line, which OpenCode names only in parts, and an MCP
 * call's whole input, which its request leaves out. */
export function approvalOf(
  asked: Asked,
  call: string | undefined,
  servers: readonly string[],
  folder: string,
  called?: unknown,
): ApprovalRequest {
  const mcp = mcpOf(asked.action, servers);
  const patches = filePatches(asked.metadata);
  const resources = asked.resources.filter((resource) => resource !== "*");
  const line = asked.action === "shell" ? field(called, "command") : undefined;
  const whole = mcp && called !== undefined ? JSON.stringify(called, null, 2) : undefined;
  const input = patches ?? line ?? whole ?? (resources.length ? resources.join("\n") : undefined);
  return {
    id: asked.id,
    ...(call ? { call } : {}),
    title: mcp
      ? `Use ${mcp.tool} from ${mcp.server}`
      : (TITLES[asked.action] ?? `Use ${asked.action}`),
    ...(mcp ? { server: mcp.server, mcp } : {}),
    toolKind: mcp ? "other" : toolKindOf(asked.action),
    ...(input ? { input } : {}),
    // Its resources are where, outside the session's folder.
    ...(asked.action === OUTSIDE ? { outside: folder } : {}),
    options: [
      { id: ALLOW, name: "Allow", kind: "allow_once" },
      { id: DECLINE, name: "Decline", kind: "reject_once" },
    ],
  };
}

/** The unified patches an edit's request carries, one per file. */
function filePatches(metadata: Asked["metadata"]): string | undefined {
  const files = metadata?.files;
  if (!Array.isArray(files)) return undefined;
  const patches = files.flatMap((file: unknown) =>
    typeof file === "object" && file !== null && "patch" in file && typeof file.patch === "string"
      ? [file.patch]
      : [],
  );
  return patches.length ? patches.join("\n") : undefined;
}

/** What OpenCode is told for Matter's answer. A decline always carries
 * words: OpenCode stops the whole turn on one without, which is Cancel's. */
export function replyOf(answer: ApprovalAnswer): { decision: string; message?: string } {
  if ("cancelled" in answer) return { decision: DECLINE };
  if (answer.option === ALLOW) return { decision: ALLOW };
  return {
    decision: DECLINE,
    message: answer.unasked
      ? "This conversation's mode doesn't allow it."
      : answer.note?.trim() || "The person declined this.",
  };
}

/** What marks a form as the `question` tool's own: the call that asked. */
const askedByTool = Schema.Struct({
  kind: Schema.Literal("question"),
  tool: Schema.Struct({ id: Schema.NonEmptyString }),
});

/** What follows OpenCode refusing Matter's answer to the form at `form`:
 * nothing for a form gone or settled meanwhile (404, 409). Any other refusal
 * would leave its turn waiting on what Matter has kept as answered, so the
 * form is cancelled with OpenCode's words (`cancel`, the DELETE), and the
 * conversation says what happened only once it has: cancelled, or that it
 * couldn't be, with the way out, Stop, which ends the turn. */
export const afterRefusedAnswer = <E>(
  form: string,
  refused: { status: number; report: string },
  cancel: (path: string) => Effect.Effect<unknown, E>,
  reportOf: (failure: E) => string,
): Effect.Effect<Extract<EngineEvent, { kind: "notice" }> | undefined> => {
  if (refused.status === 404 || refused.status === 409) return Effect.succeed(undefined);
  const why = `OpenCode didn't take the answer to its question (${refused.report})`;
  return cancel(
    `${form}?message=${encodeURIComponent(`The answer couldn't be delivered: ${refused.report}`)}`,
  ).pipe(
    Effect.match({
      onSuccess: () => ({
        kind: "notice" as const,
        severity: "warning" as const,
        text: `${why}, so Matter cancelled the question.`,
      }),
      onFailure: (failure) => ({
        kind: "notice" as const,
        severity: "warning" as const,
        text: `${why}, and Matter couldn't cancel it (${reportOf(failure)}): Stop ends the turn.`,
      }),
    }),
  );
};

/** The call of OpenCode's `question` tool a form is for, by the tool's ID,
 * as the form's own metadata says; none for any other form. */
export const questionTool = (form: Form): string | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(askedByTool)(form.metadata))?.tool.id;

/** The question a form is, asked by the call `call` when Matter reported
 * it, or none when it holds a field Matter's card can't draw: a link to
 * open, a hidden field, or one shown only after another's answer. The
 * `question` tool's form has no words of its own, only its fixed title: each
 * field carries its question. Any other form's title is its message. */
export function questionOf(form: Form, call?: string): QuestionRequest | undefined {
  const asked = questionTool(form) !== undefined;
  const fields: QuestionField[] = [];
  for (const field of form.fields) {
    const drawn = fieldOf(field, asked);
    if (!drawn) return undefined;
    fields.push(drawn);
  }
  return {
    // The engine's own question only when its call is one Matter saw: the
    // metadata's shape alone doesn't make a form the agent's.
    kind: asked && call !== undefined ? "agent" : "confirmation",
    id: form.id,
    ...(call ? { call } : {}),
    ...(asked ? {} : { message: form.title }),
    fields,
  };
}

/** A form's field as the card draws it. The `question` tool's field (`asked`)
 * is a header over a question, as every engine's own question is; any other
 * form's is a label and what to write. */
function fieldOf(field: FormField, asked: boolean): QuestionField | undefined {
  if (field.hidden || field.when?.length) return undefined;
  const base = {
    key: field.key,
    ...(asked
      ? questionWords(field.title, field.description ?? field.key)
      : {
          title: field.title ?? field.key,
          ...(field.description ? { description: field.description } : {}),
        }),
    required: field.required ?? false,
  };
  /** A field's options, the values among them it starts with, and whether it
   * takes an answer that is none of them (`custom`). */
  const choice = (
    list: readonly { value: string; label: string; description?: string }[],
    custom: boolean | undefined,
  ) => ({
    options: list.map((option) => ({
      value: option.value,
      title: option.label,
      ...(option.description ? { description: option.description } : {}),
    })),
    offered: (value: string) => list.some((option) => option.value === value),
    ...(custom ? { own: true as const } : {}),
  });
  switch (field.type) {
    case "string": {
      if (!field.options?.length)
        return {
          ...base,
          kind: "text",
          ...(field.format ? { format: field.format } : {}),
          ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
          ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
          ...(field.pattern ? { pattern: field.pattern } : {}),
          ...(field.default !== undefined ? { default: field.default } : {}),
        };
      const { offered, ...options } = choice(field.options, field.custom);
      return {
        ...base,
        kind: "choice",
        ...options,
        ...(field.default !== undefined && offered(field.default)
          ? { default: field.default }
          : {}),
      };
    }
    case "number":
    case "integer":
      return {
        ...base,
        kind: "number",
        integer: field.type === "integer",
        ...(typeof field.minimum === "number" ? { minimum: field.minimum } : {}),
        ...(typeof field.maximum === "number" ? { maximum: field.maximum } : {}),
        ...(typeof field.default === "number" ? { default: field.default } : {}),
      };
    case "boolean":
      return {
        ...base,
        kind: "boolean",
        ...(field.default !== undefined ? { default: field.default } : {}),
      };
    case "multiselect": {
      const { offered, ...options } = choice(field.options, field.custom);
      return {
        ...base,
        kind: "choices",
        ...options,
        ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
        ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
        ...(field.default ? { default: field.default.filter(offered) } : {}),
      };
    }
    case "external":
      return undefined;
  }
}

/** What OpenCode is told for Matter's reply to the form at `form`: its
 * answer, each field's value as OpenCode reads it, the person's own words
 * as a value among the others; or its cancelling. A decline carries words:
 * OpenCode stops the whole turn on a form cancelled without any, which is
 * Cancel's. */
export function formReply(
  form: string,
  reply: QuestionReply,
):
  | { method: "POST"; path: string; body: { answer: Record<string, unknown> } }
  | { method: "DELETE"; path: string; body?: never } {
  if (reply.action === "cancel") return { method: "DELETE", path: form };
  if (reply.action === "decline")
    return {
      method: "DELETE",
      path: `${form}?message=${encodeURIComponent(DECLINED_TO_ANSWER)}`,
    };
  const answer = Object.fromEntries(
    Object.entries(reply.content).map(([key, value]) => {
      const own = ownWords(value);
      if (own === undefined) return [key, value];
      return [key, typeof value === "object" && "picked" in value ? [...value.picked, own] : own];
    }),
  );
  return { method: "POST", path: `${form}/reply`, body: { answer } };
}
