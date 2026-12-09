// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentAuthor, AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import { continueId, cutOffTurn } from "../../sdk/cut-off.ts";
import { FIRST_OPEN_GREETING_ID } from "../../sdk/first-open-greeting.ts";
import type { ResumeMode } from "../../sdk/preferences.ts";
import { answersByTurn, silentTurns } from "../../sdk/turn-answer.ts";
import { delivered, entryFacts, givenBack, went } from "./entry-facts.ts";
import type { Part, Row, TurnEnd } from "./flow-types.ts";
import {
  foldParts,
  foldTurn,
  keptAnswers,
  lastSaid,
  lastWords,
  openedFold,
  startsSubagent,
  stepsSummary,
  summaryOf,
} from "./folding.ts";
import { heldOnce } from "./held-once.ts";
import { stepIds } from "./requests.ts";
import { quietLine, subagentPreview } from "./subagent-reading.ts";
import { outcomeOf, type QuarkTools } from "./tool-steps.ts";
import { answerer, turnLine, waitsByTurn, workedTime } from "./turn-lines.ts";

type AgentRow = Extract<Row, { kind: "agent" }>;

/** Carry-on prompts are the agent's words to read, in any delivery state.
 * Both the timeline and its waiting-message list use the cut-off turn's line. */
function carryOnIds(entries: readonly Entry[]): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      entry.kind === "turn" && entry.outcome === "interrupted" && entry.cutOff
        ? [continueId(entry.id)]
        : [],
    ),
  );
}

/** Waiting messages that have a row for the person. */
export function queuedMessages(entries: readonly Entry[]) {
  const carryOns = carryOnIds(entries);
  const drawn = drawnCards(entries);
  return entryFacts(entries)
    .messages.filter(
      (entry) =>
        entry.delivery.state === "queued" && entry.report === undefined && !carryOns.has(entry.id),
    )
    .map((entry) => withoutDrawn(entry, drawn));
}

type MessageEntry = Extract<Entry, { kind: "message" }>;

/** Matter's calls whose card the conversation drew, by `ToolCard.call`:
 * under an engine's call, or in a row of its own. */
function drawnCards(entries: readonly Entry[]): ReadonlySet<string> {
  return new Set(
    entries.flatMap((entry) =>
      (entry.kind === "tool" || entry.kind === "card") && entry.card ? [entry.card.call] : [],
    ),
  );
}

/** A message as it reads: the report of a task that finished draws its
 * card under its line only where the conversation drew none of that call. */
function withoutDrawn(entry: MessageEntry, drawn: ReadonlySet<string>): MessageEntry {
  const { task } = entry;
  if (task?.status !== "done" || !task.card || !drawn.has(task.card.call)) return entry;
  const { card: _, ...told } = task;
  return { ...entry, task: told };
}

/** When each turn started, from its `start` record. */
function turnStarts(entries: readonly Entry[]): Map<string, number> {
  return new Map(
    entries.flatMap((entry) => (entry.kind === "start" ? [[entry.turn, entry.at] as const] : [])),
  );
}

/** The entries in the order they read: a message that started a turn of its
 * own reads at that turn's start, after the turn before it ends, wherever its
 * record first came, as one steered into a turn that ended before reading it
 * came during that turn. One steered in reads where it went in. */
function inTurnOrder(entries: readonly Entry[]): readonly Entry[] {
  const starts = new Set(entries.flatMap((entry) => (entry.kind === "start" ? [entry.turn] : [])));
  const opening = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.kind !== "message" || !went(entry.delivery) || entry.delivery.steered) continue;
    const { turn } = entry.delivery;
    if (turn !== undefined && starts.has(turn))
      opening.set(turn, [...(opening.get(turn) ?? []), entry]);
  }
  if (opening.size === 0) return entries;
  const moved = new Set([...opening.values()].flat());
  return entries.flatMap((entry) =>
    moved.has(entry)
      ? []
      : entry.kind === "start"
        ? [...(opening.get(entry.turn) ?? []), entry]
        : [entry],
  );
}

/** The last reading of each journal: the transcript and what's beside it read
 * the same one for each word that comes. */
const read = new WeakMap<
  readonly Entry[],
  {
    quarkTools: QuarkTools | undefined;
    resumeMode: ResumeMode;
    cutOffHeld: string | undefined;
    rows: Row[];
  }
>();

const lastRead = new WeakMap<
  Entry,
  {
    entries: readonly Entry[];
    quarkTools: QuarkTools | undefined;
    resumeMode: ResumeMode;
    cutOffHeld: string | undefined;
    rows: Row[];
  }
>();

/** A streamed replacement of the last text block changes only its live row.
 * Any other journal edit takes the full reader, including turn endings. */
function streamedRows(
  before: { entries: readonly Entry[]; rows: Row[] },
  entries: readonly Entry[],
): Row[] | undefined {
  const old = before.entries.at(-1);
  const next = entries.at(-1);
  if (
    !old ||
    !next ||
    old.kind !== "reply" ||
    next.kind !== "reply" ||
    before.entries.length !== entries.length ||
    Object.keys(old).length !== Object.keys(next).length ||
    Object.keys(old).some(
      (key) => key !== "text" && Reflect.get(old, key) !== Reflect.get(next, key),
    ) ||
    entries.slice(0, -1).some((entry, index) => entry !== before.entries[index])
  )
    return undefined;
  const at = before.rows.findLastIndex(
    (row) =>
      row.kind === "agent" &&
      !row.end &&
      row.parts.some((part) => part.kind === "text" && part.key === next.id),
  );
  const row = before.rows[at];
  if (row?.kind !== "agent") return undefined;
  const rows = [...before.rows];
  rows[at] = {
    ...row,
    parts: row.parts.map((part) =>
      part.kind === "text" && part.key === next.id ? { ...part, text: next.text } : part,
    ),
  };
  return rows;
}

/** The rows the transcript's entries read as. A message waiting for a turn
 * of its own isn't one yet: it shows below them, where the person waits;
 * one Stop gave back to the person's box is none (`givenBack`); one that
 * started a turn reads at its start (`inTurnOrder`). A subagent's work goes
 * under the call that started it, wherever it comes. A fold names a quark's
 * calls by `quarkTools`. */
export function rowsOf(
  entries: readonly Entry[],
  quarkTools?: QuarkTools,
  resumeMode: ResumeMode = "always",
  cutOffHeld?: string,
): Row[] {
  const known = read.get(entries);
  if (
    known &&
    known.quarkTools === quarkTools &&
    known.resumeMode === resumeMode &&
    known.cutOffHeld === cutOffHeld
  )
    return known.rows;
  const first = entries[0];
  const before = first && lastRead.get(first);
  const rows =
    (before &&
    before.quarkTools === quarkTools &&
    before.resumeMode === resumeMode &&
    before.cutOffHeld === cutOffHeld
      ? streamedRows(before, entries)
      : undefined) ?? readRows(entries, quarkTools, resumeMode, cutOffHeld);
  if (first) lastRead.set(first, { entries, quarkTools, resumeMode, cutOffHeld, rows });
  read.set(entries, { quarkTools, resumeMode, cutOffHeld, rows });
  return rows;
}

function readRows(
  entries: readonly Entry[],
  quarkTools?: QuarkTools,
  resumeMode: ResumeMode = "always",
  cutOffHeld?: string,
): Row[] {
  const rows: Row[] = [];
  let agent: AgentRow | undefined;
  /** Every call so far by its record's ID, where a subagent's work joins it. */
  const calls = new Map<string, Extract<Part, { kind: "tool" }>>();
  /** The calls with a step of their own, under which their answers draw. */
  const steps = stepIds(entries);
  /** How the person replied to each call that asked them, by the call's
   * record: what was asked and answered reads in the call's place (`asked`). */
  const replies = new Map(
    entries.flatMap((entry) =>
      entry.kind === "asked" && entry.call !== undefined
        ? [[entry.call, entry.reply] as const]
        : [],
    ),
  );
  const started = turnStarts(entries);
  const drawn = drawnCards(entries);
  /** What Matter told an agent to carry on a turn its end cut off, by that
   * turn's message (`continueId`): the agent's to read, not the person's. */
  const carryOns = carryOnIds(entries);
  const carriedOn = new Set(
    entries.flatMap((entry) =>
      entry.kind === "message" && carryOns.has(entry.id) ? [entry.id] : [],
    ),
  );
  /** Those whose turn hasn't ended yet: Stop can still end it. */
  const endedTurns = new Set(entries.flatMap((entry) => (entry.kind === "turn" ? [entry.id] : [])));
  const carrying = new Set(
    entries.flatMap((entry) => {
      if (entry.kind !== "message" || !carriedOn.has(entry.id) || !delivered(entry.delivery))
        return [];
      const turn = "turn" in entry.delivery ? entry.delivery.turn : undefined;
      return turn !== undefined && endedTurns.has(turn) ? [] : [entry.id];
    }),
  );
  const ends = new Map<string, TurnEnd>();
  // The person's turns that gave them nothing, each ending on a line that says so.
  const silent = silentTurns(entries);
  /** Notes that came while the current answer's turn ran: they read after it,
   * so the turn stays one row and folds as one. */
  let held: Row[] = [];
  const flush = () => {
    rows.push(...held);
    held = [];
  };
  const line = (
    key: string,
    tone: "info" | "problem" | "divider",
    text: string,
    author: AgentAuthor | undefined,
    turn: string | null,
    cutOff?: true,
  ) => {
    flush();
    agent = undefined;
    rows.push({ kind: "line", key, tone, text, author, turn, ...(cutOff ? { cutOff } : {}) });
  };
  const rowFor = (entry: { id: string; at: number; agent?: AgentAuthor; turn: string | null }) => {
    if (!agent || agent.author?.id !== entry.agent?.id || agent.turn !== entry.turn) {
      flush();
      agent = {
        kind: "agent",
        key: entry.id,
        at: entry.at,
        parts: [],
        author: entry.agent,
        turn: entry.turn,
        ordinal: 0,
      };
      rows.push(agent);
    }
    return agent;
  };
  /** The turn the current answer's row is of, while it runs. */
  const running = () => (agent && agent.turn !== null && !ends.has(agent.turn) ? agent.turn : null);
  /** Where a part goes: under its subagent's call, or in its row. */
  const place = (entry: { parent?: string } & Parameters<typeof rowFor>[0], part: Part) => {
    const parent = entry.parent === undefined ? undefined : calls.get(entry.parent);
    if (parent) parent.work.push(part);
    else rowFor(entry).parts.push(part);
  };
  for (const entry of inTurnOrder(entries)) {
    // A subagent's report that arrived reads only as how its work ended: its
    // call's row where it arrived, before the turn it started, as a message
    // reads. One that didn't arrive reads as any message that didn't.
    if (entry.kind === "message" && entry.report !== undefined && delivered(entry.delivery)) {
      const part = calls.get(entry.report);
      if (!entry.ended || !part) continue;
      flush();
      agent = undefined;
      rows.push({
        kind: "subagent-ended",
        key: entry.id,
        part,
        end: {
          key: entry.id,
          at: entry.at,
          state: entry.ended.waits ? "waiting" : entry.ended.state,
          line: quietLine(entry.ended.line ?? ""),
        },
        to: entry.to,
      });
      continue;
    }
    if (entry.kind === "message" && (entry.delivery.state === "queued" || givenBack(entry)))
      continue;
    // Matter's prompt for the first greeting is for the agent: the person sees only the answer.
    if (entry.kind === "message" && entry.id === FIRST_OPEN_GREETING_ID) continue;
    if (entry.kind === "message" && carriedOn.has(entry.id)) continue;
    switch (entry.kind) {
      // Each message reads where it went: one that went into a running turn,
      // the person's or one that came for them, splits that turn's row there.
      case "message":
        flush();
        agent = undefined;
        rows.push({
          kind: entry.from.kind === "person" ? "user" : "matter",
          key: entry.id,
          entry: withoutDrawn(entry, drawn),
        });
        break;
      case "reply":
        place(entry, { kind: "text", key: entry.id, text: entry.text, turn: entry.turn });
        break;
      case "thought":
        place(entry, { kind: "thought", key: entry.id, text: entry.text });
        break;
      case "tool": {
        // A call that failed although the person answered keeps its failure
        // in view; one they declined ends as their decline, which its row says.
        const reply = replies.get(entry.id);
        if (reply && (reply.kind === "declined" || outcomeOf(entry) !== "failed")) break;
        const known = calls.get(entry.id);
        if (known) {
          known.call = entry;
          break;
        }
        const part: Extract<Part, { kind: "tool" }> = {
          kind: "tool",
          key: entry.id,
          call: entry,
          work: [],
        };
        calls.set(entry.id, part);
        place(entry, part);
        break;
      }
      case "plan":
        rowFor(entry).plan = entry;
        break;
      case "proposal":
        place(entry, { kind: "proposal", key: entry.id, proposal: entry });
        break;
      case "page":
        place(entry, { kind: "page", key: entry.id, page: entry });
        break;
      case "card":
        place(entry, { kind: "card", key: entry.id, row: entry });
        break;
      // One for a step draws under it (`answersByCall`); one for none, here.
      case "answer":
        if (entry.call === undefined || !steps.has(entry.call))
          place(entry, { kind: "answer", key: entry.id, answer: entry });
        break;
      case "asked":
        place(entry, { kind: "asked", key: entry.id, asked: entry });
        break;
      case "compaction":
        flush();
        agent = undefined;
        rows.push({ kind: "compaction", key: entry.id, entry });
        break;
      case "fork":
        flush();
        agent = undefined;
        rows.push({ kind: "fork", key: entry.id, entry });
        break;
      case "switch":
        line(entry.id, "divider", `Continued with ${entry.to.name}`, entry.to, null);
        break;
      case "note": {
        const turn = entry.turn ?? null;
        const now = running();
        if (now !== null && (turn === null || turn === now))
          held.push({
            kind: "line",
            key: entry.id,
            tone: entry.tone,
            text: entry.text,
            author: entry.agent,
            turn,
            held: true,
          });
        else line(entry.id, entry.tone, entry.text, entry.agent, turn);
        break;
      }
      case "turn": {
        ends.set(entry.id, entry);
        // Carried on by itself, and still at it: the person reads how to end it.
        const said =
          turnLine(entry) ??
          (entry.outcome === "completed" && silent.has(entry.id)
            ? `${answerer(entry.agent, "The agent")} ended its turn without a reply`
            : undefined);
        const text = carrying.has(continueId(entry.id))
          ? `${said}. Carrying on; press Stop to end it.`
          : said;
        const isCutOff = entry.outcome === "interrupted" && entry.cutOff === true;
        if (!text) flush();
        else
          line(
            entry.id,
            // A stop the person chose is no problem.
            entry.outcome === "completed" || entry.outcome === "cancelled" ? "info" : "problem",
            text,
            entry.agent,
            entry.id,
            isCutOff ? true : undefined,
          );
        break;
      }
    }
  }
  // A turn still running keeps its notes under it.
  flush();
  // Each subagent's line, read here with the rest of the journal, so its row
  // draws only what it is given and a word streamed elsewhere draws it no more.
  for (const part of calls.values())
    if (startsSubagent(part)) part.preview = subagentPreview(entries, part, quarkTools);
  const answers = answersByTurn(entries);
  const waits = waitsByTurn(entries);
  /** The last row each turn reads on, which says how long it worked. */
  const lastRowOf = new Map<string, AgentRow>();
  for (const row of rows)
    if (row.kind === "agent" && row.turn !== null) lastRowOf.set(row.turn, row);
  for (const row of rows) {
    if (row.kind !== "agent") continue;
    row.parts = heldOnce(row.parts);
    // Each turn is a row of its own, and folds under its own line once it
    // ended: two turns never read as one answer.
    const start = row.turn === null ? undefined : started.get(row.turn);
    const end = row.turn === null ? undefined : ends.get(row.turn);
    if (end?.fast) row.fast = true;
    const answer = keptAnswers(row.turn, answers, row.parts);
    // A row a steered message split off before the answer keeps in view what
    // it said after its last step, as the answer's row keeps the answer. A plan
    // it proposed, or a page it showed, answers as words do.
    const before =
      answer.size === 0 &&
      !row.parts.some((part) => part.kind === "proposal" || part.kind === "page");
    const kept = before ? lastWords(row.parts) : answer;
    // A turn stopped, or cut off as Matter quit, has no answer: its steps
    // fold all the same, and what it last said stays in view.
    const stopped = end?.outcome === "cancelled" || end?.outcome === "interrupted";
    // While a subagent runs its row stays open: its return wakes the agent.
    const running = row.parts.some(
      (part) => part.kind === "tool" && part.call.subagent?.state === "running",
    );
    const fold = running
      ? undefined
      : end?.outcome === "completed"
        ? foldTurn(row.parts, kept)
        : stopped
          ? foldTurn(row.parts, new Set([...answer, ...lastSaid(row.parts)]), { bare: true })
          : undefined;
    if (fold && end) {
      row.parts = fold.answer;
      row.fold = {
        steps: openedFold(fold.steps),
        summary: before
          ? stepsSummary(fold.steps, quarkTools)
          : summaryOf(end, fold.steps, quarkTools),
      };
    }
    // The turn's time is its last row's to say, once it has ended: one the
    // person stopped too, which has no answer. A cut-off turn's end is
    // written as Matter starts again, so how long it worked isn't known.
    const settles = end?.outcome === "completed" || stopped;
    const says =
      !before ||
      (end?.outcome === "cancelled" && row.turn !== null && lastRowOf.get(row.turn) === row);
    if (end && row.turn !== null && settles && !running && start !== undefined && says)
      row.took = workedTime(start, end.at, waits.get(row.turn) ?? []);
    row.parts = foldParts(row.parts, true);
  }
  const cutOff = cutOffTurn(
    entries,
    entries.filter((entry) => entry.kind === "message" && entry.delivery.state === "queued").length,
    Date.now(),
    resumeMode,
  );
  if (cutOff?.kind === "held") {
    const end = ends.get(cutOff.turn);
    if (end) ends.set(cutOff.turn, { ...end, heldCutOff: cutOff.reason });
  } else if (cutOffHeld) {
    // Keep Continue visible whenever the session is still holding a cut-off turn
    // (e.g. if the preference changed from Ask to Always after the turn was held).
    const end = ends.get(cutOffHeld);
    if (end) ends.set(cutOffHeld, { ...end, heldCutOff: "ask" });
  }
  return marked(rows, ends);
}

/**
 * What the rows carry beyond what they say: each answer its number, the
 * last answer of an ended turn that end, and a fork's carried answers (up to
 * the turn its first line names) as carried; each failed turn's line its end,
 * and the latest end marked so. A usage limit's line goes once a turn after
 * it finished, on whichever engine or model: what it said to do is done, and
 * a model chosen alone proves nothing until a turn on it goes through.
 */
function marked(rows: Row[], ends: ReadonlyMap<string, TurnEnd>): Row[] {
  const cut = rows.find((row) => row.kind === "fork")?.entry.from.turn;
  const carried =
    cut === undefined
      ? -1
      : rows.findLastIndex(
          (row) =>
            (row.kind === "agent" && row.turn === cut) || (row.kind === "line" && row.turn === cut),
        );
  const lastOfTurn = new Map<string, AgentRow>();
  const order = [...ends.values()];
  const latest = order.at(-1);
  /** The ends some finished turn came after. */
  const passed = new Set(
    order.slice(
      0,
      Math.max(
        order.findLastIndex((end) => end.outcome === "completed"),
        0,
      ),
    ),
  );
  const latestCutOff = rows.findLast((row) => row.kind === "line" && row.cutOff);
  let ordinal = 0;
  for (const [index, row] of rows.entries()) {
    if (row.kind === "agent") {
      row.ordinal = ++ordinal;
      if (index <= carried) row.inherited = true;
      if (row.turn !== null) lastOfTurn.set(row.turn, row);
    } else if (row.kind === "line" && row.tone === "problem") {
      if (row.cutOff && row !== latestCutOff) row.cutOff = undefined;
      const end = ends.get(row.key);
      if (end) {
        row.end = end;
        if (end === latest) row.latest = true;
      }
    }
  }
  for (const [turn, row] of lastOfTurn) {
    const end = ends.get(turn);
    if (end) row.end = end;
  }
  return rows.filter(
    (row) =>
      !(
        row.kind === "line" &&
        row.end?.outcome === "failed" &&
        row.end.cause?.kind === "usageLimit" &&
        passed.has(row.end)
      ),
  );
}

/** The row a running turn's live output belongs to: the last of its agent's
 * rows of that turn, or a message to it that came since, which the output
 * follows. A note held after the turn never is: the turn's own row stays live. */
export function liveRowOf(
  rows: readonly Row[],
  activity: { agent: { id: string }; turn: string | null },
): Row | undefined {
  return rows.findLast((row) =>
    row.kind === "compaction" || row.kind === "fork"
      ? false
      : row.kind === "agent"
        ? row.author?.id === activity.agent.id && row.turn === activity.turn
        : row.kind === "user" || row.kind === "matter"
          ? !row.entry.to || row.entry.to.id === activity.agent.id
          : row.kind === "subagent-ended"
            ? !row.to || row.to.id === activity.agent.id
            : // A line that names no agent is the one agent's of a view that has one.
              !row.held &&
              (!row.author || row.author.id === activity.agent.id) &&
              row.turn === activity.turn,
  );
}
