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
  return {
    request: { kind: "agent", id, call, fields },
    answer: (reply) =>
      reply.action === "accept"
        ? { action: "accept", content: formContent(fields, reply.content) }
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
