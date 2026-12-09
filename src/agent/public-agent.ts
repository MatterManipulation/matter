import type { Entry, TurnEntry } from "../home/transcript.ts";
import type { ConversationAsks } from "../sdk/agent-controls.ts";
import type { AgentChange, AgentEntry, AgentSnapshot } from "../sdk/agent-entries.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import type { AgentChoice, AgentState } from "../sdk/agent-state.ts";
import { publicAttachment } from "../sdk/attachments.ts";
import { continuedTurn } from "../sdk/cut-off.ts";
import type { Problem } from "../sdk/errors.ts";
import { problemLine } from "../sdk/problems.ts";
import { silentTurns } from "../sdk/turn-answer.ts";
import {
  ACCESS_WORDS,
  AGENT_ACCESS,
  answererWords,
  type EngineId,
  engineSpec,
  PLAN_DESCRIPTION,
  writerWords,
} from "./engines.ts";
import type { MatterChange, MatterSnapshot, QuarkAgentChange } from "./quark-sessions.ts";
import type { TurnCheckpoint } from "./turns.ts";
import type { SessionView } from "./view.ts";

/**
 * Whether an agent has settled: it has answered, and neither its engine nor
 * Matter's tasks runs background work that it may answer once that ends. A
 * quark handing work on waits for this; a test run or a quark task sent off
 * in the background is still work.
 */
export function settledOf(view: SessionView, entries: readonly Entry[]): boolean {
  return !view.background && !view.helpersWorking && !view.compacting && endedOf(view, entries);
}

/**
 * Whether an agent has answered: it has ended (`endedOf`), and its last turn,
 * if it completed, said something to the person's message that started it
 * (`silentTurns`).
 */
export function answeredOf(view: SessionView, entries: readonly Entry[]): boolean {
  if (!endedOf(view, entries)) return false;
  const last = entries.findLast((entry) => entry.kind === "start");
  if (!last) return true;
  // A turn that failed says why, and has its answer in that.
  const ended = entries.find((entry) => entry.kind === "turn" && entry.id === last.turn);
  if (ended?.kind !== "turn" || ended.outcome !== "completed") return true;
  // Its own records, read as a window reads them (`silentTurns`).
  const its = entries.filter((entry) =>
    entry.kind === "user" || entry.kind === "matter"
      ? "turn" in entry.delivery && entry.delivery.turn === last.turn
      : "turn" in entry && entry.turn === last.turn,
  );
  return !silentTurns(its.map(publicEntry)).has(last.turn);
}

/**
 * Whether an agent's work has ended: the last turn that started has ended and
 * its end is written (its `turn` record, not `running: false`, which clears
 * first), whoever started it, nothing waits in its queue or for the person,
 * and its journal writes. Work left running in the background doesn't hold
 * it, so the person hears the answer even while a server it started runs on.
 */
function endedOf(view: SessionView, entries: readonly Entry[]): boolean {
  if (
    view.running ||
    view.queued.length > 0 ||
    view.approvals.length > 0 ||
    view.questions.length > 0 ||
    (view.helpers?.length ?? 0) > 0 ||
    view.transcriptProblem ||
    view.connection.state === "connecting"
  )
    return false;
  const last = entries.findLast((entry) => entry.kind === "start");
  return !last || entries.some((entry) => entry.kind === "turn" && entry.id === last.turn);
}

/** An agent's state as its quark reads it. Approvals' tools and inputs stay
 * Matter's: the person decides on them in Matter's card. */
export function publicState(
  view: SessionView,
  settled: boolean,
  engineChoice?: AgentChoice,
): AgentState {
  const { connection } = view;
  return {
    engine: view.engine,
    ...(view.folder ? { folder: view.folder } : {}),
    ...(view.engines ? { engines: view.engines } : {}),
    ...(engineChoice ? { engineChoice } : {}),
    connection: connection.state,
    ...(connection.state === "failed" ? { problem: said(connection.problem) } : {}),
    ...(connection.state === "needsChoice"
      ? { needed: connection.option, saved: connection.saved }
      : {}),
    ...(view.transcriptProblem ? { journalProblem: said(view.transcriptProblem) } : {}),
    ...(view.toolsLost ? { toolsProblem: TOOLS_LOST } : {}),
    ...(view.toolsReconnecting ? { toolsReconnecting: true as const } : {}),
    running: view.running,
    ...(view.stopping ? { stopping: true as const } : {}),
    ...(view.retrying ? { retrying: view.retrying } : {}),
    settled,
    ...(view.background ? { background: true as const } : {}),
    ...(view.backgroundCommands ? { backgroundCommands: view.backgroundCommands } : {}),
    ...(view.helpersWorking ? { helpersWorking: true as const } : {}),
    ...(view.blocked ? { blocked: true as const } : {}),
    ...(view.cutOffHeld ? { cutOffHeld: view.cutOffHeld } : {}),
    ...(view.planReady ? { planReady: true as const } : {}),
    ...(view.readOnly ? { readOnly: true as const } : {}),
    ...publicOptions(view, view.engine),
    ...(view.optionsProblem ? { optionsProblem: said(view.optionsProblem) } : {}),
    ...(view.usage ? { usage: view.usage } : {}),
    ...(view.compacting ? { compacting: true as const } : {}),
    ...(view.cacheExpiresAt !== undefined ? { cacheExpiresAt: view.cacheExpiresAt } : {}),
    ...(view.quota ? { quota: view.quota } : {}),
    ...(view.commands.length ? { commands: view.commands } : {}),
    ...(view.sendNow?.length ? { sendNow: view.sendNow } : {}),
    ...(view.forkCachedUntil ? { forkCachedUntil: view.forkCachedUntil } : {}),
    // What its helpers ask waits for the person here too.
    waiting: [view, ...(view.helpers ?? [])].flatMap(({ approvals, questions }) => [
      ...approvals.map((approval) => ({
        id: approval.id,
        kind: "approval" as const,
        title: approval.title,
      })),
      ...questions.map((question) => ({
        id: question.id,
        kind: "question" as const,
        title: questionTitle(question),
        ...(question.kind === "agent"
          ? {
              question: {
                fields: question.fields,
                ...(question.message === undefined ? {} : { message: question.message }),
              },
            }
          : {}),
      })),
    ]),
  };
}

/** The line in a conversation whose engine Matter's tools don't reach. */
const TOOLS_LOST = "Matter's tools aren't reaching this conversation.";

/** A failure as the person reads it: why, and what to do. */
/** A problem as the person reads it, joined the one way (`problemLine`). */
const said = (problem: Problem) => problemLine(problem);

type AgentStateOptions = Pick<AgentState, "options" | "mode">;

/** Session and catalogue advertisements use the same public representation:
 * the mode names `engine`'s plan mode where its list holds it. */
export function publicOptions(
  view: Pick<SessionView, "options" | "mode">,
  engine: EngineId,
): AgentStateOptions {
  const plan = engineSpec(engine).readOnlyMode;
  // The welcome's three ways of asking, then Plan where the engine has it;
  // another mode (Claude's Accept edits) only while it is the one in use.
  const { modes } = engineSpec(engine);
  const ways = new Map(
    AGENT_ACCESS.map((access) => [modes[access], ACCESS_WORDS[access]] as const),
  );
  return {
    options: view.options.map((option) => ({
      id: option.id,
      name: option.name,
      value: option.current,
      values: option.values,
      ...(option.default !== undefined ? { default: option.default } : {}),
      ...(option.choice ? { choice: option.choice } : {}),
    })),
    ...(view.mode
      ? {
          mode: {
            id: view.mode.current,
            values: [
              ...view.mode.values.flatMap((value) => {
                if (value.value === plan) return [];
                const said = ways.get(value.value);
                if (said === undefined) return value.value === view.mode?.current ? [value] : [];
                // The welcome's words, where its engine says nothing truer of its own.
                return [{ ...value, description: value.description ?? said }];
              }),
              ...(view.mode.values.some((value) => value.value === plan)
                ? [
                    {
                      value: plan,
                      name: "Plan",
                      // An engine's own words where its Plan holds less (Antigravity's).
                      description:
                        view.mode.values.find((value) => value.value === plan)?.description ??
                        PLAN_DESCRIPTION,
                    },
                  ]
                : []),
            ],
            ...(view.mode.values.some((value) => value.value === plan) ? { plan } : {}),
            ...(view.mode.choice ? { choice: view.mode.choice } : {}),
            name:
              view.mode.values.find((value) => value.value === view.mode?.current)?.name ??
              view.mode.current,
          },
        }
      : {}),
  };
}

/** Each record's mapping, kept while the record is: a window maps its whole
 * journal on every change, and unchanged records keep their identity, so
 * their rows don't redraw. */
const displayed = new WeakMap<Entry, AgentEntry>();

/** A journal record as its quark reads it. */
export function publicEntry(entry: Entry): AgentEntry {
  const previous = displayed.get(entry);
  if (previous) return previous;
  const value = mapEntry(entry);
  displayed.set(entry, value);
  return value;
}

/** A journal as its quark reads it. */
/** The entries a conversation's reader sees: all but a message a wait's
 * answer carried instead, which is Matter's receipt alone, unless it says how
 * a subagent's work ended (`ended`), whose row the person reads where it came,
 * and one carrying an answer to the agent, which its question's `asked`
 * entry says. An answer's message that never reached the agent (refused,
 * dropped by Stop, lost with the engine) stays, read as not delivered: the
 * `asked` row alone would say the agent has an answer it never got. */
export const publicEntries = (entries: readonly Entry[]): AgentEntry[] =>
  entries.flatMap((entry) =>
    ((entry.kind === "matter" || entry.kind === "user") &&
      entry.delivery.state === "carried" &&
      !(entry.kind === "matter" && (entry.ended || continuedTurn(entry.id) !== undefined))) ||
    (entry.kind === "matter" && entry.answering !== undefined && reached(entry.delivery))
      ? []
      : [publicEntry(entry)],
  );

/** Whether a message went to the agent, or is still on its way to it. */
const reached = ({ state }: Extract<Entry, { kind: "matter" }>["delivery"]) =>
  state !== "rejected" && state !== "dropped" && state !== "unknown";

function mapEntry(entry: Entry): AgentEntry {
  switch (entry.kind) {
    case "user":
      return message(entry, { kind: "person" });
    case "matter":
      return message(
        entry,
        entry.quark
          ? { kind: "quark" }
          : // Who gave a helper its work: "Lead" when the root conversation's
            // own agent sent it, or the starting subagent's name when a subagent did.
            entry.writer
            ? {
                kind: "agent",
                name: entry.writer.kind === "helper" ? entry.writer.description : "Lead",
              }
            : { kind: "matter" },
      );
    case "agent":
      return {
        kind: "reply",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        text: entry.text,
        agent: author(entry.engine),
        ...(entry.parent ? { parent: entry.parent } : {}),
        ...(entry.final ? { final: true as const } : {}),
      };
    case "thought":
      return {
        kind: "thought",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        text: entry.text,
        agent: author(entry.engine),
        ...(entry.parent ? { parent: entry.parent } : {}),
      };
    case "tool":
      return {
        kind: "tool",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        title: entry.title,
        status: entry.status,
        agent: author(entry.engine),
        ...(entry.toolKind !== undefined ? { toolKind: entry.toolKind } : {}),
        // Its quark's line, which only a call that ran carries (`goneAhead`).
        ...(entry.described ? { described: entry.described } : {}),
        ...(entry.input !== undefined ? { input: entry.input } : {}),
        ...(entry.output !== undefined ? { output: entry.output } : {}),
        ...(entry.locations ? { locations: entry.locations } : {}),
        ...(entry.diffs ? { diffs: entry.diffs } : {}),
        ...(entry.inputChars !== undefined ? { inputChars: entry.inputChars } : {}),
        ...(entry.outputChars !== undefined ? { outputChars: entry.outputChars } : {}),
        ...(entry.parent ? { parent: entry.parent } : {}),
        ...(entry.subagent ? { subagent: publicSubagent(entry.subagent) } : {}),
        ...(entry.card ? { card: entry.card } : {}),
        ...(entry.ended !== undefined ? { ended: entry.ended } : {}),
        ...(entry.gluons ? { gluons: entry.gluons } : {}),
        ...(entry.opened ? { opened: entry.opened } : {}),
        ...(entry.app ? { app: entry.app } : {}),
        ...(entry.mcp ? { mcp: entry.mcp } : {}),
        ...(entry.images ? { images: entry.images } : {}),
      };
    case "plan":
      return {
        kind: "plan",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        steps: entry.steps,
        agent: author(entry.engine),
      };
    case "proposal":
      return {
        kind: "proposal",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        text: entry.text,
        state: entry.state,
        agent: author(entry.engine),
      };
    case "compaction":
      return {
        kind: "compaction",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        state: entry.state,
        agent: author(entry.engine),
        ...(entry.trigger ? { trigger: entry.trigger } : {}),
        ...(entry.before !== undefined ? { before: entry.before } : {}),
        ...(entry.after !== undefined ? { after: entry.after } : {}),
      };
    case "switch":
      return {
        kind: "switch",
        id: entry.id,
        at: entry.at,
        from: author(entry.from),
        to: author(entry.to),
      };
    case "page":
      return {
        kind: "page",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        html: entry.html,
        height: entry.height,
        agent: author(entry.engine),
        ...(entry.title ? { title: entry.title } : {}),
      };
    case "card":
      return {
        kind: "card",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        owner: entry.owner,
        tool: entry.tool,
        ...(entry.card ? { card: entry.card } : {}),
        ...(entry.ended !== undefined ? { ended: entry.ended } : {}),
        ...(entry.gluons ? { gluons: entry.gluons } : {}),
        ...(entry.opened ? { opened: entry.opened } : {}),
        agent: author(entry.engine),
      };
    case "note":
      return { kind: "note", id: entry.id, at: entry.at, text: entry.text, tone: entry.tone };
    case "answer":
      return {
        kind: "answer",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        decision: entry.decision,
        ...(entry.note ? { note: entry.note } : {}),
        agent: author(entry.engine),
        ...(entry.parent ? { parent: entry.parent } : {}),
        ...(entry.call ? { call: entry.call } : {}),
        ...(entry.app ? { app: true as const } : {}),
        askedAt: entry.askedAt,
      };
    case "asked":
      return {
        kind: "asked",
        id: entry.id,
        at: entry.at,
        turn: entry.turn,
        reply: entry.reply,
        ...(entry.answeredBy ? { answeredBy: answererWords(entry.answeredBy) } : {}),
        ...(entry.message ? { message: entry.message } : {}),
        askedAt: entry.askedAt,
        agent: author(entry.engine),
        ...(entry.parent ? { parent: entry.parent } : {}),
        ...(entry.call ? { call: entry.call } : {}),
      };
    case "start":
      return { kind: "start", id: entry.id, at: entry.at, turn: entry.turn };
    case "fork":
      return {
        kind: "fork",
        id: entry.id,
        at: entry.at,
        from: entry.from,
        ...(entry.summary ? { summary: true as const } : {}),
      };
    case "turn":
      return publicTurn(entry);
    default:
      return entry satisfies never;
  }
}

/** A subagent as its quark reads it. */
function publicSubagent({
  helper,
  description,
  runs,
  summary,
  state,
  asks,
  unheard,
  startedAt,
  endedAt,
}: NonNullable<Extract<Entry, { kind: "tool" }>["subagent"]>) {
  return {
    ...(helper ? { helper } : {}),
    ...(description ? { description } : {}),
    ...(runs ? { runs } : {}),
    ...(summary ? { summary } : {}),
    state,
    // On another computer: what it waits on the person for there.
    ...(asks && state === "running" ? { asks } : {}),
    ...(unheard && state === "running" ? { unheard } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
  };
}

function message(
  entry: Extract<Entry, { kind: "user" | "matter" }>,
  from: Extract<AgentEntry, { kind: "message" }>["from"],
): AgentEntry {
  return {
    kind: "message",
    id: entry.id,
    at: entry.at,
    from,
    text: entry.text,
    // A carried message is read only as a subagent's end (`publicEntries`),
    // which reached its agent in the answer of the wait that took it.
    delivery:
      entry.delivery.state === "carried"
        ? { state: entry.kind === "matter" && entry.ended ? "accepted" : "dropped" }
        : entry.delivery,
    // What it carries, whoever sent it, drawn as a person's message draws it.
    ...(entry.context ? { context: entry.context } : {}),
    ...(entry.gluons ? { gluons: entry.gluons } : {}),
    ...(entry.kind === "user"
      ? {
          ...(entry.remote ? { remote: true as const } : {}),
          ...(entry.schedule ? { schedule: entry.schedule } : {}),
          ...(entry.attachments
            ? { attachments: entry.attachments.map((attachment) => publicAttachment(attachment)) }
            : {}),
        }
      : {
          ...(entry.engine ? { to: author(entry.engine) } : {}),
          ...(entry.quark ? { quark: entry.quark } : {}),
          ...(entry.writer ? { writer: writerWords(entry.writer) } : {}),
          ...(entry.data !== undefined ? { data: entry.data } : {}),
          ...(entry.task ? { task: entry.task } : {}),
          ...(entry.report ? { report: entry.report } : {}),
          ...(entry.ended ? { ended: entry.ended } : {}),
        }),
  };
}

/** A snapshot as its quark, or its window, reads it. */
export function publicSnapshot(snapshot: MatterSnapshot): AgentSnapshot {
  // What waits for Try again to write it isn't in the journal yet: it shows
  // too, so nothing the person sent looks gone.
  const written = new Set(snapshot.entries.map((entry) => entry.id));
  return {
    seq: snapshot.seq,
    state: publicState(snapshot.view, snapshot.settled, snapshot.engineChoice),
    entries: publicEntries([
      ...snapshot.entries,
      ...snapshot.view.queued.filter((entry) => !written.has(entry.id)),
    ]),
  };
}

/** A change as its quark reads it. */
export function publicChange(change: QuarkAgentChange): AgentChange {
  return { key: change.owner.key, ...publicNews(change) };
}

/** A change as its window reads it. */
export function publicNews(change: MatterChange): Omit<AgentChange, "key"> {
  return {
    seq: change.seq,
    ...(change.view
      ? { state: publicState(change.view, change.settled ?? false, change.engineChoice) }
      : {}),
    ...(change.entries ? { entries: publicEntries(change.entries) } : {}),
  };
}

/** What its agent asks the person, for its window to draw: never its quark's to read. */
export const asksOf = ({ approvals, questions, helpers }: SessionView): ConversationAsks => ({
  approvals,
  questions,
  ...(helpers?.length
    ? {
        helpers: helpers.map(({ address, call, name, approvals, questions }) => ({
          owner: address,
          call,
          name,
          approvals,
          questions,
        })),
      }
    : {}),
});

function author(engine: EngineId) {
  return { id: engine, name: engineSpec(engine).title };
}

/** A turn's end as its quark reads it, with what its outcome brings. */
function publicTurn(entry: TurnEntry): Extract<AgentEntry, { kind: "turn" }> {
  const base = {
    kind: "turn" as const,
    id: entry.id,
    at: entry.at,
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.usage ? { usage: entry.usage } : {}),
    ...(entry.fast ? { fast: true as const } : {}),
  };
  switch (entry.outcome) {
    case "completed":
      return {
        ...base,
        outcome: entry.outcome,
        ...(entry.checkpoint ? { fork: forkOffer(entry, entry.checkpoint) } : {}),
      };
    case "cancelled":
      return { ...base, outcome: entry.outcome };
    case "failed":
      return { ...base, outcome: entry.outcome, ...(entry.cause ? { cause: entry.cause } : {}) };
    case "interrupted":
      return {
        ...base,
        outcome: entry.outcome,
        ...(entry.cutOff ? { cutOff: true as const } : {}),
        ...(entry.cutOffKind ? { cutOffKind: entry.cutOffKind } : {}),
      };
  }
}

/** What New chat from here offers at a turn: about how many tokens the
 * conversation held then, which a fork reads again once the engine's cache
 * has gone (`AgentState.forkCachedUntil`). */
function forkOffer(turn: TurnEntry, { context }: TurnCheckpoint): { rereads?: number } {
  const tokens = context ?? turn.usage?.inputTokens;
  return tokens === undefined ? {} : { rereads: tokens };
}
