// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { Part } from "./flow-types.ts";
import { finished } from "./tool-steps.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** Whether an answer's parts read the same. Rows are built anew on every
 * change, so parts are compared by what they hold: the same words, and the
 * same calls, each the record its entry last had. */
export function sameParts(a: readonly Part[], b: readonly Part[]): boolean {
  return a.length === b.length && a.every((part, index) => samePart(part, b[index]));
}

function samePart(a: Part, b: Part | undefined): boolean {
  if (b === undefined || a.key !== b.key) return false;
  switch (a.kind) {
    case "text":
      return b.kind === "text" && a.text === b.text;
    case "thought":
      return b.kind === "thought" && a.text === b.text;
    case "page":
      return b.kind === "page" && a.page === b.page;
    case "card":
      return b.kind === "card" && a.row === b.row;
    case "proposal":
      return b.kind === "proposal" && a.proposal === b.proposal;
    case "answer":
      return b.kind === "answer" && a.answer === b.answer;
    case "asked":
      return b.kind === "asked" && a.asked === b.asked;
    case "tool":
      return (
        b.kind === "tool" &&
        a.call === b.call &&
        a.preview === b.preview &&
        sameParts(a.work, b.work)
      );
    case "tools":
      return b.kind === "tools" && sameParts(a.parts, b.parts);
    case "subagents":
      return b.kind === "subagents" && sameParts(a.calls, b.calls);
  }
}

/** Whether a call's result only says again what its subagent's work ends
 * with, which that work already draws: a subagent's report is its last words,
 * and what the start of a subagent tells the agent before them isn't for the
 * person. One cut at the transcript's cap says less than those words do, when
 * what it kept is among them. */
export function resultRepeats(call: ToolEntry, work: readonly Part[]): boolean {
  const last = work.findLast((part) => part.kind === "text");
  if (last?.kind !== "text" || call.output === undefined) return false;
  const cut = call.outputChars !== undefined && call.outputChars > call.output.length;
  return cut
    ? last.text.includes(call.output.replace(/…$/, "").slice(-200))
    : call.output.trim().endsWith(last.text.trim());
}

/** The step a running turn is on, which its live row draws: its newest call
 * still running, when nothing it said or showed comes after it. A subagent's
 * call has a row of its own, which says it works. */
export function liveStep(parts: readonly Part[]): ToolEntry | undefined {
  const last = parts.at(-1);
  if (last?.kind === "tool") return finished(last.call) ? undefined : last.call;
  if (last?.kind === "tools") return liveStep(last.parts);
  return undefined;
}
