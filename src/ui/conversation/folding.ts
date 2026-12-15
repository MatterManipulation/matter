// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { ToolCalls } from "../../sdk/agents.ts";
import type { Fold, Part, ToolPart, WorkPart } from "./flow-types.ts";
import { sameParts } from "./parts.ts";
import { outcomeOf, type QuarkTools } from "./tool-steps.ts";
import type { ConversationPlan as PlanEntry, ConversationTool as ToolEntry } from "./types.ts";
import { workGroups } from "./work-sentences.ts";

/** Whether the plan has steps and every one of them is completed. */
export const planDone = (plan: PlanEntry): boolean =>
  plan.steps.length > 0 && plan.steps.every((step) => step.status === "completed");

/**
 * Where a turn's plan is drawn among the parts it draws: before its closing
 * run of words once the turn has ended with every step done, so the answer
 * ends the turn. Nothing while it runs, a step is open or it ends on anything
 * but words: the plan reads last then. Find walks the same order.
 */
export function planAt(
  parts: readonly Part[],
  plan: PlanEntry | undefined,
  live: boolean,
): number | undefined {
  if (live || !plan || !planDone(plan) || parts.at(-1)?.kind !== "text") return undefined;
  let at = parts.length;
  while (at > 0 && parts[at - 1]?.kind === "text") at -= 1;
  return at;
}

/** Work folds once two steps or thoughts follow one another; a call alone stays itself. */
const FOLD_FROM = 2;

/**
 * What of a turn's words stay in view once its steps fold: its answer
 * (`answerOf`), of those its row holds. What it said in passing folds with
 * the steps.
 */
export function keptAnswers(
  turn: string | null,
  answers: ReadonlyMap<string, readonly { id: string }[]>,
  parts: readonly Part[],
): Set<string> {
  const here = new Set(parts.flatMap((part) => (part.kind === "text" ? [part.key] : [])));
  const said = turn === null ? [] : (answers.get(turn) ?? []);
  return new Set(said.flatMap((reply) => (here.has(reply.id) ? [reply.id] : [])));
}

/** The words a row said after its last call. */
export function lastWords(parts: readonly Part[]): ReadonlySet<string> {
  const lastCall = parts.findLastIndex((part) => part.kind === "tool");
  return new Set(
    parts.slice(lastCall + 1).flatMap((part) => (part.kind === "text" ? [part.key] : [])),
  );
}

/** What a turn that stopped last said to the person: its words after its
 * last call or, when it ended on a call, the last it said before one. An
 * agent's words to the person never fold into its work. */
export function lastSaid(parts: readonly Part[]): ReadonlySet<string> {
  const after = lastWords(parts);
  if (after.size > 0) return after;
  const last = parts.findLast((part) => part.kind === "text");
  return new Set(last ? [last.key] : []);
}

/** A finished turn's parts as its steps and its closing answer, the turn's
 * own (`answerOf`). A completed row with no answer, words, a plan or a page,
 * folds nothing, so no answer is ever hidden; a stopped one (`bare`) has none
 * to hide. What the person
 * needs in view stays out of the fold, where it came: a subagent it started,
 * a call that shows a card, an app, a picture it made or the way to a window
 * it opened, a page, and a plan. */
export function foldTurn(
  parts: readonly Part[],
  turnAnswer: ReadonlySet<string>,
  { bare = false }: { bare?: boolean } = {},
): { steps: Part[]; answer: Part[] } | undefined {
  const answer = parts.filter((part) => part.kind === "text" && turnAnswer.has(part.key));
  // A plan it proposed or a page it showed is an answer too, and stays in view.
  const shown = parts.some((part) => part.kind === "proposal" || part.kind === "page");
  if (!answer.length && !bare && !shown) return undefined;
  // A failure the completed turn got past folds with the rest, its line counting
  // it; a stopped turn (`bare`) keeps it in view.
  const inView = (call: ToolEntry) => (bare ? staysInView(call) : keepsOtherwise(call));
  const calls = parts.some(
    (part) => part.kind === "tool" && !startsSubagent(part) && !inView(part.call),
  );
  const stays = (part: Part) =>
    answer.includes(part) ||
    (part.kind === "tool" && startsSubagent(part)) ||
    // A fold needs a call in it: with none to tuck away, only thinking folds.
    (!calls && part.kind !== "thought") ||
    part.kind === "page" ||
    part.kind === "card" ||
    part.kind === "proposal" ||
    part.kind === "asked" ||
    (part.kind === "tool" && inView(part.call));
  const steps = parts.filter((part) => !stays(part));
  // A fold holds what was done: where no step ran, was declined or was
  // thought, nothing folds, and a call that never ran stays a row of its own.
  if (!steps.some(didSomething)) return undefined;
  return { steps, answer: parts.filter(stays) };
}

/** Whether a step did something: a call that completed, failed or was
 * declined, or a thought. */
const didSomething = (part: Part) =>
  part.kind === "thought" ||
  (part.kind === "tool" && ["completed", "failed", "declined"].includes(outcomeOf(part.call)));

/** Each completed turn's summary, by its end, while its steps and the
 * quarks' tools stay the same: a streamed word names no earlier fold again. */
const summaries = new WeakMap<
  object,
  { steps: readonly Part[]; quarkTools: QuarkTools | undefined; summary: Fold["summary"] }
>();

export function summaryOf(
  end: object,
  steps: readonly Part[],
  quarkTools: QuarkTools | undefined,
): Fold["summary"] {
  const kept = summaries.get(end);
  if (kept && kept.quarkTools === quarkTools && sameParts(kept.steps, steps)) return kept.summary;
  const summary = stepsSummary(steps, quarkTools);
  summaries.set(end, { steps, quarkTools, summary });
  return summary;
}

/** What a fold's steps did, counted: the calls that ran by what they do,
 * then its thinking. A subagent is never among them: it keeps a row of its own. A call cancelled, declined or never
 * started did nothing, so it isn't counted, though a decline still shows on
 * the line (a group with no words). A fold always holds one of those
 * (`foldTurn`). */
export function stepsSummary(steps: readonly Part[], quarkTools?: QuarkTools): Fold["summary"] {
  const calls = steps.flatMap((part) => (part.kind === "tool" ? [part.call] : []));
  const ran = calls.filter((call) => ["completed", "failed"].includes(outcomeOf(call)));
  const declined = calls.filter((call) => outcomeOf(call) === "declined").length;
  const thoughts = steps.filter((part) => part.kind === "thought").length;
  return [
    ...workGroups(ran, quarkTools).map(({ text, count, failed, declined }) => ({
      text,
      count,
      failed,
      declined,
    })),
    ...(thoughts
      ? [
          {
            text: thoughts === 1 ? "Thought" : `Thought ${thoughts} times`,
            count: thoughts,
            failed: 0,
            declined: 0,
          },
        ]
      : []),
    ...(declined ? [{ text: "", count: 0, failed: 0, declined }] : []),
  ];
}

/** A turn's folded steps as its fold opens onto them, its thinking between
 * them, but never one fold of the same steps again: one run shows its steps
 * themselves. */
export function openedFold(steps: Part[]): Part[] {
  const folded = foldParts(steps, true);
  return folded.length === 1 && folded[0]?.kind === "tools" ? steps : folded;
}

/** Whether what a call draws under it keeps it in view as a step of its own,
 * out of any fold: a failure, a card, gluons, an app, a picture it made or
 * the way to a window it opened. A picture it returned or read, a page's
 * screenshot, folds with it. */
const staysInView = (call: ToolEntry) => outcomeOf(call) === "failed" || keepsOtherwise(call);
/** What a call draws that keeps it in view, whatever its outcome. */
const keepsOtherwise = (call: ToolEntry) =>
  call.card !== undefined ||
  call.ended !== undefined ||
  call.gluons !== undefined ||
  call.app !== undefined ||
  call.opened !== undefined ||
  !!call.images?.some((image) => image.made);

/** Whether a call starts a subagent: it says so, it is of the engines' kind
 * for one, as it is before the subagent reports in, or work came under it. */
export const startsSubagent = ({ call, work }: ToolPart) =>
  call.subagent !== undefined || call.toolKind === "think" || work.length > 0;

/**
 * Parts as they read: calls that follow one another as one line, keyed by the
 * first so it keeps its place and its open state as calls join it, and
 * subagents started together as one stack of rows. What keeps a call in view
 * stays itself. Thoughts belong to the ordered run when read (`reads`), never
 * separating its calls. A subagent row keeps the thoughts following it.
 */
export function foldParts(
  parts: readonly Part[],
  reads: boolean,
  asked: ReadonlySet<string> = new Set(),
): Part[] {
  const out: Part[] = [];
  let work: WorkPart[] = [];
  let subagents: ToolPart[] = [];
  let passed: Part[] = [];
  const flush = () => {
    const first = work[0];
    if (first && work.length >= FOLD_FROM && work.some((part) => part.kind === "tool"))
      out.push({ kind: "tools", key: first.key, parts: work });
    else out.push(...thoughtsTogether(work));
    const lead = subagents[0];
    if (lead) out.push({ kind: "subagents", key: `subagents:${lead.key}`, calls: subagents });
    out.push(...passed);
    work = [];
    subagents = [];
    passed = [];
  };
  for (const [index, part] of parts.entries()) {
    if (part.kind === "tool" && startsSubagent(part)) {
      if (work.length) flush();
      subagents.push(part);
    } else if (part.kind === "tool" && !staysInView(part.call) && !asked.has(part.call.id)) {
      if (subagents.length) flush();
      work.push(part);
    } else if (part.kind === "thought" && !reads) {
      // Goes unread, here or as the strip's.
    } else if (part.kind === "thought" && subagents.length > 0) {
      const last = passed.at(-1);
      if (parts[index - 1]?.kind === "thought" && last?.kind === "thought")
        passed.splice(-1, 1, ...thoughtsTogether([last, part]));
      else passed.push(part);
    } else if (part.kind === "thought") {
      work.push(part);
    } else {
      flush();
      out.push(part);
    }
  }
  flush();
  return out;
}

/**
 * Parts as `shown` lets them read (`ToolCalls`). A step that waits for the
 * person (`asked`, by its call's record) or failed always shows, and so does
 * one that keeps something in view (a card, an app, a picture it made, a
 * window it opened), a subagent it started, and what the agent said,
 * proposed or showed. Hide successful leaves out the steps that completed;
 * Hide all and Zen every other step, and Zen its thinking too.
 */
export function shownParts(
  parts: readonly Part[],
  shown: ToolCalls,
  asked: ReadonlySet<string>,
): Part[] {
  if (shown === "showAll" && asked.size === 0) return [...parts];
  const keeps = (call: ToolEntry) => {
    const outcome = outcomeOf(call);
    return (
      shown === "showAll" ||
      asked.has(call.id) ||
      outcome === "failed" ||
      staysInView(call) ||
      (shown === "hideSuccessful" && outcome !== "completed")
    );
  };
  return parts.flatMap((part): Part[] => {
    switch (part.kind) {
      case "tool":
        return startsSubagent(part) || keeps(part.call) ? [part] : [];
      case "tools": {
        return foldParts(shownParts(part.parts, shown, asked), true, asked);
      }
      case "thought":
        return shown === "zen" ? [] : [part];
      default:
        return [part];
    }
  });
}

/** Adjacent thoughts share a quiet row; a step between them keeps its place.
 * Find walks the same parts, so what it finds opens where it is drawn. */
export function thoughtsTogether(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (part.kind === "thought" && last?.kind === "thought")
      out[out.length - 1] = {
        ...last,
        text: `${last.text}\n\n${part.text}`,
        ids: [...(last.ids ?? [last.key]), ...(part.ids ?? [part.key])],
      };
    else out.push(part);
  }
  return out;
}
