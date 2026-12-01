// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import { type AskedReply, type AgentEntry as Entry, helperHere } from "../../sdk/agent-entries.ts";
import { targetKey } from "../../sdk/conversations.ts";
import type { AnswerEntry, AskedEntry } from "./flow-types.ts";
import type { PendingAsk } from "./RequestCards.tsx";
import { type QuarkTools, stepOf } from "./tool-steps.ts";
import type { ConversationRequest, ConversationTool as ToolEntry } from "./types.ts";

/** The calls a transcript draws as steps, by their records' IDs. */
export const stepIds = (entries: readonly Entry[]): Set<string> =>
  new Set(entries.flatMap((entry) => (entry.kind === "tool" ? [entry.id] : [])));

/** How the person answered each call's approval, by the call's record: the
 * latest answer for each call the transcript draws a step for. */
export function answersByCall(entries: readonly Entry[]): Record<string, AnswerEntry> {
  const steps = stepIds(entries);
  const answers: Record<string, AnswerEntry> = {};
  for (const entry of entries)
    if (entry.kind === "answer" && entry.call !== undefined && steps.has(entry.call))
      answers[entry.call] = entry;
  return answers;
}

type Answered = Extract<AskedReply, { kind: "answered" }>["answers"][number];

/** How the person answered one thing an agent asked, in a line: what they
 * picked, their own words, only that they answered, for a secret, or that
 * they left it empty. */
function repliedWords(answer: Answered, who?: string): string {
  if (who !== undefined) {
    const value =
      "secret" in answer
        ? undefined
        : [...answer.chose, ...(answer.said === undefined ? [] : [answer.said])].join(", ");
    return `Answered by ${who}${value ? `: ${value}` : ""}`;
  }
  if ("secret" in answer) return "You answered";
  const picked = answer.chose.join(", ");
  if (answer.said === undefined) return picked ? `You chose ${picked}` : "You gave no answer";
  return picked ? `You chose ${picked} and said: ${answer.said}` : `You said: ${answer.said}`;
}

/** What a question's row reads as: the form's own words, when it has them,
 * then each thing asked over how the person answered it. A decline, and the
 * accepting of a form that asked for nothing more, is said once, at the end. */
export function askedLines({
  message,
  reply,
  answeredBy,
}: Pick<AskedEntry, "message" | "reply" | "answeredBy">): { asked: string; replied?: string }[] {
  const lead = message === undefined ? [] : [{ asked: `Asked: ${message}` }];
  if (reply.kind === "answered" && reply.answers.length > 0)
    return [
      ...lead,
      ...reply.answers.map((answer) => ({
        asked: `Asked: ${answer.question}`,
        replied: repliedWords(answer, answeredBy),
      })),
    ];
  const asked =
    reply.kind === "declined"
      ? [...lead, ...reply.questions.map((question) => ({ asked: `Asked: ${question}` }))]
      : lead;
  return [
    ...asked.slice(0, -1),
    {
      asked: asked.at(-1)?.asked ?? "Asked a question",
      replied:
        reply.kind === "declined"
          ? "You declined"
          : answeredBy === undefined
            ? "You accepted"
            : `Answered by ${answeredBy}`,
    },
  ];
}

/** How the person answered an approval, as its quiet line says it, under its
 * step when it has one, which already names what was asked: nothing for
 * allowing once, since an allowed step is a step. Allowing from then on is
 * said where it was chosen; "for this app" only when the app asked about a
 * call of its own. */
export function answeredWords(answer: AnswerEntry): string | undefined {
  switch (answer.decision) {
    case "allow_once":
      return undefined;
    case "allow_always":
      return answer.app ? "Allowed for this app" : "Allowed from now on";
    case "reject_once":
    case "reject_always":
      return "Declined";
  }
}

/** What waits for the person, by the record of the call each is for: the
 * step says it waits, and the panel over the box answers it. */
export function waitingCalls(
  requests: readonly ConversationRequest[],
): Record<string, ConversationRequest[]> {
  const under: Record<string, ConversationRequest[]> = {};
  for (const request of requests) {
    const call = request.kind === "approval" ? request.approval.call : undefined;
    if (call !== undefined) under[call] = [...(under[call] ?? []), request];
  }
  return under;
}

/** Whether a call's app shows under its step: once the call runs, never while
 * an approval of the call itself waits, nor once the person declined it. An
 * approval the app raised for a call of its own leaves it drawn: the app is
 * live, and that call waits on the person. */
export function appShown(
  call: Pick<ToolEntry, "id" | "status">,
  approvals: readonly { call?: string; app?: true }[],
): boolean {
  if (call.status === "declined") return false;
  return !approvals.some((approval) => approval.call === call.id && !approval.app);
}

/** What waits for the person, oldest first, as the panel over the box holds
 * it: one of a subagent's calls named for the subagent that asks, and a
 * helper's own helper's by the helper that started it, whose row is the
 * list's ("Write note file, started by Delegate a note"). `entries`
 * need hold only the calls (`EntryFacts.answers` does, the same while words stream). */
export function pendingAsks(
  requests: readonly ConversationRequest[],
  entries: readonly Entry[],
  quarkTools?: QuarkTools,
): PendingAsk[] {
  const calls = new Map(
    entries.flatMap((entry) => (entry.kind === "tool" ? [[entry.id, entry] as const] : [])),
  );
  return requests
    .map((request) => {
      // A helper's, named by its row's words; one deeper than the list, by
      // the row it is under too, the helper that started it.
      if (request.helper) {
        const row = calls.get(request.helper.call);
        const under =
          row &&
          request.owner.kind === "helper" &&
          helperHere(row.subagent?.helper) !== request.owner.helper
            ? stepOf(row, quarkTools).label
            : undefined;
        return {
          request,
          whose: under ? `${request.helper.name}, started by ${under}` : request.helper.name,
        };
      }
      const call = request.kind === "approval" ? request.approval.call : undefined;
      const step = call === undefined ? undefined : calls.get(call);
      // The helper's own call, where its engine names no step of it.
      const subagent = step?.subagent
        ? step
        : step?.parent === undefined
          ? undefined
          : calls.get(step.parent);
      return { request, ...(subagent ? { whose: stepOf(subagent, quarkTools).label } : {}) };
    })
    .toSorted((a, b) => askedAtOf(a.request) - askedAtOf(b.request));
}

/** The subagents that wait for the person, and on what: those whose own
 * step a card waits on, or the helper's call itself, where its engine names
 * no step (Codex asking about an MCP server's tool). An approval among a
 * subagent's cards comes first, as `agentStandingOf` puts it. One map for the
 * conversation, so a helper says the same wherever its row is drawn. `steps`
 * are the conversation's calls by record. */
export function waitingSubagents(
  requests: readonly ConversationRequest[],
  steps: ReadonlyMap<string, ToolEntry>,
): SubagentWaits {
  const waits = new Map<string, PersonWait>();
  for (const request of requests) {
    const call = request.kind === "approval" ? request.approval.call : undefined;
    const step = call === undefined ? undefined : steps.get(call);
    const id = request.helper ? request.helper.call : step?.subagent ? step.id : step?.parent;
    if (id === undefined) continue;
    if (waits.get(id) !== "approval") waits.set(id, personWaitOf([request]));
  }
  // A helper on another computer: what it asks there, as its row says,
  // while that computer is heard. A running row's own `unheard` says it
  // isn't (off here, not reachable, a stop not there yet): its last asks are
  // old then, and where its computer stands comes first.
  for (const step of steps.values()) {
    const helper = step.subagent;
    if (!helper?.asks || helper.state !== "running" || helper.unheard !== undefined) continue;
    if (waits.get(step.id) !== "approval") waits.set(step.id, helper.asks);
  }
  return waits;
}

/** What an agent waits on the person for, as a row or its line says it:
 * the person's own standings of `AgentStanding` that a card asks. */
export type PersonWait = "approval" | "input";

/** What a running turn waits on, as its live line says it: the person, or,
 * while only a helper's card waits, its own work; `asked` while the card over
 * the box is its own, which is the ask and leaves the line nothing to say. */
export type LiveWait = PersonWait | "waiting" | "asked";

/** What `requests` wait on the person for, as `agentStandingOf` decides it:
 * the agent's own question is answered; an approval, a form or a
 * confirmation is approved, and comes first. */
export const personWaitOf = (requests: readonly ConversationRequest[]): PersonWait =>
  requests.every((request) => request.kind === "question" && request.question.message === undefined)
    ? "input"
    : "approval";
/** The conversation's subagents that wait on the person, by their row's record. */
export type SubagentWaits = ReadonlyMap<string, PersonWait>;

/** When a card waiting on the person was shown. */
export const askedAtOf = (request: ConversationRequest): number =>
  request.kind === "approval"
    ? request.approval.askedAt
    : request.kind === "question"
      ? request.question.askedAt
      : request.request.askedAt;

/** The tree's asks over a helper's own view, after the helper's own: each
 * named by its row where the asker is a row of this view's list, which then
 * says it waits (`waitingSubagents`), else as the tree names it. An ask the
 * helper's own conversation holds already shows once. */
export function withTreeAsks(
  own: readonly PendingAsk[],
  tree: readonly PendingAsk[],
  steps: ReadonlyMap<string, ToolEntry>,
): PendingAsk[] {
  const key = ({ request }: PendingAsk) =>
    request.kind === "confirmation"
      ? `confirmation:${request.request.id}`
      : `${targetKey(request.owner)}:${request.kind}:${request.kind === "approval" ? request.approval.id : request.question.id}`;
  const held = new Set(own.map(key));
  const rows = [...steps.values()];
  return [
    ...own,
    ...tree
      .filter((ask) => !held.has(key(ask)))
      .map((ask): PendingAsk => {
        const { request } = ask;
        if (!request.helper || request.owner.kind !== "helper") return ask;
        const helper = request.owner.helper;
        const row = rows.find((step) => helperHere(step.subagent?.helper) === helper);
        return row
          ? {
              request: { ...request, helper: { call: row.id, name: request.helper.name } },
              whose: request.helper.name,
            }
          : ask;
      }),
  ].toSorted((a, b) => askedAtOf(a.request) - askedAtOf(b.request));
}
