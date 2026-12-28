import type {
  ElicitationRequest,
  ElicitationResult,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ownWords, picksOf, type QuestionAnswer } from "../../sdk/agent-questions.ts";
import { questionOf } from "../../sdk/agent-questions-schema.ts";
import { MATTER_SERVER, MATTER_TOOLS, mcpStepName } from "../../sdk/matter-names.ts";
import { callReport, claudeToolName, commandOf, shownAsCall } from "./claude-tools.ts";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
  DECLINED_TO_ANSWER,
  type QuestionReply,
  type QuestionRequest,
  questionWords,
} from "./engine.ts";

/** What `canUseTool` says about one request, as far as Matter shows it. */
export interface PermissionAsk {
  requestId: string;
  toolUseID: string;
  /** The engine's own sentence for the request, when it gave one. */
  title?: string;
  suggestions?: PermissionUpdate[];
  /** The remembered rule would grant more than this request asks. */
  suppressAlwaysAllowRule?: boolean;
  /** No single stray key may allow it. */
  defaultToNo?: boolean;
}

const ALLOW = "allow";
const ALWAYS = "always";
const DENY = "deny";

/** One tool for every quark's every operation: a rule for it would allow them all. */
const ANY_QUARK_CALL = claudeToolName(MATTER_SERVER, MATTER_TOOLS.quarkCall);

/** The rule the engine offers to remember, when it allows one. A move to
 * another mode is the person's to choose, and they choose only what the
 * button says: only "Allow edits for this conversation", exactly one move to
 * `acceptEdits`; any other, alone or among rules, offers nothing, and the
 * Permissions chip is there for it. */
function remembered(ask: PermissionAsk, name: string): PermissionUpdate[] | undefined {
  const suggestions = ask.suggestions ?? [];
  if (!suggestions.length || ask.suppressAlwaysAllowRule || name === ANY_QUARK_CALL) return;
  const moves = suggestions.filter((update) => update.type === "setMode");
  if (moves.length && !acceptsEdits(suggestions)) return;
  return suggestions;
}

/** Claude's own move to Accept edits for the session, and nothing else. */
const acceptsEdits = (suggestions: readonly PermissionUpdate[]) =>
  suggestions.length === 1 &&
  suggestions[0]?.type === "setMode" &&
  suggestions[0].mode === "acceptEdits";

/** What a rule Claude would remember covers, in the person's words: its own
 * pattern, an MCP tool as its step names it, or all of a server's tools. */
function ruleSubject(rule: { toolName: string; ruleContent?: string }): string {
  if (rule.ruleContent !== undefined) return rule.ruleContent;
  const [, server, tool] = /^mcp__([\w-]+?)(?:__(.+))?$/.exec(rule.toolName) ?? [];
  if (server === undefined) return rule.toolName;
  if (tool === undefined || tool === "*")
    return `${server === MATTER_SERVER ? "Matter" : server}'s tools`;
  return mcpStepName({ server, tool });
}

/** What a choice to stop asking would change, in the person's words: for as
 * long as Claude keeps it, and what it covers unless that is the step itself,
 * whose name the card already sits under. */
function alwaysName(suggestions: readonly PermissionUpdate[], step: string): string {
  const lasting = suggestions.some((update) => update.destination !== "session");
  const allow = (subject?: string) =>
    lasting
      ? `Always allow${subject ? ` ${subject}` : ""}`
      : `Allow${subject ? ` ${subject}` : ""} for this conversation`;
  const [only] = suggestions;
  if (acceptsEdits(suggestions)) return allow("edits");
  if (suggestions.length === 1 && only?.type === "addRules" && only.behavior === "allow") {
    const [rule] = only.rules;
    const subject = rule && ruleSubject(rule);
    if (only.rules.length === 1 && subject) return allow(subject === step ? undefined : subject);
  }
  if (suggestions.length === 1 && only?.type === "addDirectories")
    return allow(only.directories.join(", "));
  return allow();
}

/** The approval card for a request: the engine's choices, of which the
 * remembered one only when the engine offers it and allows it. */
export function approvalOf(
  ask: PermissionAsk,
  name: string,
  input: Record<string, unknown>,
  folder: string,
): ApprovalRequest {
  const report = callReport(name, input, folder);
  const always = remembered(ask, name);
  // The person choosing Accept edits, past their mode in Asks before each change.
  const mode = always && acceptsEdits(always) ? "acceptEdits" : undefined;
  // What the person allows is what runs: a command as itself, never as
  // Claude's own words for it, nor the request's; an MCP tool as its step
  // names it, never by Claude's name for it.
  const title =
    commandOf(name, input) ??
    (report.mcp ? mcpStepName(report.mcp) : (ask.title ?? report.title ?? name));
  return {
    id: ask.requestId,
    ...(shownAsCall(name) ? { call: ask.toolUseID } : {}),
    ...(report.mcp ? { server: report.mcp.server } : {}),
    title,
    ...(report.toolKind ? { toolKind: report.toolKind } : {}),
    ...(report.mcp ? { mcp: report.mcp } : {}),
    ...(report.input ? { input: report.input } : {}),
    ...(report.diffs ? { diffs: report.diffs } : {}),
    options: [
      { id: ALLOW, name: "Allow once", kind: "allow_once" },
      ...(always
        ? [
            {
              id: ALWAYS,
              name: alwaysName(always, title),
              kind: "allow_always" as const,
              ...(mode ? { mode } : {}),
            },
          ]
        : []),
      { id: DENY, name: "Decline", kind: "reject_once" },
    ],
    ...(ask.defaultToNo ? { defaultToNo: true } : {}),
  };
}

/** The person's answer as the engine takes it. Anything but an allow,
 * withdrawn included, is a denial: the tool doesn't run. */
export function permissionOf(
  answer: ApprovalAnswer,
  name: string,
  input: Record<string, unknown>,
  ask: PermissionAsk,
): PermissionResult {
  if ("cancelled" in answer) return { behavior: "deny", message: "The request was withdrawn." };
  if (answer.option === ALLOW) return { behavior: "allow", updatedInput: input };
  const always = remembered(ask, name);
  if (answer.option === ALWAYS && always)
    return { behavior: "allow", updatedInput: input, updatedPermissions: always };
  return {
    behavior: "deny",
    message: answer.unasked
      ? "This agent's mode doesn't allow it."
      : answer.note
        ? `The person declined this and said: ${answer.note}`
        : "The person declined this.",
  };
}

const askedQuestions = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.NonEmptyString,
      header: Schema.String,
      multiSelect: Schema.optional(Schema.Boolean),
      options: Schema.Array(
        Schema.Struct({ label: Schema.NonEmptyString, description: Schema.String }),
      ).check(Schema.isMinLength(1)),
    }),
  ).check(Schema.isMinLength(1)),
});
type AskedQuestion = (typeof askedQuestions.Type)["questions"][number];

const keyOf = (index: number) => `q${index}`;

/** Claude's AskUserQuestion as a question card, asked by the call `call`;
 * undefined when its input isn't one Matter can show, and then it is denied.
 * Claude Code always takes the person's own words for an answer. */
export function questionsOf(
  id: string,
  call: string,
  input: Record<string, unknown>,
): { request: QuestionRequest; answer(reply: QuestionReply): PermissionResult } | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(askedQuestions)(input));
  if (parsed === undefined) return undefined;
  const { questions } = parsed;
  const request: QuestionRequest = {
    kind: "agent",
    id,
    call,
    fields: questions.map((question, index) => ({
      key: keyOf(index),
      ...questionWords(question.header, question.question),
      required: true,
      kind: question.multiSelect ? "choices" : "choice",
      options: question.options.map((option) => ({
        value: option.label,
        title: option.label,
        ...(option.description ? { description: option.description } : {}),
      })),
      own: true,
    })),
  };
  return {
    request,
    answer: (reply) => {
      if (reply.action === "cancel")
        return { behavior: "deny", message: "The question was withdrawn." };
      // The model reads only `answers`: a decline is said in each.
      const answers =
        reply.action === "accept"
          ? answersOf(questions, reply.content)
          : Object.fromEntries(questions.map(({ question }) => [question, DECLINED_TO_ANSWER]));
      // Who answered, when not the person, goes beside each answer as its
      // note, which Claude Code shows its model after the answer.
      const annotations =
        reply.action === "accept" && reply.note !== undefined
          ? Object.fromEntries(questions.map(({ question }) => [question, { notes: reply.note }]))
          : undefined;
      return {
        behavior: "allow",
        updatedInput: { ...input, answers, ...(annotations ? { annotations } : {}) },
      };
    },
  };
}

/** The answers as AskUserQuestion reads them, by question: what the person
 * picked and their own words, as one line. */
function answersOf(questions: readonly AskedQuestion[], content: QuestionAnswer) {
  // Entries, so a question's own text is the key whatever it reads.
  return Object.fromEntries(
    questions.flatMap((question, index): [string, string][] => {
      const value = content[keyOf(index)];
      const words = ownWords(value);
      const all = [...picksOf(value), ...(words ? [words] : [])];
      return all.length ? [[question.question, all.join(", ")]] : [];
    }),
  );
}

/** An MCP server's question as a card; undefined when it asks for what
 * Matter doesn't show (a URL, a field it can't draw), and then it is declined. */
export function elicitationOf(
  id: string,
  request: ElicitationRequest,
): QuestionRequest | undefined {
  if (request.mode === "url") return undefined;
  const question = questionOf({
    mode: "form",
    sessionId: id,
    message: request.message,
    requestedSchema: request.requestedSchema ?? {},
  });
  if (!question) return undefined;
  return {
    kind: "form",
    id,
    message: question.message,
    fields: question.fields,
    server: request.serverName,
  };
}

/** An MCP form's fields take no words of the person's own (`questionOf`),
 * so every value of its answer is one the server reads. */
export function elicitationResult(reply: QuestionReply): ElicitationResult {
  if (reply.action !== "accept") return reply;
  const content = Object.entries(reply.content).filter(
    (entry): entry is [string, string | number | boolean | string[]] =>
      ownWords(entry[1]) === undefined,
  );
  return { action: "accept", content: Object.fromEntries(content) };
}

/** The one dialog kind Matter draws: a model declined, and Claude Code asks
 * whether to retry on its fallback. */
export const REFUSAL_DIALOG = "refusal_fallback_prompt";
const RETRY = "retry_fallback";
/** The dialog's own answer for keeping the refusal. */
const KEEP = "cancelled";
const refusalPayload = Schema.Struct({
  originalModel: Schema.NonEmptyString,
  fallbackModel: Schema.NonEmptyString,
  guidanceText: Schema.optional(Schema.String),
});

/** The refusal dialog as a card; undefined when its payload has a shape this
 * version doesn't know, and then the dialog is cancelled to its default. */
export function refusalOf(
  id: string,
  payload: unknown,
): { request: QuestionRequest; answer(reply: QuestionReply): string } | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(refusalPayload)(payload));
  if (parsed === undefined) return undefined;
  const { originalModel, fallbackModel, guidanceText } = parsed;
  return {
    request: {
      kind: "confirmation",
      id,
      message: [`${originalModel} declined this.`, guidanceText].filter(Boolean).join("\n\n"),
      fields: [
        {
          key: "choice",
          title: `Try again with ${fallbackModel}?`,
          required: true,
          kind: "choice",
          options: [
            { value: RETRY, title: `Try again with ${fallbackModel}` },
            { value: KEEP, title: "Keep the refusal" },
          ],
        },
      ],
    },
    // Only an explicit retry switches the model.
    answer: (reply) => (reply.action === "accept" && reply.content.choice === RETRY ? RETRY : KEEP),
  };
}
