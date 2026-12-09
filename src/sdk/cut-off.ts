import type { ResumeMode } from "./preferences.ts";

/** Whether a cut-off turn ended from a clean stop/update/restart or from a crash. */
export type CutOffKind = "clean" | "crash";

/** What Matter tells an agent whose turn an interruption cut off, as Matter's own message. */
export const CONTINUE_TEXT =
  "Your last turn was cut off when Matter or its quark stopped (quit, updated, restarted, or crashed), and anything you were running stopped with it. It is running again: carry on where you left off.";

/** Brief context prepended to a queued follow-up message after a cut-off turn so
 * the agent knows its earlier turn stopped before reading the person's message. */
export const CONTINUE_QUEUED_NOTE =
  "Note: your previous turn was cut off when Matter or its quark stopped, and anything you were running stopped with it. The follow-up message below was queued before the stop.";

/** Added to `CONTINUE_TEXT` when one or more of the agent's subagents were also
 * cut off and are already resuming, so the parent doesn't duplicate their work. */
export function continueText(resumingHelpers: readonly string[] = []): string {
  if (resumingHelpers.length === 0) return CONTINUE_TEXT;
  const named = resumingHelpers.map((name) => `"${name}"`).join(", ");
  return `${CONTINUE_TEXT} Your subagent${resumingHelpers.length === 1 ? "" : "s"} (${named}) ${resumingHelpers.length === 1 ? "was" : "were"} also cut off and ${resumingHelpers.length === 1 ? "is" : "are"} resuming — wait for ${resumingHelpers.length === 1 ? "it" : "them"} or read ${resumingHelpers.length === 1 ? "it" : "them"} instead of duplicating that work.`;
}

/** The message that carries `turn` on: one per cut-off turn, by its ID. */
export const continueId = (turn: string) => `continue:${turn}`;

/** The turn a carry-on message carries on, by its ID; none for another message. */
export const continuedTurn = (id: string): string | undefined =>
  id.startsWith(continueId("")) ? id.slice(continueId("").length) : undefined;

/** Work cut off longer ago than this waits for the person. */
export const CUT_OFF_MAX_AGE = 24 * 60 * 60 * 1_000;

/** What the rule reads of a journal's entries, stored or public alike. */
interface Journaled {
  kind: string;
  id: string;
  at: number;
  outcome?: string;
  reason?: string;
  cutOff?: boolean;
  cutOffKind?: CutOffKind;
}

/** Infers whether a cut-off turn was a clean stop/restart or a crash, including
 * journals written before `cutOffKind` existed (crash repairs have no `reason`). */
function cutOffKindOf(entry: Pick<Journaled, "cutOffKind" | "reason">): CutOffKind {
  if (entry.cutOffKind) return entry.cutOffKind;
  return entry.reason ? "clean" : "crash";
}

/** Why a cut-off turn waits for the person instead of continuing on its own. */
export type CutOffHoldReason = "again" | "old" | "crash" | "ask";

/** The conversation's last turn, cut off by Matter or its quark stopping:
 * carried on now, or held for the person with why. */
export type CutOff =
  | { kind: "now"; turn: string; hasQueued: boolean }
  | { kind: "held"; turn: string; reason: CutOffHoldReason; hasQueued: boolean };

/**
 * The last turn, when Matter or its quark cut it off (`cutOff`) and it wasn't
 * carried on yet. Each is carried on once, by its own message.
 * - Older than 24 hours (`"old"`) always waits for the person.
 * - Under `"ask"`, every cut-off turn waits for the person (`"ask"`).
 * - Under `"clean"`, crash cut-offs wait for the person (`"crash"`), while clean
 *   restarts and updates continue automatically (including back-to-back updates).
 * - Under `"always"`, a crash cut-off whose previous turn was also a crash
 *   carry-on waits for the person (`"again"`) so crash loops don't repeat;
 *   clean restarts and updates never trip the crash-loop guard.
 */
export function cutOffTurn(
  entries: readonly Journaled[],
  waiting: number,
  now: number,
  mode: ResumeMode = "always",
): CutOff | undefined {
  const turns = entries.filter((entry) => entry.kind === "turn");
  const last = turns.at(-1);
  if (last?.outcome !== "interrupted" || !last.cutOff) return undefined;
  const ids = new Set(entries.map((entry) => entry.id));
  if (ids.has(continueId(last.id))) return undefined;
  const hasQueued = waiting > 0;
  if (now - last.at > CUT_OFF_MAX_AGE)
    return { kind: "held", turn: last.id, reason: "old", hasQueued };
  if (mode === "ask") return { kind: "held", turn: last.id, reason: "ask", hasQueued };
  const kind = cutOffKindOf(last);
  if (kind === "crash") {
    if (mode === "clean") return { kind: "held", turn: last.id, reason: "crash", hasQueued };
    const previous = turns.at(-2);
    if (previous && ids.has(continueId(previous.id)) && cutOffKindOf(previous) === "crash")
      return { kind: "held", turn: last.id, reason: "again", hasQueued };
  }
  return { kind: "now", turn: last.id, hasQueued };
}
