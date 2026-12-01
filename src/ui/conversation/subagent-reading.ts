// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import { AGENT_STANDING_WORDS } from "../../sdk/agent-state.ts";
import { AGENT_ENGINE_NAMES } from "../../sdk/agents.ts";
import { codedFailureIn } from "../../sdk/mcp-results.ts";
import { answerOf, answerStart, firstLine } from "../../sdk/turn-answer.ts";
import { workingLine } from "../../sdk/working-line.ts";
import type { Part, Row, ToolPart } from "./flow-types.ts";
import { startsSubagent } from "./folding.ts";
import { markdownWords } from "./markdown/words.ts";
import { resultRepeats } from "./parts.ts";
import type { PersonWait } from "./requests.ts";
import { subagentInput } from "./subagent-reading-schema.ts";
import { finished, outcomeOf, type QuarkTools, stepOf } from "./tool-steps.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** A record and every call it sits under, so each opens to show it. */
export function revealed(entries: readonly Entry[], entry: string | undefined): Set<string> {
  const open = new Set<string>();
  if (entry === undefined) return open;
  const parents = new Map(
    entries.flatMap((entry) =>
      "parent" in entry && entry.parent ? [[entry.id, entry.parent] as const] : [],
    ),
  );
  for (let id: string | undefined = entry; id !== undefined && !open.has(id); id = parents.get(id))
    open.add(id);
  return open;
}

/** Whether a row's newest thing is a subagent at work, whose own row says that
 * it works and for how long. */
export function endsOnSubagentAtWork(parts: readonly Part[]): boolean {
  const last = parts.at(-1);
  const calls = last?.kind === "subagents" ? last.calls : last?.kind === "tool" ? [last] : [];
  return calls.some(({ call }) => isSubagentAtWork(call));
}

/** A subagent at work: running, or called with its engine yet to say it started,
 * which for the later of several takes seconds while the chat already counts it. */
export const isSubagentAtWork = (entry: Entry): boolean =>
  entry.kind === "tool" &&
  (entry.subagent?.state === "running" ||
    (entry.subagent === undefined &&
      entry.toolKind === "think" &&
      (entry.status === "pending" || entry.status === "in_progress")));

/** Whether a subagent's row opens its work: the engine's own, read from
 * this journal, or a helper's own conversation. A helper's row with no
 * conversation of its (as a fork copies one) opens nothing. */
export const opensItsWork = (call: Pick<ToolEntry, "subagent">): boolean =>
  // One on another computer opens there, or says in the column why it can't.
  call.subagent?.helper !== undefined || call.subagent?.runs?.access === undefined;

/** The computer a helper works on, by the name its row shows, when that
 * is another one. */
export const computerOf = (call: Pick<ToolEntry, "subagent">): string | undefined => {
  const helper = call.subagent?.helper;
  return typeof helper === "object" ? helper.on.name : undefined;
};

/** Why a helper on another computer at work isn't heard now, in the words
 * its row and its card say it in, in place of what it does; none while it
 * is heard. */
function unheardWords(call: Pick<ToolEntry, "subagent">): string | undefined {
  const on = computerOf(call);
  const unheard = call.subagent?.state === "running" ? call.subagent.unheard : undefined;
  if (on === undefined || unheard === undefined) return undefined;
  switch (unheard) {
    case "off":
      return "Off here";
    case "update":
      return "Needs an update";
    case "unreachable":
      return `${on} isn't reachable.`;
    case "unanswered":
      return `${on} didn't answer`;
    case "stop":
      return `The stop hasn't reached ${on} yet`;
    case "narrower":
      return `Its narrower access hasn't reached ${on} yet`;
  }
}

/** The key Find names a subagent's row's words by: while its current match is
 * in them, the row shows them whole. */
export const subagentWordsKey = (call: string) => `subagent-words:${call}`;

/** A subagent's row where its starter was told how its work ended, that it
 * answered and waits on what it started, or that it asks (`AgentEntry`'s
 * `ended`): as it was then, never as it is now. */
export interface SubagentEnd {
  /** The message that told it, which Find names the row's words by. */
  key: string;
  at: number;
  state: "done" | "failed" | "stopped" | "asks" | "waiting";
  /** The answer's first line or the failure's reason, as a row's line reads. */
  line: string;
}

/** What an ended row says of how that work ended: the words the list over
 * the box counts ends in, and the one a question waits in. */
export const ENDED_WORDS: Readonly<Record<SubagentEnd["state"], string>> = {
  done: "Finished",
  failed: AGENT_STANDING_WORDS.failed,
  stopped: "Stopped",
  asks: AGENT_STANDING_WORDS.input,
  waiting: AGENT_STANDING_WORDS.waiting,
};

/** Words as a row's quiet line: their first line as plain words; one that
 * only leads into what follows ("Done:") reads whole without its colon. */
export const quietLine = (text: string): string =>
  markdownWords(firstLine(text)).replace(/\s+/g, " ").trim().replace(/:$/, "");

/** The subagent's recorded state, wherever its identity is drawn: a helper
 * whose own turn does nothing while what it started goes on is waiting. */
export function subagentState(
  call: ToolEntry,
): "Running" | "Waiting" | "Done" | "Failed" | "Stopped" {
  if (isSubagentAtWork(call)) return call.subagent?.waits ? "Waiting" : "Running";
  const status = outcomeOf(call);
  return status === "completed" ? "Done" : status === "failed" ? "Failed" : "Stopped";
}

/** What a subagent's state says, wherever it is named: what it waits on the
 * person for while a card of its waits (`waits`, from the conversation's one
 * map, `waitingSubagents`), whether or not its turn ended (a question that
 * outlives it), in the kit's words, else its recorded state. */
export function subagentSays(call: ToolEntry, waits: PersonWait | undefined): string {
  const says = waits ? AGENT_STANDING_WORDS[waits] : subagentState(call);
  const on = computerOf(call);
  return on === undefined ? says : `${says} · ${on}`;
}

/** What a subagent's card under the pointer says: what it runs on, and its
 * state; on another computer, that computer once, with its engine first
 * ("Codex · Mac"), and only in its state where nothing says what it runs on. */
export function cardWords(
  call: ToolEntry,
  waits: PersonWait | undefined,
  runsWords: string,
): { runsLine: string; says: string } {
  const runs = call.subagent?.runs;
  const on = computerOf(call);
  const named = on !== undefined && runs !== undefined;
  // Its computer not heard, that is where it stands, and what it waited on is old.
  const unheard = unheardWords(call);
  return {
    runsLine: [named && `${AGENT_ENGINE_NAMES[runs.engine]} · ${on}`, runsWords]
      .filter(Boolean)
      .join(" · "),
    says:
      unheard ??
      (named
        ? waits
          ? AGENT_STANDING_WORDS[waits]
          : subagentState(call)
        : subagentSays(call, waits)),
  };
}

/** A subagent row's quiet line, its line from `rowsOf`: what it waits on
 * the person for is said once, by the strip's count over the card that
 * names it, and its row shows only its sign. */
export const subagentLine = (part: ToolPart): string => part.preview ?? "";

/** A row's quiet line where it is drawn: on another computer, what its
 * card waits on there, whose panel isn't here to say it; else its line. */
export const rowLine = (part: ToolPart, waits: PersonWait | undefined): string =>
  waits && computerOf(part.call) !== undefined && isSubagentAtWork(part.call)
    ? AGENT_STANDING_WORDS[waits]
    : subagentLine(part);

/** What a count of the ended in the list over the box says, and what it
 * names: pressed, the list shows those alone (`SubagentListState.filter`). */
export interface SubagentCount {
  text: string;
  tone?: "problem";
  filter: SubagentFilter;
}

/** How a subagent ended, as the list over the box counts it. */
export type SubagentFilter = "finished" | "stopped" | "failed";

/** How a subagent that is no longer at work ended. */
export function endedAs(call: Pick<ToolEntry, "status" | "subagent">): SubagentFilter {
  const status = outcomeOf(call);
  return status === "completed" ? "finished" : status === "failed" ? "failed" : "stopped";
}

/** What the line over the box says of the subagents of now: who asks the
 * person, else who failed unseen, else who just finished, else how many work.
 * `who`, the one it names, alone gives way where there is too little room. */
export function workWords(
  asks: readonly string[],
  failed: readonly string[],
  finished: string | undefined,
  working: number,
): { who?: string; says: string } {
  const [asker] = asks;
  const [broken] = failed;
  if (asks.length > 1) return { says: `${asks.length} ask you` };
  if (asker !== undefined) return { who: asker, says: "asks you" };
  if (failed.length > 1) return { says: `${failed.length} failed` };
  if (broken !== undefined) return { who: broken, says: "failed" };
  if (finished !== undefined) return { who: finished, says: "finished" };
  return { says: `${working} at work` };
}

/** How the list over the box counts the ended: finished, stopped and failed
 * apart, each said only when there is one. */
export function endedWords(ends: readonly SubagentFilter[]): SubagentCount[] {
  const count = (filter: SubagentFilter) => ends.filter((each) => each === filter).length;
  return (["finished", "stopped", "failed"] as const).flatMap((filter) =>
    count(filter)
      ? [
          {
            text: `${count(filter)} ${filter}`,
            ...(filter === "failed" ? { tone: "problem" as const } : {}),
            filter,
          },
        ]
      : [],
  );
}

/** What a subagent does now, in its engine's words if it says (a helper's
 * row says its conversation's working line), else as a working line reads its
 * `steps`: the newest still in hand (one that ended beside it doesn't hide
 * it), Thinking once all ended, and Starting before its first. */
function subagentDoing(
  call: ToolEntry,
  steps: readonly ToolEntry[],
  quarkTools?: QuarkTools,
): string {
  const said = unheardWords(call) ?? call.subagent?.summary;
  const inHand = steps.findLast((step) => !finished(step));
  const words =
    (said && firstLine(said)) ||
    (steps.length > 0
      ? workingLine(inHand, inHand && stepOf(inHand, quarkTools).label)
      : // On another computer, whose steps don't come here: working once it started.
        computerOf(call) !== undefined && call.subagent?.runs
        ? "Working"
        : "Starting");
  // Claude words a step as "Running" and the step's name, which can be the subagent's own.
  return words === `Running ${stepOf(call, quarkTools).label}` ? "Running" : words;
}

/** A call's records: every record under it, at any depth, in journal order,
 * and the last report Matter gave its agent of it. */
interface CallRecords {
  own: Entry[];
  report?: Extract<Entry, { kind: "message" }>;
}

const NO_RECORDS: CallRecords = { own: [] };

/** Each call's records, read once for each journal: every row of it and Find
 * look theirs up, rather than each walking the whole journal. A record joins
 * a call when its parent is the call or a record already under it. */
const records = new WeakMap<readonly Entry[], ReadonlyMap<string, CallRecords>>();

function recordsOf(entries: readonly Entry[]): ReadonlyMap<string, CallRecords> {
  const known = records.get(entries);
  if (known) return known;
  const byCall = new Map<string, CallRecords>();
  const of = (id: string) => {
    const found = byCall.get(id) ?? { own: [] };
    byCall.set(id, found);
    return found;
  };
  /** Each record's calls above it, nearest first. */
  const above = new Map<string, readonly string[]>();
  for (const entry of entries) {
    if (entry.kind === "message" && entry.report !== undefined) of(entry.report).report = entry;
    if (!("parent" in entry) || !entry.parent) continue;
    const chain = [entry.parent, ...(above.get(entry.parent) ?? [])];
    above.set(entry.id, chain);
    for (const id of chain) of(id).own.push(entry);
  }
  records.set(entries, byCall);
  return byCall;
}

/** Each subagent's line as last worked out, with what it was worked out from:
 * it is read again only when its call, its own records or its report changed,
 * never for a word streamed elsewhere. Markdown is read once for each. */
const previews = new WeakMap<
  ToolEntry,
  { from: CallRecords; quarkTools: QuarkTools | undefined; text: string }
>();

const sameRecords = (a: readonly Entry[], b: readonly Entry[]) =>
  a.length === b.length && a.every((entry, index) => entry === b[index]);

/** The same report or failure its conversation shows, or its newest live activity. */
export function subagentPreview(
  entries: readonly Entry[],
  part: ToolPart,
  quarkTools?: QuarkTools,
): string {
  const from = recordsOf(entries).get(part.call.id) ?? NO_RECORDS;
  const kept = previews.get(part.call);
  if (
    kept &&
    kept.quarkTools === quarkTools &&
    kept.from.report === from.report &&
    sameRecords(kept.from.own, from.own)
  )
    return kept.text;
  const text = readPreview(entries, part, from, quarkTools);
  previews.set(part.call, { from, quarkTools, text });
  return text;
}

function readPreview(
  entries: readonly Entry[],
  part: ToolPart,
  from: CallRecords,
  quarkTools: QuarkTools | undefined,
): string {
  // Ended on another computer, whose records don't come here: why, as its row
  // says, or the answer its row keeps.
  const why = part.call.subagent?.summary;
  if (
    !isSubagentAtWork(part.call) &&
    computerOf(part.call) !== undefined &&
    (why || outcomeOf(part.call) !== "completed")
  )
    return firstLine(why ?? "");
  if (isSubagentAtWork(part.call))
    return subagentDoing(
      part.call,
      from.own.filter(
        (entry): entry is ToolEntry => entry.kind === "tool" && entry.parent === part.call.id,
      ),
      quarkTools,
    );
  const projected = subagentEntries(entries, part, "");
  const ending = projected.findLast((entry) => entry.kind === "turn");
  // A helper done with no final reply says so on its row (`summary`).
  return quietLine(
    ending?.outcome === "failed"
      ? (ending.reason ?? "")
      : answerStart(answerOf(projected)) || (part.call.subagent?.helper ? (why ?? "") : ""),
  );
}

/** A subagent's request, as each engine's call carries it: the `prompt` of
 * its input, or its input itself where that is the prompt. Input cut at the
 * transcript's cap reads as neither, and it was asked what its name says. */

export function askedOf(call: Pick<ToolEntry, "input">): string | undefined {
  const { input } = call;
  if (!input) return undefined;
  if (!input.trimStart().startsWith("{")) return input;
  try {
    const parsed = subagentInput(JSON.parse(input));
    return parsed?.prompt;
  } catch {
    return undefined;
  }
}

/** Every subagent in the journal: each keeps its row where it started, out of
 * any fold (`foldTurn`). */
export function subagentParts(rows: readonly Row[]): ToolPart[] {
  return rows.flatMap((row) => (row.kind === "agent" ? subagentsIn(row.parts) : []));
}

/** The subagents started within these parts, at any depth: a subagent's own
 * are those within its `work`. */
export function subagentsIn(parts: readonly Part[]): ToolPart[] {
  return parts.flatMap((part) =>
    (part.kind === "subagents" ? part.calls : part.kind === "tool" ? [part] : []).flatMap(
      (each) => [...(startsSubagent(each) ? [each] : []), ...subagentsIn(each.work)],
    ),
  );
}

/** A subagent reads through the ordinary transcript. Its task and turn
 * boundaries come from its call, its work from the journal's explicit parents.
 * No engine session is needed, and absent child records stay absent. */
export function subagentEntries(
  entries: readonly Entry[],
  part: ToolPart,
  senderName: string,
): Entry[] {
  const { call, work } = part;
  const agent = { id: call.id, name: stepOf(call).label };
  const turn = `subagent:${call.id}`;
  const { own: under, report } = recordsOf(entries).get(call.id) ?? NO_RECORDS;
  const own = under.flatMap((entry): Entry[] => {
    if (!("parent" in entry)) return [];
    const { parent, ...rest } = entry;
    return [{ ...rest, turn, agent, ...(parent === call.id ? {} : { parent }) }];
  });
  const live = isSubagentAtWork(call);
  const end = call.subagent?.endedAt;
  const at = end ?? own.at(-1)?.at ?? call.at;
  const projected: Entry[] = [
    {
      kind: "message",
      id: `task:${call.id}`,
      at: call.at,
      from: { kind: "agent", name: senderName },
      writer: senderName,
      text: askedOf(call) ?? agent.name,
      delivery: { state: "accepted", turn },
    },
  ];
  if (live || end !== undefined)
    projected.push({ kind: "start", id: `start:${call.id}`, at: call.at, turn, agent });
  projected.push(...own);
  if (!live) {
    const status = outcomeOf(call);
    const callFailure =
      status === "failed" && call.output
        ? codedFailureIn({ content: [{ type: "text", text: call.output }] })
        : undefined;
    const reason =
      callFailure?.message ??
      (status === "failed" && report?.kind === "message"
        ? (report.data &&
            codedFailureIn({ content: [{ type: "text", text: report.data }] })?.message) ||
          call.subagent?.summary ||
          report.text
        : call.subagent?.summary);
    // A cross-engine call answered when it started. Its later failed report
    // owns the ending, and a stopped one has none: the old acknowledgment is
    // not a final answer.
    const handed =
      !callFailure &&
      status !== "cancelled" &&
      !(status === "failed" && report) &&
      call.output &&
      !resultRepeats(call, work)
        ? call.output
        : undefined;
    if (handed)
      projected.push({
        kind: "reply",
        id: `report:${call.id}`,
        at,
        turn,
        agent,
        text: handed,
        final: true,
      });
    else {
      const last = projected.findLastIndex((entry) => entry.kind === "reply");
      const reply = projected[last];
      if (reply?.kind === "reply") projected[last] = { ...reply, final: true };
    }
    projected.push({
      kind: "turn",
      id: turn,
      at,
      agent,
      outcome: status === "failed" ? "failed" : status === "completed" ? "completed" : "cancelled",
      ...(status === "failed" && reason ? { reason } : {}),
    });
  }
  return projected;
}

/** The subagent whose work the record `id` is, by its call: its own view is
 * where that reads. */
export function subagentHolding(entries: readonly Entry[], id: string): string | undefined {
  const entry = entries.find((each) => each.id === id);
  return entry && "parent" in entry ? entry.parent : undefined;
}

/** The call with the record `id` wherever its row draws it: in view, folded
 * away, or under a subagent's call. */
export function findCall(rows: readonly Row[], id: string): ToolPart | undefined {
  const within = (parts: readonly Part[]): ToolPart | undefined => {
    for (const part of parts) {
      const calls = part.kind === "tool" ? [part] : part.kind === "subagents" ? part.calls : [];
      for (const each of calls) {
        const found = each.key === id ? each : within(each.work);
        if (found) return found;
      }
    }
    return undefined;
  };
  for (const row of rows) {
    if (row.kind !== "agent") continue;
    const found = within(row.parts) ?? within(row.fold?.steps ?? []);
    if (found) return found;
  }
  return undefined;
}
