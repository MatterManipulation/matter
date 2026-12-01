import * as Schema from "effect/Schema";
import { ownWords, picksOf } from "../../sdk/agent-questions.ts";
import { questionOf } from "../../sdk/agent-questions-schema.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import { parse } from "./codex-decode.ts";
import { commandTitle, type Owner } from "./codex-events.ts";
import * as codex from "./codex-schemas.ts";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
  DECLINED_TO_ANSWER,
  type QuestionReply,
  type QuestionRequest,
  questionWords,
  type ToolReport,
} from "./engine.ts";
/** What answering a request needs of the session's correlation table. */
export interface Asking {
  readonly folder: string;
  ownerOf(thread: string, turn: string): Owner | undefined;
  ownerOfThread(thread: string): Owner | undefined;
  toolOf(item: string): ToolReport | undefined;
}
/** What one of Codex's requests asks of Matter: a card for the person, with
 * how their answer goes back as the engine's own, or an answer at once when
 * there is nothing Matter can show. `turn` is Codex's turn it waits in, whose
 * end withdraws the card. */
export type Asked =
  | {
      kind: "approval";
      card: ApprovalRequest;
      turn?: string;
      reply(answer: ApprovalAnswer): unknown;
    }
  | {
      kind: "question";
      card: QuestionRequest;
      turn?: string;
      reply(answer: QuestionReply): unknown;
    }
  | {
      kind: "answered";
      answer: unknown;
      why: string;
    };
type Option = ApprovalRequest["options"][number];
const CANCELLED_COMMAND = { decision: "cancel" };
const NO_PERMISSIONS = { permissions: {}, scope: "turn" };
const NO_INPUT = { answers: {} };
const elicitationReply = (action: "accept" | "decline" | "cancel", content: unknown = null) => ({
  action,
  content,
  _meta: null,
});
/** A file change's decisions, which Codex never lists, and a command's when
 * it lists none. */
const DECISIONS = ["accept", "acceptForSession", "decline", "cancel"] as const;
/** Codex's own label for an answer that is none of a question's options,
 * which its note then gives. */
const NONE_OF_THE_ABOVE = "None of the above";
/** How Codex reads a note on a question's answer. */
const NOTE_PREFIX = "user_note: ";
/** Codex's request as a card for Matter to answer, the person or, from the
 * session's mode, Matter itself; `undefined` for one Matter doesn't take. */
export function askedOf(
  method: string,
  params: unknown,
  id: string,
  table: Asking,
): Asked | undefined {
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const parsed = parse(codex.commandApproval, params);
      return parsed.success
        ? command(parsed.data, id, table)
        : unreadable(method, CANCELLED_COMMAND);
    }
    case "item/fileChange/requestApproval": {
      const parsed = parse(codex.fileChangeApproval, params);
      return parsed.success
        ? fileChange(parsed.data, id, table)
        : unreadable(method, CANCELLED_COMMAND);
    }
    case "item/permissions/requestApproval": {
      const parsed = parse(codex.permissionsApproval, params);
      return parsed.success
        ? permissions(parsed.data, id, table)
        : unreadable(method, NO_PERMISSIONS);
    }
    case "item/tool/requestUserInput": {
      const parsed = parse(codex.userInput, params);
      return parsed.success ? userInput(parsed.data, id, table) : unreadable(method, NO_INPUT);
    }
    case "mcpServer/elicitation/request": {
      const parsed = parse(codex.elicitation, params);
      return parsed.success
        ? elicitation(parsed.data, id, table)
        : unreadable(method, elicitationReply("decline"));
    }
    default:
      return undefined;
  }
}
function unreadable(method: string, answer: unknown): Asked {
  return { kind: "answered", answer, why: `${method} came in a shape Matter can't read` };
}
/** Its turn ended, or its thread is no subagent's: nobody waits for an answer. */
function ownerless(answer: unknown): Asked {
  return { kind: "answered", answer, why: "it asked for a turn that isn't running" };
}
function command(
  params: Schema.Schema.Type<typeof codex.commandApproval>,
  id: string,
  table: Asking,
): Asked {
  if (!table.ownerOf(params.threadId, params.turnId)) return ownerless(CANCELLED_COMMAND);
  const decisions = params.availableDecisions
    ? params.availableDecisions.flatMap((each) => {
        const decision = parse(codex.commandDecision, each);
        return decision.success ? [decision.data] : [];
      })
    : DECISIONS;
  const tool = table.toolOf(params.itemId);
  const input = params.command ?? tool?.input;
  const title =
    (params.command && commandTitle(params.command, params.commandActions ?? [], table.folder)) ??
    input ??
    params.reason ??
    tool?.title ??
    "A command";
  return {
    kind: "approval",
    turn: params.turnId,
    card: {
      id,
      ...(tool ? { call: params.itemId } : {}),
      // What the person allows is what runs: the command itself, never the
      // reason Codex gives for it, named as its step names it, and whole,
      // its shell included, as its input.
      title,
      toolKind: tool?.toolKind ?? "execute",
      ...(input ? { input } : {}),
      options: decisions.map((decision, index) => ({
        id: String(index),
        ...commandOption(decision, [title, input]),
      })),
    },
    reply: (answer) => ({
      decision: "cancelled" in answer ? "cancel" : chosen(decisions, answer.option),
    }),
  };
}
/** The longest command prefix a button names itself; a longer one reads in the card's command. */
const PREFIX_SHOWN = 24;
/** A command decision as a button: short, the command it is about shown in
 * the card (`input`). Codex's amendment allows commands that start with its
 * words: this very command, ones starting with a short prefix, or ones like it. */
function commandOption(
  decision: codex.CommandDecision,
  command: readonly (string | undefined)[],
): Omit<Option, "id"> {
  if (typeof decision === "string") return FIXED_OPTIONS[decision];
  if ("acceptWithExecpolicyAmendment" in decision) {
    const prefix = decision.acceptWithExecpolicyAmendment.execpolicy_amendment.join(" ");
    const name = command.some((each) => each?.trim() === prefix)
      ? "Always allow this command"
      : prefix.length <= PREFIX_SHOWN
        ? `Always allow ${prefix} commands`
        : "Always allow commands like this";
    return { name, kind: "allow_always" };
  }
  const { host, action } = decision.applyNetworkPolicyAmendment.network_policy_amendment;
  return action === "allow"
    ? { name: `Always allow ${host}`, kind: "allow_always" }
    : { name: `Always block ${host}`, kind: "reject_always" };
}
const FIXED_OPTIONS = {
  accept: { name: "Allow once", kind: "allow_once" },
  acceptForSession: { name: "Allow for this conversation", kind: "allow_always" },
  decline: { name: "Decline", kind: "reject_once" },
  // Codex's cancel denies and ends the turn too.
  cancel: { name: "Decline and stop", kind: "reject_once" },
} as const satisfies Record<string, Omit<Option, "id">>;
/** The decision behind an option Matter offered by its index. */
function chosen<T>(decisions: readonly T[], option: string): T {
  const decision = decisions[Number(option)];
  if (decision === undefined || String(Number(option)) !== option)
    throw new Error(`Option ${option} was never offered`);
  return decision;
}
function fileChange(
  params: Schema.Schema.Type<typeof codex.fileChangeApproval>,
  id: string,
  table: Asking,
): Asked {
  if (!table.ownerOf(params.threadId, params.turnId)) return ownerless(CANCELLED_COMMAND);
  const tool = table.toolOf(params.itemId);
  return {
    kind: "approval",
    turn: params.turnId,
    card: {
      id,
      ...(tool ? { call: params.itemId } : {}),
      title: params.reason ?? tool?.title ?? "A file change",
      toolKind: tool?.toolKind ?? "edit",
      ...(tool?.diffs ? { diffs: tool.diffs } : {}),
      options: DECISIONS.map((decision, index) => ({
        id: String(index),
        ...FIXED_OPTIONS[decision],
      })),
    },
    reply: (answer) => ({
      decision: "cancelled" in answer ? "cancel" : chosen(DECISIONS, answer.option),
    }),
  };
}
type Granted = {
  network?: {
    enabled: boolean | null;
  };
  fileSystem?: {
    read: string[];
    write: string[];
    entries?: unknown[];
  };
};
/** One part of a permission, named as the person reads it. */
type Part = {
  label: string;
} & (
  | {
      network: {
        enabled: boolean | null;
      };
    }
  | {
      read: string;
    }
  | {
      write: string;
    }
  | {
      entry: unknown;
    }
);
/** A permission asked in parts, each named on the card: the person grants
 * them all, for the turn or the session, or none. */
function permissions(
  params: Schema.Schema.Type<typeof codex.permissionsApproval>,
  id: string,
  table: Asking,
): Asked {
  if (!table.ownerOf(params.threadId, params.turnId)) return ownerless(NO_PERMISSIONS);
  const { network, fileSystem } = params.permissions;
  const parts: Part[] = [
    ...(network?.enabled ? [{ label: "Network access", network }] : []),
    ...(fileSystem?.read ?? []).map((path) => ({ label: `Read ${path}`, read: path })),
    ...(fileSystem?.write ?? []).map((path) => ({ label: `Write ${path}`, write: path })),
    ...(fileSystem?.entries ?? []).flatMap((raw) => {
      const entry = parse(codex.fileSystemEntry, raw);
      return entry.success ? [{ label: entryLabel(entry.data), entry: raw }] : [];
    }),
  ];
  const options: Option[] = [
    { id: "turn", name: "Allow for this turn", kind: "allow_once" },
    { id: "session", name: "Allow for this conversation", kind: "allow_always" },
    { id: "deny", name: "Decline", kind: "reject_once" },
  ];
  return {
    kind: "approval",
    turn: params.turnId,
    card: {
      id,
      title: params.reason ?? parts.map((part) => part.label).join(", "),
      input: parts.map((part) => part.label).join("\n"),
      options,
    },
    reply: (answer) => {
      if ("cancelled" in answer || answer.option === "deny") return NO_PERMISSIONS;
      if (answer.option !== "turn" && answer.option !== "session")
        throw new Error(`Option ${answer.option} was never offered`);
      return {
        permissions: grantedOf(parts, fileSystem?.entries !== undefined),
        scope: answer.option,
      };
    },
  };
}
/** The parts granted, as Codex takes a grant: each as it was asked for. */
function grantedOf(parts: readonly Part[], entries: boolean): Granted {
  const granted: Granted = {};
  for (const part of parts) {
    if ("network" in part) {
      granted.network = part.network;
      continue;
    }
    const files = granted.fileSystem ?? {
      read: [],
      write: [],
      ...(entries ? { entries: [] } : {}),
    };
    granted.fileSystem = files;
    if ("read" in part) files.read.push(part.read);
    else if ("write" in part) files.write.push(part.write);
    else files.entries?.push(part.entry);
  }
  return granted;
}
function entryLabel({ path, access }: Schema.Schema.Type<typeof codex.fileSystemEntry>): string {
  const where =
    path.type === "path"
      ? path.path
      : path.type === "glob_pattern"
        ? path.pattern
        : path.value.kind;
  const verb = access === "read" ? "Read" : access === "write" ? "Write" : "Keep out of";
  return `${verb} ${where}`;
}
/** The agent's questions as one form, by position. One with options is a
 * choice, which takes the person's own words too when Codex says so
 * (`isOther`); they go back as Codex's none-of-the-above and its note. */
function userInput(
  params: Schema.Schema.Type<typeof codex.userInput>,
  id: string,
  table: Asking,
): Asked {
  const owner = table.ownerOf(params.threadId, params.turnId);
  if (!owner) return ownerless(NO_INPUT);
  const keyOf = (index: number) => `q${index}`;
  const fields = params.questions.map((question, index): QuestionRequest["fields"][number] => {
    const about = {
      key: keyOf(index),
      ...questionWords(question.header, question.question),
      required: true,
      ...(question.isSecret ? { secret: true as const } : {}),
    };
    const options = question.options ?? [];
    if (options.length === 0) return { ...about, kind: "text" };
    return {
      ...about,
      kind: "choice",
      options: options.map((option) => ({
        value: option.label,
        title: option.label,
        ...(option.description ? { description: option.description } : {}),
      })),
      ...(question.isOther ? { own: true } : {}),
    };
  });
  return {
    kind: "question",
    turn: params.turnId,
    card: {
      kind: "agent",
      id,
      ...(table.toolOf(params.itemId) ? { call: params.itemId } : {}),
      fields,
    },
    reply: (reply) => {
      if (reply.action === "cancel") return NO_INPUT;
      // The model reads only the answers: a decline is said in each, as a note.
      if (reply.action === "decline")
        return {
          answers: Object.fromEntries(
            params.questions.map(({ id }) => [
              id,
              { answers: [`${NOTE_PREFIX}${DECLINED_TO_ANSWER}`] },
            ]),
          ),
        };
      // Entries, so a question's own ID is the key whatever it reads.
      const answers = Object.fromEntries(
        params.questions.flatMap((question, index): [string, { answers: string[] }][] => {
          const value = reply.content[keyOf(index)];
          const words = ownWords(value);
          const given = words ? [NONE_OF_THE_ABOVE, `${NOTE_PREFIX}${words}`] : picksOf(value);
          // Who answered, when not the person, as a note of Codex's own beside the answer.
          if (reply.note !== undefined) given.push(`${NOTE_PREFIX}${reply.note}`);
          return given.length > 0 ? [[question.id, { answers: given }]] : [];
        }),
      );
      return { answers };
    },
  };
}
/** An MCP tool call Codex asks to make: a form with no fields, which its
 * `_meta` marks, and the rules it may remember the answer under. */
const toolApproval = Schema.Struct({
  codex_approval_kind: Schema.Literal("mcp_tool_call"),
  persist: Schema.optional(
    Schema.Union([Schema.String, Schema.mutable(Schema.Array(Schema.String))]),
  ),
  tool_name: Schema.optional(Schema.String),
  tool_title: Schema.optional(Schema.String),
  tool_params: Schema.optional(Schema.Unknown),
});
const noFields = Schema.Union([
  Schema.Null,
  Schema.Struct({
    properties: Schema.Record(Schema.String, Schema.Unknown).check(
      Schema.makeFilter((all) => Object.keys(all).length === 0),
    ),
  }),
]);
/** An MCP server's request: a tool call to approve, or a form of questions.
 * A link to open, or a form Matter can't show, is declined at once. */
function elicitation(
  params: Schema.Schema.Type<typeof codex.elicitation>,
  id: string,
  table: Asking,
): Asked {
  const owner = params.turnId
    ? table.ownerOf(params.threadId, params.turnId)
    : table.ownerOfThread(params.threadId);
  if (!owner) return ownerless(elicitationReply("cancel"));
  const turn = params.turnId ? { turn: params.turnId } : {};
  const declined: Asked = {
    kind: "answered",
    answer: elicitationReply("decline"),
    why: `Matter doesn't show an MCP server's ${params.mode} request`,
  };
  if (params.mode !== "form" || !params.message) return declined;
  const approval = parse(toolApproval, params._meta);
  const asksForTool = approval.success && parse(noFields, params.requestedSchema ?? null).success;
  if (approval.success && asksForTool) {
    const { tool_name: tool, tool_title: title, tool_params: input } = approval.data;
    // A rule remembered for Matter's own tools would live in the person's
    // Codex setup, past Matter's modes: the mode asks again each time.
    const persist = params.serverName === MATTER_SERVER ? [] : [approval.data.persist ?? []].flat();
    const options: Option[] = [
      { id: "once", name: "Allow once", kind: "allow_once" },
      ...(persist.includes("session")
        ? [{ id: "session", name: "Allow for this conversation", kind: "allow_always" } as const]
        : []),
      ...(persist.includes("always")
        ? [{ id: "always", name: "Always allow", kind: "allow_always" } as const]
        : []),
      { id: "deny", name: "Decline", kind: "reject_once" },
    ];
    return {
      kind: "approval",
      ...turn,
      // The tool and its input as Codex names them, as a Claude card shows
      // them; Codex's own sentence where it names neither.
      card: {
        id,
        title: title ?? params.message,
        toolKind: "other",
        server: params.serverName,
        ...(tool ? { mcp: { server: params.serverName, tool } } : {}),
        ...(input === undefined ? {} : { input: JSON.stringify(input, null, 2) }),
        options,
      },
      reply: (answer) => {
        if ("cancelled" in answer || answer.option === "deny") return elicitationReply("cancel");
        if (!options.some((option) => option.id === answer.option))
          throw new Error(`Option ${answer.option} was never offered`);
        return {
          ...elicitationReply("accept"),
          ...(answer.option === "once" ? {} : { _meta: { persist: answer.option } }),
        };
      },
    };
  }
  const question = questionOf({
    mode: "form",
    sessionId: params.threadId,
    message: params.message,
    requestedSchema: params.requestedSchema,
  });
  if (!question) return declined;
  return {
    kind: "question",
    ...turn,
    card: {
      kind: "form",
      id,
      message: question.message,
      fields: question.fields,
      server: params.serverName,
    },
    reply: (reply) =>
      reply.action === "accept"
        ? elicitationReply("accept", reply.content)
        : elicitationReply(reply.action),
  };
}
