// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/acp/AntigravityProtocol.ts, apps/server/src/provider/acp/AntigravityAcpSupport.ts
import { fileURLToPath } from "node:url";
import {
  ownWords,
  picksOf,
  type QuestionAnswer,
  type QuestionField,
} from "../../sdk/agent-questions.ts";
import type { ConfigOption, Elicitation, PermissionRequest } from "./acp-schemas.ts";
import {
  type ApprovalRequest,
  type QuestionReply,
  type QuestionRequest,
  questionWords,
} from "./engine.ts";

const TOOL_TEXT_LIMIT = 8_000;
const TOOL_TEXT_TRUNCATED = "[Earlier output truncated]\n\n";
const COMMAND_LINE_TRUNCATED = "\n\n[Command truncated]";
const QUESTION_LABEL_LIMIT = 512;
const EDIT_TEXT_BUDGET = 256 * 1024;
const QUESTION_KEY = /^q\d+$/;
const SCHEDULE_TITLES = new Set(["Run schedule", "Running schedule"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (record: unknown, key: string): string | undefined => {
  const value = isRecord(record) ? record[key] : undefined;
  return typeof value === "string" ? value : undefined;
};

function boundText(text: string, limit = TOOL_TEXT_LIMIT): string {
  return text.length <= limit ? text : `${TOOL_TEXT_TRUNCATED}${text.slice(-limit)}`;
}

// A command line's program and target are at its start, so it keeps its head.
function boundCommandLine(text: string, limit = TOOL_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
  return `${head}${COMMAND_LINE_TRUNCATED}`;
}

function boundQuestionText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/u, "")}...`;
}

/** `agy` puts the person's own words beside a question's choice, in a field
 * named for it. */
const OTHER = "_other";

/** `agy`'s questions, asked by the call `call`, as one card, and the answer
 * each reply is to it; nothing for a form whose options can't be told apart. */
export function formOf(
  id: string,
  call: string,
  form: Elicitation,
): { request: QuestionRequest; answer(reply: QuestionReply): unknown } | undefined {
  const asked = form.requestedSchema.properties;
  const optionsIn = (key: string) => {
    const field = asked[key];
    return field && ("items" in field ? field.items.anyOf : field.oneOf);
  };
  const fields: QuestionField[] = [];
  for (const [key, field] of Object.entries(asked)) {
    // Another question's own words, which its choice carries.
    if (key.endsWith(OTHER) && optionsIn(key.slice(0, -OTHER.length))) continue;
    const common = {
      key,
      ...questionWords(undefined, boundQuestionText(field.title, TOOL_TEXT_LIMIT)),
      required: false,
    };
    const options = optionsIn(key);
    if (!options) {
      fields.push({ ...common, kind: "text" });
      continue;
    }
    if (new Set(options.map((option) => option.const)).size < options.length) return undefined;
    fields.push({
      ...common,
      kind: "items" in field ? "choices" : "choice",
      options: options.map((option) => ({
        value: option.const,
        title: boundQuestionText(option.title.trim() || option.const, QUESTION_LABEL_LIMIT),
      })),
      ...(Object.hasOwn(asked, key + OTHER) ? { own: true as const } : {}),
    });
  }
  if (fields.length === 0) return undefined;
  // `agy` sends `ask_question` keys in lexical order (`q1`, `q10`, `q2`): restore numeric order.
  const ordered = fields.every((field) => QUESTION_KEY.test(field.key))
    ? fields.toSorted((left, right) => Number(left.key.slice(1)) - Number(right.key.slice(1)))
    : fields;
  return {
    request: { kind: "agent", id, call, fields: ordered },
    answer: (reply) =>
      reply.action === "accept"
        ? { action: "accept", content: formContent(ordered, reply.content) }
        : { action: reply.action },
  };
}

/** A card's answer as `agy` reads it: what was picked, and the person's own
 * words in the field beside it. What was left empty is left out. */
const formContent = (fields: readonly QuestionField[], answer: QuestionAnswer) =>
  Object.fromEntries(
    fields.flatMap(({ key, kind }): [string, unknown][] => {
      const value = answer[key];
      if (kind === "text") return typeof value === "string" ? [[key, value]] : [];
      const picked = picksOf(value);
      const own = ownWords(value);
      return [
        ...(picked.length
          ? [[key, kind === "choices" ? picked : picked[0]] as [string, unknown]]
          : []),
        ...(own === undefined ? [] : [[key + OTHER, own] as [string, unknown]]),
      ];
    }),
  );

/** The options Matter carries: `agy`'s Allow and Deny for this once. Its
 * Always options are kept in `agy`'s own settings, past this conversation
 * and past Matter's modes, so Matter never offers them. */
const ONCE = new Set(["allow_once", "reject_once"]);

/** `agy`'s options for an approval Matter carries, each by its ID. */
export function approvalOptions(request: PermissionRequest): ApprovalRequest["options"] {
  return request.options.flatMap((option) =>
    ONCE.has(option.kind) && option.optionId.trim()
      ? [
          {
            id: option.optionId,
            name: option.name,
            kind: option.kind as "allow_once" | "reject_once",
          },
        ]
      : [],
  );
}

/** A command's line, where `agy` names it in its native fields, bounded at
 * its head. */
export function commandLine(rawInput: unknown): string | undefined {
  const command =
    textOf(rawInput, "CommandLine") ??
    textOf(rawInput, "command_line") ??
    textOf(rawInput, "commandLine") ??
    textOf(rawInput, "command");
  return command?.trim() ? boundCommandLine(command.trim()) : undefined;
}

/** A command's output, from `agy`'s native result fields, bounded at its tail. */
export function commandOutput(rawOutput: unknown): string | undefined {
  const output =
    textOf(rawOutput, "output") ??
    textOf(rawOutput, "combinedOutput") ??
    textOf(rawOutput, "combined_output");
  return output === undefined ? undefined : boundText(output);
}

/** The file `agy` saved a call's picture to (`rawOutput.imagePath`), as a
 * path: a `file:` URL of this computer's, or a path. A web address, a data
 * URL or another host's file names none. */
export function savedImagePath(rawOutput: unknown): string | undefined {
  const path = textOf(rawOutput, "imagePath")?.trim();
  if (!path) return undefined;
  if (/^file:/i.test(path)) {
    try {
      // Another host's file names none: on Windows the conversion would
      // answer its network path, where elsewhere it throws.
      const host = new URL(path).hostname;
      return host === "" || host === "localhost" ? fileURLToPath(path) : undefined;
    } catch {
      return undefined;
    }
  }
  // Any other scheme names no file here; a drive letter does.
  return /^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path) ? undefined : path;
}

/** The values of `agy`'s model option, its groups flattened. */
export function modelChoices(option: ConfigOption | undefined) {
  if (option?.type !== "select") return [];
  return (option.options ?? []).flatMap((entry) => ("value" in entry ? [entry] : entry.options));
}

/** The option of the thinking level: reported only for the selected model. */
export const thinkingOption = (options: readonly ConfigOption[]) => {
  const option = options.find((candidate) => candidate.category === "thought_level");
  return option?.type === "select" ? option : undefined;
};

/** Strips `agy`'s injected `toolSummary` field from tool input objects before display. */
export function stripToolSummary(rawInput: unknown): unknown {
  if (!isRecord(rawInput)) return rawInput;
  const omit = (record: Record<string, unknown>) => {
    if (!("toolSummary" in record)) return record;
    const { toolSummary: _summary, ...rest } = record;
    return rest;
  };
  let next = omit(rawInput);
  for (const nestedKey of ["Arguments", "arguments"] as const) {
    const nested = next[nestedKey];
    if (isRecord(nested) && "toolSummary" in nested) {
      next = { ...next, [nestedKey]: omit(nested) };
    }
  }
  return next;
}

/** Synthesizes bounded file diffs from `agy`'s edit/write `rawInput` when ACP
 * sent no `diff` content block (e.g. approval cards before execution). */
export function editDiffsOf(
  rawInput: unknown,
  locationPath?: string,
): { path: string; before: string | null; after: string }[] {
  if (!isRecord(rawInput)) return [];
  const path =
    locationPath?.trim() ||
    textOf(rawInput, "Path")?.trim() ||
    textOf(rawInput, "TargetFile")?.trim() ||
    textOf(rawInput, "target_file")?.trim() ||
    textOf(rawInput, "file_path")?.trim() ||
    textOf(rawInput, "path")?.trim();
  if (!path) return [];

  const chunkOf = (value: unknown): { before: string; after: string } | undefined => {
    if (!isRecord(value)) return undefined;
    const before =
      textOf(value, "TargetContent") ??
      textOf(value, "target_content") ??
      textOf(value, "Target") ??
      textOf(value, "target");
    const after =
      textOf(value, "ReplacementContent") ??
      textOf(value, "replacement_content") ??
      textOf(value, "Replacement") ??
      textOf(value, "replacement");
    return before !== undefined && after !== undefined ? { before, after } : undefined;
  };

  const list =
    rawInput.ReplacementChunks ?? rawInput.replacement_chunks ?? rawInput.Edits ?? rawInput.edits;
  if (Array.isArray(list) && list.length > 0) {
    const diffs: { path: string; before: string | null; after: string }[] = [];
    let total = 0;
    for (const entry of list) {
      const chunk = chunkOf(entry);
      if (!chunk) return [];
      total += chunk.before.length + chunk.after.length;
      if (total > EDIT_TEXT_BUDGET) return [];
      diffs.push({ path, before: chunk.before, after: chunk.after });
    }
    return diffs;
  }

  const single = chunkOf(rawInput);
  if (single) {
    return single.before.length + single.after.length <= EDIT_TEXT_BUDGET
      ? [{ path, before: single.before, after: single.after }]
      : [];
  }

  const content =
    textOf(rawInput, "CodeContent") ??
    textOf(rawInput, "code_content") ??
    textOf(rawInput, "Content") ??
    textOf(rawInput, "content");
  // Without ACP's diff block we don't know the previous file contents, so only
  // synthesize an additions-only diff for new writes (never overwrites/appends,
  // where hiding rawInput would conceal removed text and the Overwrite flag).
  if (
    content !== undefined &&
    rawInput.Append !== true &&
    rawInput.append !== true &&
    rawInput.Overwrite !== true &&
    rawInput.overwrite !== true &&
    content.length <= EDIT_TEXT_BUDGET
  ) {
    return [{ path, before: null, after: content }];
  }
  return [];
}

/** Whether a call is `agy`'s native `schedule` timer (which outlives its prompt). */
export function isScheduleCall(
  name: string | undefined,
  title: string | null | undefined,
): boolean {
  return name === "schedule" || (typeof title === "string" && SCHEDULE_TITLES.has(title.trim()));
}

/** Whether a tool call can continue running after `session/prompt` settles:
 * non-daemon `execute` commands and `schedule` wakes (daemons run indefinitely). */
export function outlivingKind(call: {
  readonly kind?: string | null;
  readonly name?: string;
  readonly title?: string | null;
  readonly rawInput?: unknown;
}): "command" | "schedule" | undefined {
  if (isScheduleCall(call.name, call.title)) return "schedule";
  if (call.kind === "execute" && !(isRecord(call.rawInput) && call.rawInput.IsDaemon === true))
    return "command";
  return undefined;
}
