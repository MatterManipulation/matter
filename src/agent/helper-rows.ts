import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Entry, MatterReport } from "../home/transcript.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import { AGENT_STANDING_WORDS, agentStandingOf } from "../sdk/agent-state.ts";
import { continuedTurn, continueId } from "../sdk/cut-off.ts";
import { failureAccount } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { tookTime } from "../sdk/took-time.ts";
import { firstLine } from "../sdk/turn-answer.ts";
import { stepName, workingLine } from "../sdk/working-line.ts";
import { accessWords, engineSpec } from "./engines.ts";
import type { Told } from "./helpers.ts";
import { publicState } from "./public-agent.ts";
import { nextTools, runsOn } from "./subagents.ts";
import { subagentLine } from "./tool-calls.ts";
import type { HelperRow } from "./turns.ts";
import type { SessionView } from "./view.ts";

// What a helper's own conversation reads as, for its row and its parent's
// agent: pure readings `Helpers` writes from.

/** What a turn of a helper's was for: `asked`, work its starter asked of
 * it (its message, an answer to its own question, Matter telling it how one
 * of its own helpers or tasks ended, or what carries one of those on); `person`,
 * work the person asked of it; neither, a wake (a schedule its agent set,
 * or a turn its engine began itself); `theirs`, its starter's work, whose
 * end its starter hears. */
export interface TurnFor {
  readonly asked: boolean;
  readonly person: boolean;
  readonly theirs: boolean;
}

const WAKE: TurnFor = { asked: false, person: false, theirs: true };

/** What `message` makes of the turn it begins or goes into. */
function forOf(
  message: Extract<Entry, { kind: "user" | "matter" }>,
  known: ReadonlyMap<string, TurnFor>,
): TurnFor {
  if (message.kind === "user")
    return message.schedule ? WAKE : { asked: false, person: true, theirs: false };
  // Matter telling it how one of its own helpers or tasks ended asks it to go on with that.
  if (message.writer || message.answering || message.report || message.task)
    return { asked: true, person: false, theirs: true };
  const carries = continuedTurn(message.id);
  return (
    (carries === undefined ? undefined : known.get(carries)) ?? {
      asked: false,
      person: true,
      theirs: false,
    }
  );
}

/** A turn its engine began itself carries on the turn before it: its
 * starter's work after its starter's, and the asking too where that turn
 * ended saying nothing, as when work it started went on. */
const engineOwn = (before: TurnFor | undefined, silent: boolean): TurnFor => ({
  ...WAKE,
  theirs: before?.theirs ?? false,
  asked: silent && (before?.asked ?? false),
});

/** `turn` completed with no reply and no reason of its engine's. */
function saidNothing(entries: readonly Entry[], turn: string): boolean {
  const end = entries.find((entry) => entry.kind === "turn" && entry.id === turn);
  return (
    end?.kind === "turn" && end.outcome === "completed" && !end.reason && !replyOf(entries, turn)
  );
}

/** Each turn of a helper's, by what it was for (`TurnFor`): each a message
 * began is that message's; one its engine began itself (no message did)
 * carries on the turn before it; one Send now started carries on the turn
 * it cut; one a message went into is its starter's too where that message is. */
export function turnsFor(entries: readonly Entry[]): Map<string, TurnFor> {
  const began = new Map<string, Extract<Entry, { kind: "user" | "matter" }>>();
  const into = new Map<string, Extract<Entry, { kind: "user" | "matter" }>[]>();
  for (const entry of entries) {
    if ((entry.kind !== "user" && entry.kind !== "matter") || !("turn" in entry.delivery)) continue;
    const { turn, steered } = entry.delivery;
    if (steered) into.set(turn, [...(into.get(turn) ?? []), entry]);
    else began.set(turn, entry);
  }
  const turns = new Map<string, TurnFor>();
  let before: string | undefined;
  // Send now cut one of them: the turn its messages start carries its work on.
  let carried: TurnFor | undefined;
  for (const entry of entries) {
    if (entry.kind === "turn" && entry.outcome === "cancelled" && entry.sentNow)
      carried = turns.get(entry.id);
    if (entry.kind !== "start") continue;
    const message = began.get(entry.turn);
    const base =
      carried ??
      (message
        ? forOf(message, turns)
        : engineOwn(turns.get(before ?? ""), before !== undefined && saidNothing(entries, before)));
    turns.set(
      entry.turn,
      (into.get(entry.turn) ?? []).reduce((now, steered) => {
        const of = forOf(steered, turns);
        return {
          asked: now.asked || of.asked,
          person: now.person || of.person,
          theirs: now.theirs || of.theirs,
        };
      }, base),
    );
    carried = undefined;
    before = entry.turn;
  }
  return turns;
}

/** The turns its starter's work ran in (`TurnFor.theirs`), but a wake that
 * ended saying nothing, which tells nothing: the turn after it carries the
 * work on all the same. */
export function parentTurns(entries: readonly Entry[]): Set<string> {
  return new Set(
    [...turnsFor(entries)].flatMap(([id, of]) =>
      of.theirs && !quietWake(entries, id, of) ? [id] : [],
    ),
  );
}

/** A wake whose turn completed with nothing said: none of its starter's
 * asking, and no news to its starter or a new line on its row. */
function quietWake(entries: readonly Entry[], id: string, of: TurnFor): boolean {
  return !of.asked && saidNothing(entries, id);
}

export const carriedOn = (entries: readonly Entry[], turn: string) =>
  entries.some((entry) => entry.id === continueId(turn));

/** Why a helper's waiting work can't go, while it can't: its engine's state. */
export function stuck(view: SessionView): string | undefined {
  const { connection } = view;
  switch (connection.state) {
    case "failed":
      return connection.problem.message;
    case "needsSignIn":
      return `Nobody is signed in to ${engineSpec(view.engine).title}`;
    case "needsSetup":
      return `${engineSpec(view.engine).title} isn't set up in Matter`;
    case "needsChoice":
      return `${engineSpec(view.engine).title} doesn't offer ${connection.option} ${connection.saved}`;
    default:
      return undefined;
  }
}

/** What a helper's row says while its message waits for its worktree. */
const MAKING_WORKTREE = "Making its worktree";

/** A helper as its row is read: its ID, its row's words, the access its row
 * said last, and whether it was opened again after Matter's end. */
export interface RowOf {
  helper: string;
  description: string;
  access?: string | undefined;
  /** What the copy it works in reads as, where it works in one. */
  copy?: string | undefined;
  resumed: boolean;
}

/** The mode a helper's next turn runs in: one chosen and not yet applied
 * (its tree's mode moved, or the person picked it), else the one it is in. */
export function modeNext(view: SessionView): string | undefined {
  const choice = view.mode?.choice;
  return choice && choice.state !== "failed" ? choice.value : view.mode?.current;
}

/** The mode its row says, as its box says it: the one its next turn runs
 * in, but while a turn runs on an engine that takes a mode only between
 * turns, the one that turn has, and the one waiting for its end as `next`. */
function modeShown(view: SessionView): { mode: string | undefined; next?: string } {
  const choice = view.mode?.choice;
  return choice?.state === "pending" && choice.when === "turn"
    ? { mode: view.mode?.current, next: choice.value }
    : { mode: modeNext(view) };
}

/** What it started and waits on goes on, which keeps it at work, as it does
 * its starter. */
export const startedWorks = (view: SessionView): boolean =>
  Boolean(view.helpersWorking || view.background || view.blocked);

/** How one ended piece of a helper's work reads, to its starter and on
 * its row: the one outcome both are written from (`endingOf`, `unstartedOf`). */
export type Ending =
  /** Its turn ended with a final reply, or a plan. */
  | { readonly kind: "answered"; readonly reply: string }
  /** Work asked of it ended with no final reply; `said`, what it said along the way. */
  | { readonly kind: "noReply"; readonly said: string }
  /** It ended with words while work it started goes on: not finished. */
  | { readonly kind: "update"; readonly reply: string }
  /** Its own mode refused a step, after which its engine said nothing. */
  | { readonly kind: "blocked"; readonly reason: string }
  /** A wake, or a turn while what it started goes on, that said nothing. */
  | { readonly kind: "quiet" }
  /** A question it asked without waiting is open: its notice alone tells it. */
  | { readonly kind: "asks" }
  /** That question's answer began the turn after it, whose end tells. */
  | { readonly kind: "carried" }
  /** Its engine or Matter refused the message before a turn began. */
  | { readonly kind: "notTaken"; readonly line: string }
  /** Its engine ended before saying whether it took the message. */
  | { readonly kind: "unconfirmed"; readonly line: string };

/** How a turn that completed reads (`endingOf`). */
export type TurnEnding = Exclude<Ending, { kind: "notTaken" | "unconfirmed" }>;

/** What a row says of work that ended with no final reply. */
export const NO_REPLY_LINE = "No final reply";
/** What a row says of a message its engine ended under before saying it had it. */
const UNCONFIRMED_LINE = "Couldn't confirm it took the work";

/** Its row, from its own conversation now. */
export function rowOf(one: RowOf, view: SessionView, entries: readonly Entry[]): HelperRow {
  const engine = view.engine;
  const { mode, next } = modeShown(view);
  const on = runsOn(engine, view.options);
  const runs = {
    engine,
    ...(on.model ? { model: on.model } : {}),
    ...(on.effort ? { effort: on.effort } : {}),
    ...(mode ? { access: accessWords(engine, mode) } : one.access ? { access: one.access } : {}),
    ...(next ? { next: accessWords(engine, next) } : {}),
    ...(one.copy ? { copy: one.copy } : {}),
  };
  const began = entries.findLast((entry) => entry.kind === "start")?.at;
  const base = {
    helper: one.helper,
    description: one.description,
    runs,
    ...(began === undefined ? {} : { startedAt: began }),
  };
  const blocked = stuck(view);
  if (view.running || startedWorks(view) || (view.queued.length > 0 && !blocked)) {
    const waits = agentStandingOf(publicState(view, false)) === "waiting";
    // What waits to begin its next turn is its current work already.
    const [next] = view.running || startedWorks(view) ? [] : view.queued;
    return {
      ...base,
      ...(next ? { startedAt: next.at } : {}),
      state: "running",
      // Waiting, it shows the words its last turn ended with: its update.
      ...(waits
        ? { waits: true as const, summary: updateLine(entries) ?? AGENT_STANDING_WORDS.waiting }
        : {}),
      ...(view.preparing ? { summary: MAKING_WORKTREE } : doing(entries, view)),
    };
  }
  const last = lastEnded(entries);
  if (blocked && (view.queued.length > 0 || !last))
    return { ...base, state: "failed", summary: blocked };
  if (!last) return { ...base, state: "stopped" };
  if (last.kind === "message")
    return { ...base, state: "failed", endedAt: last.at, summary: last.ending.line };
  const { turn } = last;
  // Work Matter's end cut off is still its parent's: it carries on once its
  // parent opens again, and reads as stopped only if it doesn't.
  if (turn.outcome === "interrupted" && turn.cutOff && !one.resumed)
    return { ...base, state: "running" };
  const endedAt = turn.at;
  const said = last.ending;
  switch (turn.outcome) {
    case "completed":
      if (turn.limit === "refusal")
        return {
          ...base,
          state: "failed",
          endedAt,
          ...(turn.reason ? { summary: turn.reason } : {}),
        };
      if (said?.kind === "blocked")
        return { ...base, state: "failed", endedAt, summary: said.reason };
      if (said?.kind === "noReply")
        return { ...base, state: "done", endedAt, summary: NO_REPLY_LINE, report: "" };
      return { ...base, state: "done", endedAt, report: replyOf(entries, turn.id) };
    case "failed":
      return {
        ...base,
        state: "failed",
        endedAt,
        ...(turn.reason ? { summary: turn.reason } : {}),
      };
    default:
      return { ...base, state: "stopped", endedAt };
  }
}

/** What ended last of a helper's work, its row's to say, in its journal's
 * order: a turn (with how it reads, where it completed), or a message of its
 * starter's that began none. */
function lastEnded(
  entries: readonly Entry[],
):
  | { kind: "turn"; turn: Extract<Entry, { kind: "turn" }>; ending?: Ending }
  | { kind: "message"; at: number; ending: Extract<Ending, { kind: "notTaken" | "unconfirmed" }> }
  | undefined {
  const turns = turnsFor(entries);
  const begun = new Set(entries.flatMap((entry) => (entry.kind === "start" ? [entry.turn] : [])));
  for (let at = entries.length - 1; at >= 0; at--) {
    const entry = entries[at];
    if (entry?.kind === "matter") {
      const ending = unstartedOf(entry, begun);
      if (ending) return { kind: "message", at: entry.at, ending };
    }
    if (entry?.kind !== "turn") continue;
    if (entry.outcome !== "completed" || entry.limit === "refusal")
      return { kind: "turn", turn: entry };
    const ending = endingOf(entries, entry, turns.get(entry.id), {
      waits: false,
      asking: false,
      person: true,
    });
    return { kind: "turn", turn: entry, ending };
  }
  return undefined;
}

/** The first line of what its last turn that told something ended with,
 * where it ended with words. */
function updateLine(entries: readonly Entry[]): string | undefined {
  const last = lastEnded(entries);
  const reply =
    last?.kind === "turn" && last.ending?.kind === "answered" ? last.ending.reply : undefined;
  return reply ? firstLine(reply) || undefined : undefined;
}

/** How a helper's turn that completed reads, to its starter and on its row
 * alike: one reading both are written from, so they never disagree. `of`,
 * what the turn was for (`turnsFor`); `now`, whether what it started goes
 * on (`startedWorks`), whether a question of its own, asked without
 * waiting, is open still, and whether the person's asking counts (its row's
 * reading; its starter hears of its own work alone). A declined turn (`limit: "refusal"`) is read where
 * it is told. */
export function endingOf(
  entries: readonly Entry[],
  turn: Extract<Entry, { kind: "turn"; outcome: "completed" }>,
  of: TurnFor | undefined,
  now: { readonly waits: boolean; readonly asking: boolean; readonly person: boolean },
): TurnEnding {
  // Turns writes a completed turn's reason with its limit, or else for the
  // step its mode declined after which its engine said nothing (`TurnEnd.declined`).
  if (turn.reason !== undefined && turn.limit === undefined)
    return { kind: "blocked", reason: turn.reason };
  if (answeredLater(entries, turn.id)) return { kind: "carried" };
  if (now.asking) return { kind: "asks" };
  const reply = replyOf(entries, turn.id);
  if (reply) return now.waits ? { kind: "update", reply } : { kind: "answered", reply };
  if (now.waits || (of !== undefined && !of.asked && !(now.person && of.person)))
    return { kind: "quiet" };
  return { kind: "noReply", said: saidIn(entries, turn.id) };
}

/** A message of its starter's that began no turn, as it ends: refused, or
 * cut off by its engine's end before the engine said whether it took it. */
export function unstartedOf(
  entry: Extract<Entry, { kind: "matter" }>,
  begun: ReadonlySet<string>,
): Extract<Ending, { kind: "notTaken" | "unconfirmed" }> | undefined {
  if (!entry.writer) return undefined;
  if (entry.delivery.state === "rejected") return { kind: "notTaken", line: entry.delivery.reason };
  if (
    entry.delivery.state === "unknown" &&
    !entry.delivery.steered &&
    !begun.has(entry.delivery.turn)
  )
    return { kind: "unconfirmed", line: UNCONFIRMED_LINE };
  return undefined;
}

/** A question it asked in `turn` without waiting was answered, and the
 * answer began the turn after it, which carries that work on. */
function answeredLater(entries: readonly Entry[], turn: string): boolean {
  const asked = new Set(
    entries.flatMap((entry) => (entry.kind === "asked" && entry.turn === turn ? [entry.id] : [])),
  );
  return entries.some(
    (entry) =>
      entry.kind === "matter" && entry.answering !== undefined && asked.has(entry.answering),
  );
}

/** Every word a helper said in `turn`, along the way and at its end. */
export function saidIn(entries: readonly Entry[], turn: string): string {
  return entries
    .flatMap((entry) =>
      entry.kind === "agent" && entry.turn === turn && !entry.parent ? [entry.text] : [],
    )
    .join("\n\n");
}

/** A row as its parent's journal kept it, before its helper is read again. */
export function rowFromRecord(entry: Extract<Entry, { kind: "tool" }>): HelperRow | undefined {
  const { subagent } = entry;
  if (!subagent?.helper) return undefined;
  return {
    helper: subagent.helper,
    description: subagent.description ?? entry.title,
    ...(subagent.runs ? { runs: subagent.runs } : {}),
    ...(subagent.summary ? { summary: subagent.summary } : {}),
    state: subagent.state,
    ...(subagent.waits ? { waits: true as const } : {}),
    ...(subagent.asks ? { asks: subagent.asks } : {}),
    ...(subagent.unheard ? { unheard: subagent.unheard } : {}),
    ...(subagent.startedAt === undefined ? {} : { startedAt: subagent.startedAt }),
  };
}

/** What it does now, as its conversation's working line says it
 * (`workingLine`): the step in hand in its running turn, or Thinking between
 * steps; nothing until its engine has taken the message, which its row reads
 * as starting. With no turn of its own at work while its own helpers work, the
 * words its last turn ended with, else that they work. */
function doing(entries: readonly Entry[], view: SessionView): { summary?: string } {
  const start = entries.findLast((entry) => entry.kind === "start");
  const turn = start?.kind === "start" ? start.turn : undefined;
  const open =
    turn !== undefined && !entries.some((entry) => entry.kind === "turn" && entry.id === turn);
  if (!open)
    return view.helpersWorking ? { summary: updateLine(entries) ?? "Subagents working" } : {};
  // The newest step still in hand: one that ended beside it doesn't hide it.
  const inHand = entries.findLast(
    (entry): entry is Extract<Entry, { kind: "tool" }> =>
      entry.kind === "tool" &&
      entry.turn === turn &&
      !entry.parent &&
      (entry.status === "pending" || entry.status === "in_progress"),
  );
  const label = inHand && (inHand.described ?? inHand.subagent?.description ?? stepName(inHand));
  return { summary: workingLine(inHand, label) };
}

/** The report a helper's work still owes its starter, read from the
 * starter's journal alone: where the last report on its row (`call`) was an
 * update (`ended.waits`) and nothing closed it since, the ID of that update,
 * to close as finished once the helper has nothing left. */
export function updateOpen(entries: readonly Entry[], call: string): string | undefined {
  const last = entries.findLast(
    (entry): entry is Extract<Entry, { kind: "matter" }> =>
      entry.kind === "matter" && entry.report === call && entry.ended !== undefined,
  );
  return last?.ended?.state === "done" && last.ended.waits ? last.id : undefined;
}

/** What closes an update once its helper has nothing left: its first line
 * (`<E>`, its engine's title), what follows, and its row's line. */
export const closingOf = (engine: string, name: string) => ({
  text: `${engine} subagent "${name}" has nothing more running and told you nothing more`,
  data: `What it ran after its last update ended, or went with its engine, with no words for you. Read what it did with ${MATTER_TOOLS.subagentRead}.`,
  line: CLOSING_LINE,
});
const CLOSING_LINE = "Nothing more running";

/** How a message to a helper's starter tells the person what it tells
 * (`ended`): the state, and its row's quiet line, the first line of `answer`
 * (the answer, or the line another computer's row read) or of a failure's
 * reason, within what a row's line keeps. */
export function endedOf(what: Told, answer?: string): NonNullable<MatterReport["ended"]> {
  const why = what.kind === "ended" && what.state === "failed" ? what.reason : undefined;
  const line = firstLine(answer ?? why ?? "");
  return {
    state: what.kind === "question" ? "asks" : what.state,
    ...(what.kind === "ended" && what.waits ? { waits: what.waits } : {}),
    ...(line ? { line: subagentLine(line) } : {}),
  };
}

/** A turn's answer, from its replies: those its engine marked final, else
 * every reply after its last call. */
function replyOf(entries: readonly Entry[], turn: string): string {
  const own = entries.filter(
    (entry): entry is Extract<Entry, { kind: "agent" | "tool" }> =>
      (entry.kind === "agent" || entry.kind === "tool") && entry.turn === turn && !entry.parent,
  );
  const replies = own.filter((entry) => entry.kind === "agent");
  const marked = replies.filter((entry) => entry.kind === "agent" && entry.final);
  const lastCall = own.findLastIndex((entry) => entry.kind === "tool");
  const answer = marked.length ? marked : own.slice(lastCall + 1);
  const words = answer.flatMap((entry) => (entry.kind === "agent" ? [entry.text] : []));
  // In plan mode, its plan is its answer.
  const plan = entries.findLast((entry) => entry.kind === "proposal" && entry.turn === turn);
  return [...words, ...(plan?.kind === "proposal" ? [plan.text] : [])].join("\n\n");
}

/** The longest answer told whole, and the most a read answers at a time:
 * under the 10,000 tokens (some 40,000 bytes) Codex cuts a call's answer
 * to, the least any engine does, with room for what JSON escapes. */
const ANSWER_WHOLE_BYTES = 32_000;

/** What its parent's agent reads under the line naming how its work ended
 * (`ending`): the mode and options it ran with (so the agent learns the
 * options' IDs, and a plan reads as one), its words, labelled where they
 * are no final reply, and the tools that act on it. Words too long to be
 * told whole read as its row does, and where they read whole. */
export function answerText(
  row: HelperRow,
  view: SessionView,
  turn: Extract<Entry, { kind: "turn" }>,
  ending: Extract<Ending, { kind: "answered" | "update" | "noReply" }>,
): string {
  const why = turn.reason ? [`(${turn.reason}.)`] : [];
  const words = ending.kind === "noReply" ? ending.said : ending.reply;
  const label = ending.kind === "noReply" ? [words ? SAID_ALONG : SAID_NOTHING] : [];
  if (Buffer.byteLength(words) > ANSWER_WHOLE_BYTES)
    return [
      headOf(`"${row.description}"`, row),
      ...label,
      subagentLine(firstLine(words)),
      ...why,
      `Read it with ${MATTER_TOOLS.subagentRead}.`,
    ].join("\n\n");
  const chosen = view.options.map((option) => `${option.id} ${option.current}`).join(", ");
  const head = `It ran in mode ${view.mode?.current ?? "unknown"}${chosen ? ` (${chosen})` : ""}:`;
  return [
    head,
    ...label,
    ...(words ? [words] : []),
    ...why,
    nextTools(view.engine, row.description),
  ].join("\n\n");
}

/** What labels a helper's words where they are no final reply. */
const SAID_ALONG = "It gave no final reply. What it said along the way, before its last step:";
const SAID_NOTHING = "It gave no final reply, and said nothing along the way.";

/** Words a helper said in a turn that failed, labelled as partial work and
 * passed on with its failure: whole up to `ANSWER_WHOLE_BYTES`, else their
 * first line and where they read whole. */
export function partialWork(said: string): string | undefined {
  if (!said) return undefined;
  const words =
    Buffer.byteLength(said) > ANSWER_WHOLE_BYTES
      ? `${subagentLine(firstLine(said))}\n\nRead the rest with ${MATTER_TOOLS.subagentRead}.`
      : said;
  return `What it said before it failed, partial work:\n\n${words}`;
}

/** How many of its latest lines a read answers, in at most
 * `ANSWER_WHOLE_BYTES`: a task, a dozen steps or so and the replies around
 * them, the usual helper's work, a long report among them read from its
 * start, in one answer an agent can afford. A longer line is read
 * in pieces of at most `READ_LINE_BYTES`, each counted as a line, so any of
 * it reads whole through the pages. */
const READ_PAGE = 30;
const READ_LINE_BYTES = 4_000;

/** A line of entry `id` in its pieces: the first by that ID, each after it
 * `<id>#n`, the same however much the line grows. */
function piecesOf(id: string, line: string): { id: string; text: string; joins: string }[] {
  const bytes = Buffer.from(line);
  const pieces: { id: string; text: string; joins: string }[] = [];
  for (let from = 0; from < bytes.length; ) {
    let to = Math.min(from + READ_LINE_BYTES, bytes.length);
    // Back to the first byte of the character it would cut.
    while (((bytes[to] ?? 0) & 0xc0) === 0x80) to--;
    const text = bytes.toString("utf8", from, to);
    pieces.push(
      from === 0 ? { id, text, joins: "\n\n" } : { id: `${id}#${pieces.length}`, text, joins: "" },
    );
    from = to;
  }
  return pieces;
}

/** One line of a helper's conversation as its reader reads it: a message,
 * a reply, or a call with its title and outcome, never what it output. */
function readLine(entry: Entry): string | undefined {
  switch (entry.kind) {
    case "user":
      return `**Person:** ${entry.text}`;
    case "matter":
      return entry.writer ? `**Your message:** ${entry.text}` : `**Matter:** ${entry.text}`;
    case "agent":
      return entry.parent ? undefined : `**It:** ${entry.text}`;
    case "tool":
      return entry.parent ? undefined : `- ${entry.title} (${entry.status})`;
    // In plan mode, its plan is its answer.
    case "proposal":
      return `**Its plan:**\n${entry.text}`;
    default:
      return undefined;
  }
}

/** What a helper's cards ask the person now, by their titles. */
export const waitsOf = (view: SessionView): string[] => [
  ...view.approvals.map((each) => each.title),
  ...view.questions.map(questionTitle),
];

/** When the helper's current run began as confirmed by its engine: the latest
 * `start` entry that has no matching `turn` end yet, while a turn is running.
 * None while queued or sending before the engine confirms start, or once the
 * turn has ended (including while waiting on its own subagents). */
export function activeTurnStartedAt(
  view: Pick<SessionView, "running">,
  entries: readonly Entry[],
): number | undefined {
  if (!view.running) return undefined;
  const start = entries.findLast(
    (entry): entry is Extract<Entry, { kind: "start" }> => entry.kind === "start",
  );
  if (!start) return undefined;
  const ended = entries.some((entry) => entry.kind === "turn" && entry.id === start.turn);
  return ended ? undefined : start.at;
}

/** A helper in one line, as a read starts, a list names each and a wait
 * names one still at work, from its row: its `name` as the reader names it,
 * engine, what it runs on, and its state — with how long its current
 * engine-confirmed turn has worked (`workingSince`) while working and not
 * waiting on the person or on its own work. One whose card waits for the
 * person (`waits` here, or `row.asks` on another computer) says so with no
 * timer, whether or not its turn ended (a question that outlives its turn). */
export function headOf(
  name: string,
  row: HelperRow,
  waits: readonly string[] = [],
  workingSince?: number,
  now = Date.now(),
): string {
  const asked =
    waits.length > 0
      ? waits.join("; ")
      : row.asks
        ? AGENT_STANDING_WORDS[row.asks].toLowerCase()
        : undefined;
  const worked =
    asked === undefined &&
    row.state === "running" &&
    !row.waits &&
    !row.unheard &&
    workingSince !== undefined
      ? ` for ${tookTime(Math.max(0, now - workingSince))}`
      : "";
  const state =
    asked !== undefined
      ? `waiting for the person: ${asked}`
      : row.state === "running"
        ? `working${worked}${row.summary ? `: ${row.summary}` : ""}`
        : row.state === "failed"
          ? `failed: ${row.summary ?? "its engine failed"}`
          : row.state;
  const { runs } = row;
  const on = [
    runs?.model,
    runs?.effort,
    runs?.access,
    runs?.next && `${runs.next} from its next turn`,
    runs?.copy,
  ].filter(Boolean);
  const where = runs ? ` on ${engineSpec(runs.engine).title}` : "";
  return `${name}${where}${on.length ? ` (${on.join(", ")})` : ""}: ${state}.`;
}

/** What reading a helper answers: its state as its row says it, what it
 * runs on, and its latest lines, newest last, `READ_PAGE` or `ANSWER_WHOLE_BYTES`
 * at a time before `before`, with the cursor for those earlier. */
export function readingOf(
  one: RowOf,
  view: SessionView,
  entries: readonly Entry[],
  before?: string,
  now = Date.now(),
): { text: string } | undefined {
  const row = rowOf(one, view, entries);
  const lines = entries.flatMap((entry) => {
    const text = readLine(entry);
    return text === undefined ? [] : piecesOf(entry.id, text);
  });
  const end = before === undefined ? lines.length : lines.findIndex((line) => line.id === before);
  if (end < 0) return undefined;
  // Newest first, until the page or the bytes are spent; one line at least.
  let from = end;
  let size = 0;
  while (from > 0 && end - from < READ_PAGE) {
    const next = Buffer.byteLength(lines[from - 1]?.text ?? "");
    if (from < end && size + next > ANSWER_WHOLE_BYTES) break;
    size += next;
    from -= 1;
  }
  const head = headOf(
    `"${one.description}"`,
    row,
    waitsOf(view),
    activeTurnStartedAt(view, entries),
    now,
  );
  const earlier = from > 0 ? [`Earlier lines: read again with before "${lines[from]?.id}".`] : [];
  const page = lines.slice(from, end).map(({ joins, text }, at) => (at ? joins + text : text));
  return { text: [head, ...earlier, page.join("")].join("\n\n") };
}

export const sameRow = (a: HelperRow | undefined, b: HelperRow) =>
  a !== undefined && JSON.stringify(a) === JSON.stringify(b);

export const logged = (what: string, error: unknown) =>
  Effect.logWarning(`${what}: ${failureAccount(error)}`);

export const json = (value: unknown) =>
  Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(value);
