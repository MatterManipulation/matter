import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  type Bound,
  type ComputerHelpersAnswer,
  type ComputerToolAnswer,
  FOLLOW_WAIT_MAX_MS,
  FOLLOWED_MAX,
  HELPER_GONE,
  type HelperStanding,
  type HelperTold,
  TOLD_MAX,
  type TREE_TOOLS,
} from "../contract/computer-agents.ts";
import type { HomeFileUnreadable, Unsaved } from "../home/file.ts";
import { HELPER_ACCESS, type HelperAccess } from "../home/helpers.ts";
import type { FollowedRecord } from "../home/helpers-elsewhere.ts";
import type { MessageDraft } from "../home/transcript.ts";
import type { HelperElsewhere, Unheard } from "../sdk/agent-entries.ts";
import { AGENT_STANDING_WORDS } from "../sdk/agent-state.ts";
import { type CodedFailure, matterFailure, matterFailureOf } from "../sdk/coded-error.ts";
import {
  type HelperConversation,
  type HelperTree,
  type ParentConversation,
  sameConversation,
} from "../sdk/conversations.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import { failureAccount } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { codedFailureIn } from "../sdk/mcp-results.ts";
import type { ConversationError } from "./conversation-failures.ts";
import { engineSpec } from "./engines.ts";
import { FOLLOW_BACKOFF, FOLLOW_GAP_MS } from "./follow-pace.ts";
import { closingOf, endedOf, rowFromRecord, updateOpen } from "./helper-rows.ts";
import type { HelperParent, Told } from "./helpers.ts";
import type { ComputerAsk } from "./protocol.ts";
import type { SubagentUnknown } from "./subagent-failures.ts";
import { failedWith, type SubagentResult, type subagentInput } from "./subagents.ts";
import type { HelperRow } from "./turns.ts";

// The helpers this computer's agents start on other computers: X's half of
// agent links (`docs/architecture/agent-subagents.md`, Helpers on another
// computer). Each is a row here, in its starter's journal, and a tree on
// the other computer under this computer's own ID for it. This is the one
// place that moves facts between the two: the start, the follow that brings
// back how each goes, and the tools that reach one by its row's address.

/** Who starts a helper on another computer: a tree's own conversation
 * here, or a helper in it; never a tree another computer started here,
 * whose helpers work on no third computer (one hop). */
export type Starter =
  | ParentConversation
  | (HelperConversation & { readonly parent: ParentConversation });
/** Whether `starter` may start one on another computer: its tree is here. */
export const startsHere = (starter: HelperTree | HelperConversation): starter is Starter =>
  (starter.kind === "helper" ? starter.parent.kind : starter.kind) !== "computer";

/** A failure another computer's ask ended in, in the server's own words. */
type Refused = CodedFailure;

/** How long another computer has to answer a start, a message or a read:
 * twice in a call's time when the first went unanswered. */
const ASK_WITHIN_MS = 12_000;

/** A start or a message for a computer turned off or being removed here. */
class ComputerLeaving extends matterFailure<ComputerLeaving>()("COMPUTER_LEAVING", {
  fields: { computer: Schema.String, why: Schema.Literals(["removed", "off"]) },
  message: ({ computer, why }) =>
    why === "removed"
      ? `${computer} is being removed here, so nothing more goes there.`
      : `${computer} is off here, so nothing goes there.`,
  agentGuidance: `Work on this computer, or on one ${MATTER_TOOLS.computers} lists as answering.`,
}) {}

/** That computer refused a start's folder as none of its own: worded here,
 * where that computer's name is known. */
class FolderMissingThere extends matterFailure<FolderMissingThere>()("SUBAGENT_FOLDER_MISSING", {
  fields: { folder: Schema.String, computer: Schema.String },
  message: ({ folder, computer }) => `${folder} isn't a folder on ${computer}.`,
  agentGuidance: ({ computer }) =>
    `Give folder an absolute path of a folder on ${computer}, or leave it out to work where its Matter conversation works. Nothing started there.`,
}) {}
const folderRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: Schema.Literal("SUBAGENT_FOLDER_MISSING"), folder: Schema.String }),
  ),
);

/** That computer no longer keeps a helper a message was for: worded here. */
class NotKeptThere extends matterFailure<NotKeptThere>()("SUBAGENT_NOT_KEPT", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `It ended and is no longer kept on ${computer}.`,
  agentGuidance: `Start another with ${MATTER_TOOLS.subagentStart}.`,
}) {}
const notKeptRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.Literal("SUBAGENT_NOT_KEPT") })),
);

const firstText = (answer: ComputerToolAnswer | ComputerHelpersAnswer): string | undefined => {
  if (!("content" in answer) || !answer.isError) return undefined;
  const part = answer.content[0];
  return part?.type === "text" ? part.text : undefined;
};

/** A message's answer from `computer`, as this computer's agent reads it:
 * a helper it no longer keeps, in words naming it; any other as it said. */
export const sendAnswerOf = (
  answer: ComputerToolAnswer | ComputerHelpersAnswer,
  computer: string,
): SubagentResult => {
  const first = firstText(answer);
  return first !== undefined && Option.isSome(notKeptRefusal(first))
    ? failedWith(new NotKeptThere({ computer }))
    : resultOf(answer);
};

/** A start's refusal from `computer` of a folder it doesn't have, worded here. */
const folderRefusedThere = (
  answer: ComputerToolAnswer | ComputerHelpersAnswer,
  computer: string,
): FolderMissingThere | undefined => {
  const first = firstText(answer);
  const folder = first === undefined ? Option.none() : folderRefusal(first);
  return Option.isSome(folder)
    ? new FolderMissingThere({ folder: folder.value.folder, computer })
    : undefined;
};

/** A start's answer from `computer`, as this computer's agent reads it: a
 * folder that computer doesn't have, in words naming it; any other as it said. */
export const startAnswerOf = (
  answer: ComputerToolAnswer | ComputerHelpersAnswer,
  computer: string,
): SubagentResult => {
  const folder = folderRefusedThere(answer, computer);
  return folder ? failedWith(folder) : resultOf(answer);
};

/** A start beyond what one follow can name. */
class HelpersElsewhereFull extends matterFailure<HelpersElsewhereFull>()(
  "SUBAGENTS_ELSEWHERE_FULL",
  {
    fields: { computer: Schema.String },
    message: ({ computer }) =>
      `This computer's agents already have ${FOLLOWED_MAX} subagents at work on ${computer}.`,
    agentGuidance: `Wait for some to end with ${MATTER_TOOLS.subagentWait}, or stop some, then start it.`,
  },
) {}

export interface ElsewhereDeps {
  /** One ask of another computer, made by the server as this computer's device. */
  ask(
    computer: string,
    ask: ComputerAsk,
  ): Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, Refused>;
  /** What `<home>/agent/helpers-elsewhere.json` holds; failing while it can't be read. */
  readonly load: Effect.Effect<readonly FollowedRecord[], HomeFileUnreadable>;
  save(records: readonly FollowedRecord[]): Effect.Effect<void, Unsaved>;
  /** A starter's conversation, held now: gone, or its helper that started it gone. */
  reach(starter: Starter): Effect.Effect<HelperParent, ConversationError | SubagentUnknown>;
  /** The most a helper `starter` started may run in now, narrowed to what
   * its start asked for (`asked`), as an access the other computer reads. */
  bound(starter: Starter, asked: HelperAccess | undefined): Effect.Effect<HelperAccess>;
  /** The message, to a wait of `starter`'s for `helper`, if one waits. */
  handOff(
    starter: Starter,
    helper: string,
    message: Extract<MessageDraft, { kind: "matter" }>,
    what: Told,
  ): Effect.Effect<boolean>;
  /** A row ended with nothing more to tell: waits with none left at work are answered. */
  readonly noneLeft: Effect.Effect<void>;
  /** How many helpers are open on each computer, each time it changes. */
  open(counts: ReadonlyMap<string, number>): void;
  log(text: string): void;
}

/** The messages to one helper there: how many are on their way; whether
 * one was taken (or may have been); whether one named it again here, it
 * having rested; and, none on their way, the last follow from before them. */
interface Hold {
  onWay: number;
  taken: boolean;
  named: boolean;
  fence: number;
}

/** One computer, as this one follows the helpers it started there. */
interface Line {
  readonly computer: string;
  /** One follow at a time. */
  readonly wire: Semaphore.Semaphore;
  /** Rung each time what this computer holds there changes. */
  bell: Deferred.Deferred<void>;
  /** Rung when it is turned on here: a wait after a failure there ends, so
   * it is asked at once. */
  woken: Deferred.Deferred<void>;
  /** The helpers whose start is being asked now. */
  readonly asking: Set<string>;
  /** Follows sent, by count. */
  asked: number;
  /** Who rests here is decided in this lane alone: a message admitted, a
   * message answered, a helper let go. */
  readonly rest: Semaphore.Semaphore;
  /** Each helper messages to which are on their way, or were answered
   * after the follows sent up to `fence`: what those follows say of it is
   * from before a message, and lets nothing go (`Hold`). */
  readonly holds: Map<string, Hold>;
  /** Answers in a row of which its starters' journals couldn't keep something. */
  unkept: number;
  /** A follow of it answered since this Matter started, and since the last
   * failed: until then the next asks with no wait, so its answer comes at
   * once and its rows say at once that it is heard again. */
  answered: boolean;
  /** Its follower runs. */
  following: boolean;
  /** Turned off here: nothing is asked of it. */
  off: boolean;
  /** Being removed here: nothing new is admitted for it. */
  removing: boolean;
  /** Starts and messages admitted for it and under way. */
  admitted: number;
  /** Rung each time the last of those ends. */
  drained: Deferred.Deferred<void>;
  /** The last of what each helper's starter was told that this computer
   * delivered, by its ID; and where each stands as last applied (its
   * standing's `id`). Memory alone: after a restart that computer answers
   * where each stands and everything told and not taken again, and
   * applying a standing twice, or telling a told thing twice (by its ID in
   * the starter's journal), changes nothing. */
  readonly taken: Map<string, string>;
  readonly seen: Map<string, string>;
  /** The bound each helper had at the last follow that reached it. */
  readonly sent: Map<string, HelperAccess>;
  /** One read of a bound for it at a time, so a later number is a later
   * read; and the last each helper had, the same while it stands. */
  readonly reads: Semaphore.Semaphore;
  readonly bounds: Map<string, Bound>;
  /** Each question that waits there, by its ID: whose it is, from where each
   * stands as that computer last said it. */
  readonly questions: Map<string, string>;
}

/** A start as that computer takes it: the start tool's own input, without
 * where it goes, or a worktree, which is made here alone; and its folder. */
type StartAsked = Pick<typeof subagentInput.Type, "folder"> & {
  readonly input: Omit<typeof subagentInput.Type, "on" | "folder" | "isolation">;
};

export const makeHelpersElsewhere = Effect.fn("HelpersElsewhere.make")(function* (
  deps: ElsewhereDeps,
) {
  const scope = yield* Effect.scope;
  /** One change of the index at a time. */
  const indexLane = yield* Semaphore.make(1);
  let records: readonly FollowedRecord[] = [];
  let unreadable = false;
  /** The index read as Matter started: nothing is followed or kept before,
   * since a follow naming none closes every tree there. */
  const loaded = yield* Deferred.make<void>();
  const lines = new Map<string, Line>();
  /** The starts of this run not answered yet, by helper: asked again as they
   * were. Memory alone, so one Matter's quit cut short never is. */
  const starts = new Map<string, StartAsked>();
  /** When this run of Matter began, and how many changes of a bound it has read. */
  const run = yield* Clock.currentTimeMillis;
  let reads = 0;

  const lineOf = (computer: string): Line => {
    const known = lines.get(computer);
    if (known) return known;
    const made: Line = {
      computer,
      wire: Semaphore.makeUnsafe(1),
      bell: Deferred.makeUnsafe<void>(),
      woken: Deferred.makeUnsafe<void>(),
      asking: new Set(),
      following: false,
      asked: 0,
      unkept: 0,
      rest: Semaphore.makeUnsafe(1),
      holds: new Map(),
      answered: false,
      off: false,
      removing: false,
      admitted: 0,
      drained: Deferred.makeUnsafe<void>(),
      taken: new Map(),
      seen: new Map(),
      sent: new Map(),
      reads: Semaphore.makeUnsafe(1),
      bounds: new Map(),
      questions: new Map(),
    };
    lines.set(computer, made);
    return made;
  };
  /** What this computer holds there changed: a follow under way is sent again. */
  const ring = (line: Line) =>
    Effect.suspend(() => {
      const rung = line.bell;
      line.bell = Deferred.makeUnsafe<void>();
      return Deferred.succeed(rung, undefined);
    });

  /** Turned on here: its follower, waiting after a failure there, asks now. */
  const wake = (line: Line) =>
    Effect.suspend(() => {
      const rung = line.woken;
      line.woken = Deferred.makeUnsafe<void>();
      return Deferred.succeed(rung, undefined);
    });

  /** How many are followed on each computer: every helper the index names
   * works there, or will be let go at the next answer that says it settled. */
  const counts = () => {
    const all = new Map<string, number>();
    for (const each of records) all.set(each.computer, (all.get(each.computer) ?? 0) + 1);
    return all;
  };
  /** One change of the index, read, changed and kept in one step of its
   * lane, so two made together never save a list without the other's; its
   * counts told after. `change` answers the next list, or refuses. */
  const keep = <E>(
    change: (now: readonly FollowedRecord[]) => Effect.Effect<readonly FollowedRecord[], E>,
  ) =>
    indexLane.withPermit(
      Effect.gen(function* () {
        const next = yield* change(records);
        if (next === records) return;
        yield* deps.save(next);
        records = next;
        deps.open(counts());
      }),
    );
  /** `record` named from now: in place of one of its ID, or added while a
   * follow can still name every one there; refused when it can't. */
  const admit = (record: FollowedRecord) =>
    keep((now) => {
      const others = now.filter((each) => each.helper !== record.helper);
      if (others.length < now.length)
        return Effect.succeed(now.map((each) => (each.helper === record.helper ? record : each)));
      const there = others.filter((each) => each.computer === record.computer);
      if (there.length < FOLLOWED_MAX) return Effect.succeed([...others, record]);
      return Effect.fail(new HelpersElsewhereFull({ computer: record.name }));
    });
  /** The record of `helper`, changed in the lane, if it is still there. */
  const update = (helper: string, change: (record: FollowedRecord) => FollowedRecord) =>
    keep((now) =>
      Effect.succeed(
        now.some((each) => each.helper === helper)
          ? now.map((each) => (each.helper === helper ? change(each) : each))
          : now,
      ),
    );
  /** Followed no more; kept in memory when the index can't be written,
   * and named again after a restart, which the follow reconciles. */
  const drop = (helpers: ReadonlySet<string>) =>
    keep((now) => Effect.succeed(now.filter((each) => !helpers.has(each.helper)))).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          records = records.filter((each) => !helpers.has(each.helper));
          deps.log(`Matter didn't keep which subagents elsewhere ended: ${failureAccount(error)}`);
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          for (const helper of helpers) starts.delete(helper);
        }),
      ),
    );
  const recordOf = (helper: string) => records.find((each) => each.helper === helper);
  const openOn = (computer: string) => records.filter((each) => each.computer === computer);

  /** The start of `helper` is answered: kept so, nothing asks it again. */
  const answered = (helper: string) =>
    Effect.tap(
      update(helper, ({ unanswered: _unanswered, ...record }) => record),
      Effect.sync(() => starts.delete(helper)),
    );
  /** The most `record`'s helper may run in, read from its starter now. */
  const boundOf = (line: Line, record: FollowedRecord) =>
    line.reads.withPermit(
      Effect.map(deps.bound(starterOf(record), record.access), (access) => {
        const last = line.bounds.get(record.helper);
        const bound = last?.access === access ? last : { access, run, at: ++reads };
        line.bounds.set(record.helper, bound);
        return bound;
      }),
    );

  // Rows ---------------------------------------------------------------------

  const starterOf = (record: FollowedRecord): Starter => record.starter;
  const addressOf = (record: FollowedRecord): HelperElsewhere => ({
    helper: record.helper,
    on: {
      id: record.computer,
      name: record.name,
      device: record.device,
    },
  });

  /** Its row as its starter's journal keeps it now. */
  const rowNow = Effect.fn("HelpersElsewhere.rowNow")(function* (record: FollowedRecord) {
    const from = yield* deps.reach(starterOf(record));
    const entry = (yield* from.session.transcript()).find((each) => each.id === record.call);
    const row = entry?.kind === "tool" ? rowFromRecord(entry) : undefined;
    return { from, row };
  });
  /** Its row changed by `change`, written where that changes it. */
  const writeRow = (record: FollowedRecord, change: (row: HelperRow) => HelperRow) =>
    rowNow(record).pipe(
      Effect.flatMap(({ from, row }) => {
        const next = row && change(row);
        return next && next !== row
          ? from.session.helperRow(record.call, next)
          : Effect.succeed(false);
      }),
      Effect.catch((error) =>
        Effect.sync(() =>
          deps.log(`A subagent's row elsewhere wasn't written: ${failureAccount(error)}`),
        ),
      ),
    );

  /** Matter's message to its starter's agent, once by its ID: to a wait of
   * its for it if one waits, else into its conversation. Answers whether it
   * is kept in the starter's journal (its receipt), which no other proof
   * stands for: a journal that couldn't write it keeps nothing. */
  const tell = Effect.fn("HelpersElsewhere.tell")(function* (
    record: FollowedRecord,
    id: string,
    said: { readonly text: string; readonly data?: string },
    what: Told,
    line?: string,
  ) {
    const from = yield* deps.reach(starterOf(record));
    const message = {
      kind: "matter" as const,
      id: `elsewhere:${record.helper}:${id}`,
      text: said.text,
      ...(said.data === undefined ? {} : { data: said.data }),
      report: record.call,
      ended: endedOf(what, line),
    };
    const kept = Effect.map(from.session.transcript(), (entries) =>
      entries.some((entry) => entry.id === message.id),
    );
    if (yield* kept) return true;
    if (yield* deps.handOff(starterOf(record), record.helper, message, what)) return yield* kept;
    yield* from.session.fromMatter(message);
    return yield* kept;
  });
  /** `line`: the line that computer's row read for an end, where it said one. */
  const told = (
    record: FollowedRecord,
    id: string,
    said: { text: string; data?: string },
    what: Told,
    line?: string,
  ) =>
    tell(record, id, said, what, line).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.sync(() =>
            deps.log(`A subagent's news elsewhere wasn't told: ${failureAccount(error)}`),
          ),
          false,
        ),
      ),
    );

  /** Why each running row's computer isn't heard (`unheard`, its row's
   * own field, which the page words), written when it changes: a stop or a
   * narrower access not yet there first; none once it is heard again. */
  const note = Effect.fn("HelpersElsewhere.note")(function* (
    line: Line,
    why: ((record: FollowedRecord) => Unheard | undefined) | undefined,
  ) {
    for (const record of openOn(line.computer)) {
      const bound = yield* deps.bound(starterOf(record), record.access);
      const sent = line.sent.get(record.helper);
      const unheard: Unheard | undefined =
        why === undefined
          ? undefined
          : record.stop
            ? "stop"
            : sent !== undefined && narrower(bound, sent)
              ? "narrower"
              : why(record);
      // Compared with the row itself, never with what this computer last
      // wrote: after a restart its row may still say it.
      yield* writeRow(record, (row) =>
        row.state !== "running"
          ? row
          : unheard === undefined
            ? withoutUnheard(row)
            : { ...row, unheard },
      );
    }
  });

  /** Helpers that can't be followed any more: those that work end with
   * `summary`, their agents hearing it once, and a row that ended stays as
   * it is; nothing names any of them again. */
  const endAll = Effect.fn("HelpersElsewhere.endAll")(function* (
    ending: readonly FollowedRecord[],
    state: "failed" | "stopped",
    summary: (record: FollowedRecord) => string,
    id: string,
    text = (record: FollowedRecord) =>
      `The subagent on ${record.name} ${state === "stopped" ? "stopped" : "failed"}`,
  ) {
    for (const record of ending) {
      const { row } = yield* rowNow(record).pipe(Effect.orElseSucceed(() => ({ row: undefined })));
      if (row?.state !== "running") continue;
      yield* writeRow(record, (now) => ({ ...withoutAsks(now), state, summary: summary(record) }));
      yield* told(
        record,
        id,
        { text: text(record), data: summary(record) },
        { kind: "ended", state },
      );
    }
    yield* drop(new Set(ending.map((each) => each.helper)));
  });

  // The follow -------------------------------------------------------------

  /** Where one helper there stands, into its row, written only where it
   * differs: a row that ended runs again only where that computer says it
   * works again; and what waits there routes its questions' answers. */
  const stands = Effect.fn("HelpersElsewhere.stands")(function* (
    line: Line,
    record: FollowedRecord,
    standing: HelperStanding,
  ) {
    for (const [question, whose] of line.questions)
      if (whose === record.helper) line.questions.delete(question);
    for (const question of standing.asks.questions) line.questions.set(question, record.helper);
    yield* writeRow(record, (row) => rowAt(row, standing));
    // Held as applied only once its row, read back from the journal, says it.
    const now = yield* rowNow(record).pipe(Effect.orElseSucceed(() => ({ row: undefined })));
    const kept = now.row !== undefined && rowHolds(now.row, standing);
    if (kept) line.seen.set(record.helper, standing.id);
    return kept;
  });

  /** What its starter was told there, to its agent once by its ID: a
   * question, or an end of its work. Taken only once its receipt is kept. */
  const delivered = Effect.fn("HelpersElsewhere.delivered")(function* (
    line: Line,
    record: FollowedRecord,
    each: HelperTold,
  ) {
    const kept = yield* told(
      record,
      each.id,
      each.message,
      each.kind === "question"
        ? { kind: "question" }
        : {
            kind: "ended",
            state: each.state,
            ...(each.waits ? { waits: each.waits } : {}),
            ...(each.endedAt === undefined ? {} : { at: each.endedAt }),
          },
      each.kind === "ended" ? each.line : undefined,
    );
    if (kept) line.taken.set(record.helper, each.id);
    return kept;
  });

  /** Its last report here was an update, and it settled done there with
   * nothing more told: it says so, once, as a helper here does. Answers
   * whether its starter's journal keeps that (or there was none to tell). */
  const closes = Effect.fn("HelpersElsewhere.closes")(function* (record: FollowedRecord) {
    const { from, row } = yield* rowNow(record).pipe(
      Effect.orElseSucceed(() => ({ from: undefined, row: undefined })),
    );
    if (!from || !row?.runs) return true;
    const open = updateOpen(yield* from.session.transcript(), record.call);
    const prefix = `elsewhere:${record.helper}:`;
    if (!open?.startsWith(prefix)) return true;
    const closing = closingOf(engineSpec(row.runs.engine).title, row.description);
    return yield* told(
      record,
      `${open.slice(prefix.length)}:closed`,
      { text: closing.text, data: closing.data },
      { kind: "ended", state: "done" },
      closing.line,
    );
  });

  /** A helper that computer no longer keeps, though its start answered, or
   * one whose start Matter's quit cut short: its row fails saying so, and its
   * agent hears it once. Answers whether both are kept in its starter's
   * journal: until they are, it stays followed, as an end does. */
  const goneThere = Effect.fn("HelpersElsewhere.goneThere")(function* (record: FollowedRecord) {
    const why = record.unanswered
      ? `Matter quit before its start on ${record.name} was answered, and it didn't start.`
      : `${record.name} no longer keeps it.`;
    const failed = record.unanswered ? "didn't start" : "failed";
    yield* writeRow(record, (row) => ({ ...withoutAsks(row), state: "failed", summary: why }));
    const heard = yield* told(
      record,
      HELPER_GONE,
      { text: `The subagent on ${record.name} ${failed}`, data: why },
      { kind: "ended", state: "failed", reason: why },
    );
    if (!heard) return false;
    const now = yield* Effect.option(rowNow(record));
    return Option.isSome(now) && now.value.row?.state === "failed";
  });

  /** What this computer holds there now, as one follow says it. */
  const truthOf = Effect.fn("HelpersElsewhere.truthOf")(function* (line: Line) {
    const open = openOn(line.computer);
    const helpers = yield* Effect.forEach(open, (record) =>
      Effect.map(boundOf(line, record), (bound) => {
        const taken = line.taken.get(record.helper);
        const seen = line.seen.get(record.helper);
        return {
          helper: record.helper,
          bound,
          ...(taken === undefined ? {} : { taken }),
          ...(seen === undefined ? {} : { seen }),
          stop: record.stop === true,
        };
      }),
    );
    return {
      helpers,
      waitMs: helpers.length === 0 || !line.answered ? 0 : FOLLOW_WAIT_MAX_MS,
    };
  });

  /** One follow: sent with what this computer holds there, held until that
   * computer answers or what is held here changes, then applied. Answers
   * whether anything is still open there. A helper whose start hasn't
   * answered is named all the same, so no follow closes it there; until it
   * is there, that computer says it is gone, which changes nothing then:
   * its start is asked again where none is under way, unless it is one
   * Matter's quit cut short, which didn't start. */
  const followOnce = Effect.fn("HelpersElsewhere.followOnce")(function* (line: Line) {
    yield* Deferred.await(loaded);
    // Its index unread, what it names may be a part: no follow goes, since
    // one names every helper there and closes the rest.
    if (unreadable) return false;
    const bell = line.bell;
    const sentAt = yield* Clock.currentTimeMillis;
    /** An answer that brought nothing: the next goes no sooner than a
     * second after this one was sent, unless something here changes. */
    const floor = Effect.gen(function* () {
      const left = sentAt + FOLLOW_GAP_MS - (yield* Clock.currentTimeMillis);
      if (left > 0)
        yield* Effect.raceFirst(Effect.sleep(Duration.millis(left)), Deferred.await(bell));
    });
    const { truth, asked, number } = yield* line.wire.withPermit(
      Effect.gen(function* () {
        const truth = yield* truthOf(line);
        const number = ++line.asked;
        const asked = yield* Effect.raceFirst(
          Effect.map(deps.ask(line.computer, { kind: "follow", truth }), Option.some),
          Effect.as(Deferred.await(bell), Option.none()),
        );
        return { truth, asked, number };
      }),
    );
    if (truth.helpers.length === 0) return false;
    // Cancelled, it may not have reached there: what it carried goes again.
    if (Option.isNone(asked)) return true;
    for (const each of truth.helpers) line.sent.set(each.helper, each.bound.access);
    const answer = asked.value;
    // Any answer, a quiet one too: that computer is followed again, and its
    // rows lose what they said while it wasn't.
    line.answered = true;
    yield* note(line, undefined);
    if (!("helpers" in answer) || answer.helpers.length === 0) {
      yield* floor;
      return true;
    }
    const gone = new Set<string>();
    const settled = new Set<string>();
    const retired = new Set<string>();
    /** Something of this answer its starter's journal couldn't keep. */
    let unkept = false;
    /** Only a start's `gone` came, for a start not answered yet. */
    let startsOnly = answer.helpers.length > 0;
    /** Helpers of this answer from before a message to them was answered. */
    let held = 0;
    for (const { helper, standing, told } of answer.helpers) {
      const record = recordOf(helper);
      if (!record || record.computer !== line.computer) continue;
      if (standing === HELPER_GONE) {
        if (record.unanswered) {
          // Stop was asked of it, or Matter quit: not there, it is never started again.
          if (line.asking.has(helper)) continue;
          const start = starts.get(helper);
          if (record.stop) retired.add(helper);
          else if (start) yield* Effect.forkIn(askStart(record, start), scope);
          if (record.stop || start) continue;
        }
        startsOnly = false;
        if (yield* goneThere(record)) gone.add(helper);
        else unkept = true;
        continue;
      }
      startsOnly = false;
      if (record.unanswered)
        yield* answered(helper).pipe(
          Effect.catch((error) => Effect.sync(() => deps.log(failureAccount(error)))),
        );
      // Named again for a message: what a follow sent before that message
      // was answered says of it is from before it, and changes nothing.
      const hold = line.holds.get(helper);
      if (hold) {
        if (hold.onWay > 0 || number <= hold.fence) {
          held++;
          continue;
        }
        line.holds.delete(helper);
      }
      // Its row first, then what was told, in order: one not kept stops the
      // rest, so nothing is taken past it, and it is answered again.
      let kept = yield* stands(line, record, standing);
      for (const each of told) {
        if (!kept) break;
        kept = yield* delivered(line, record, each);
      }
      if (kept && standing.settled?.state === "done" && standing.asks.questions.length === 0)
        kept = yield* closes(record);
      // Settled there, nothing waiting on an answer there and everything told
      // delivered: it rests, and goes from the index, so no follow names it
      // and that computer may close it. One with an approval or a question
      // still open (an engine may end its turn with one) is followed until
      // it is answered or withdrawn there.
      if (kept && standing.settled) yield* deps.noneLeft;
      const asked = standing.asks.approvals > 0 || standing.asks.questions.length > 0;
      if (!kept) unkept = true;
      if (kept && standing.settled && !asked && told.length < TOLD_MAX) settled.add(helper);
    }
    // A start stopped before it was answered, not there: it ends stopped.
    if (retired.size > 0) {
      startsOnly = false;
      yield* endAll(
        openOn(line.computer).filter((each) => retired.has(each.helper)),
        "stopped",
        (record) => `Stopped before it started on ${record.name}.`,
        "retired",
      );
      for (const helper of retired) forget(line, helper);
    }
    // Gone there, or resting: not named again. Decided in the line's lane,
    // where a message admitted meanwhile keeps its helper.
    yield* line.rest.withPermit(
      Effect.gen(function* () {
        const letGo = new Set([
          ...gone,
          ...[...settled].filter((helper) => !line.holds.has(helper)),
        ]);
        if (letGo.size === 0) return;
        yield* drop(letGo);
        for (const helper of letGo) forget(line, helper);
      }),
    );
    // Only starts not yet answered, which that computer answers at once:
    // asked again once they have. Anything else, a quiet answer too, goes
    // on at once: that computer holds the next one until something changes.
    if (startsOnly) yield* Deferred.await(bell);
    // Only what a message on its way makes old: the next follow goes no
    // sooner than a follow's floor, unless the message is answered meanwhile.
    else if (held === answer.helpers.length) yield* floor;
    // What its journal couldn't keep is asked for again, answered at once
    // each time, spaced as after a failure: never held there for a change
    // that the answer it has already brings.
    line.unkept = unkept ? line.unkept + 1 : 0;
    if (unkept) {
      line.answered = false;
      yield* Effect.raceFirst(
        Effect.flatMap(unkeptPause(line.unkept), Effect.sleep),
        Deferred.await(bell),
      );
    }
    return true;
  });

  /**
   * The start of `record` asked there, under this computer's ID for it, held
   * here until it is answered; asked again once when it didn't answer, so a
   * lost answer starts nothing twice. Answered, it is a start like any other;
   * refused, surely nothing started, its row fails and it is followed no
   * more; unanswered twice, its row says so and the follow asks again later.
   * Answers what that computer said, or why not.
   */
  const askStart = Effect.fn("HelpersElsewhere.askStart")(function* (
    record: FollowedRecord,
    start: StartAsked,
  ) {
    const line = lineOf(record.computer);
    starts.set(record.helper, start);
    line.asking.add(record.helper);
    return yield* Effect.gen(function* () {
      const ask = Effect.result(
        Effect.flatMap(boundOf(line, record), (bound) =>
          deps.ask(record.computer, {
            kind: "tool",
            withinMs: ASK_WITHIN_MS,
            call: {
              tool: MATTER_TOOLS.subagentStart,
              input: start.input,
              origin: {
                conversation: record.starter,
                call: record.call,
                helper: record.helper,
                bound,
                ...(start.folder === undefined ? {} : { folder: start.folder }),
              },
            },
          }),
        ),
      );
      const first = yield* ask;
      const asked =
        Result.isFailure(first) && first.failure.code === "COMPUTER_DIDNT_ANSWER"
          ? yield* ask
          : first;
      if (Result.isSuccess(asked)) {
        const answer = asked.success;
        if ("content" in answer && answer.isError !== true) {
          yield* answered(record.helper);
        } else
          yield* notStarted(
            record,
            folderRefusedThere(answer, record.name)?.message ?? refusalWords(answer),
          );
        return Result.succeed(answer);
      }
      const refused = asked.failure;
      // Asked once with no answer, it may have started there, whatever the
      // second ask met: kept and named, its row says so, and the follow
      // says which. Only a first ask that never left surely started nothing.
      const mayHaveStarted = asked !== first || refused.code === "COMPUTER_DIDNT_ANSWER";
      if (mayHaveStarted) {
        yield* writeRow(record, (row) => ({ ...row, unheard: "unanswered" }));
        return Result.fail(
          refused.code === "COMPUTER_DIDNT_ANSWER"
            ? refused
            : matterFailureOf({
                code: "COMPUTER_DIDNT_ANSWER",
                message: `${record.name} didn't answer, so whether it started isn't known.`,
                agentGuidance: `Read it with ${MATTER_TOOLS.subagentRead} before you start another.`,
              }),
        );
      }
      yield* notStarted(record, refused.message);
      return Result.fail(refused);
    }).pipe(
      Effect.ensuring(
        Effect.andThen(
          Effect.sync(() => line.asking.delete(record.helper)),
          ring(line),
        ),
      ),
    );
  });

  /** A start that surely didn't start there: its row fails, and it is followed no more. */
  const notStarted = (record: FollowedRecord, why: string) =>
    Effect.andThen(
      writeRow(record, (row) => ({
        ...row,
        state: "failed",
        summary: why.split("\n")[0]?.trim() || why,
      })),
      drop(new Set([record.helper])),
    );

  const forget = (line: Line, helper: string) => {
    line.holds.delete(helper);
    line.taken.delete(helper);
    line.seen.delete(helper);
    line.sent.delete(helper);
    line.bounds.delete(helper);
    for (const [question, whose] of line.questions)
      if (whose === helper) line.questions.delete(question);
  };

  /** Why a follow failed, as the rows say it and what comes next. */
  const failed = Effect.fn("HelpersElsewhere.failed")(function* (line: Line, refused: Refused) {
    line.answered = false;
    switch (refused.code) {
      case "COMPUTER_UNPAIRED":
        // Ended there, not failed: its row says why.
        yield* endAll(
          openOn(line.computer),
          "stopped",
          (record) => `${record.name} no longer lets this computer in.`,
          "unpaired",
        );
        return "done" as const;
      case "COMPUTER_NOT_ADDED":
        yield* endAll(
          openOn(line.computer),
          "stopped",
          (record) => `${record.name} was removed here.`,
          "removed",
        );
        return "done" as const;
      case "COMPUTER_OFF":
        yield* note(line, () => "off");
        return "done" as const;
      case "COMPUTER_OUTDATED":
        yield* note(line, () => "update");
        return "again" as const;
      default:
        // A row says where that computer stands while it isn't followed.
        yield* note(line, (record) =>
          record.unanswered === undefined ? "unreachable" : "unanswered",
        );
        return "again" as const;
    }
  });

  /** Follows computer `line` while anything is open there, one follow at a
   * time, backing off after a failure; with nothing open, the last follow
   * named none, so every tree there closed, and it ends, unless something
   * opened while that follow was answered. It is decided in one step with
   * `following`, so a helper named again then is never left unfollowed. */
  const follower = (line: Line) =>
    Effect.suspend(() =>
      // Turned on here, its wait after failures ends: asked at once, its
      // backoff from the start.
      Effect.raceFirst(
        followOnce(line).pipe(
          Effect.catch((refused) =>
            Effect.flatMap(failed(line, refused), (next) =>
              next === "done" ? Effect.succeed("done" as const) : Effect.fail(refused),
            ),
          ),
          Effect.retry(FOLLOW_BACKOFF),
        ),
        Effect.as(Deferred.await(line.woken), true),
      ),
    ).pipe(
      Effect.repeat({
        while: (open) => {
          const again =
            !line.off &&
            (open === true || (open === false && !unreadable && openOn(line.computer).length > 0));
          if (!again) line.following = false;
          return again;
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          line.following = false;
        }),
      ),
    );

  /** Its follower runs, started where none does. */
  const follow = (line: Line) =>
    Effect.suspend(() => {
      if (line.following || line.off) return ring(line);
      line.following = true;
      return Effect.asVoid(Effect.forkIn(follower(line), scope));
    });

  /** A message to `record`'s helper admitted, in its line's lane: held, and
   * named again here where it rested, so no follow lets it go while the
   * message is on its way. Answers why not, when it can't be named. */
  const messageAdmitted = (line: Line, record: FollowedRecord) =>
    line.rest.withPermit(
      Effect.gen(function* () {
        const named = recordOf(record.helper) === undefined;
        if (named) yield* admit(record);
        const hold = line.holds.get(record.helper);
        line.holds.set(record.helper, {
          onWay: (hold?.onWay ?? 0) + 1,
          taken: hold?.taken ?? false,
          named: named || hold?.named === true,
          fence: Number.POSITIVE_INFINITY,
        });
      }),
    );

  /** A message to `helper` answered, in its line's lane: `taken` where it was,
   * or may have been. The last on its way, the follows sent until now say
   * nothing of it that lets it go; none taken, one that rested rests again. */
  const messageAnswered = (line: Line, helper: string, taken: boolean) =>
    line.rest.withPermit(
      Effect.gen(function* () {
        const hold = line.holds.get(helper);
        if (!hold) return;
        const now = { ...hold, onWay: hold.onWay - 1, taken: hold.taken || taken };
        if (now.onWay > 0) return void line.holds.set(helper, now);
        if (now.taken) return void line.holds.set(helper, { ...now, fence: line.asked });
        line.holds.delete(helper);
        if (!now.named) return;
        yield* drop(new Set([helper]));
        forget(line, helper);
      }),
    );

  /** A start or a message for `line`'s computer: refused while it is off
   * or being removed here, counted while it runs, so a removal waits for
   * what was admitted before it (`settle`). */
  const admitting = <A, E>(line: Line, name: string, work: Effect.Effect<A, E>) =>
    Effect.suspend((): Effect.Effect<A, E | ComputerLeaving> => {
      if (line.removing || line.off)
        return Effect.fail(
          new ComputerLeaving({ computer: name, why: line.removing ? "removed" : "off" }),
        );
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          line.admitted++;
        }),
        () => work,
        () =>
          Effect.suspend(() => {
            line.admitted--;
            if (line.admitted > 0) return Effect.void;
            const was = line.drained;
            line.drained = Deferred.makeUnsafe<void>();
            return Deferred.succeed(was, undefined);
          }),
      );
    });
  /** What was admitted for `line` has ended, or `within` passed. */
  const settle = (line: Line, within: Duration.Duration) =>
    Effect.suspend(() => (line.admitted === 0 ? Effect.void : Deferred.await(line.drained))).pipe(
      Effect.repeat({ while: () => line.admitted > 0 }),
      Effect.timeoutOption(within),
      Effect.asVoid,
    );

  /** `work` while no follow is under way there: one under way is ended first. */
  const withWire = <A, E>(line: Line, work: Effect.Effect<A, E>) =>
    Effect.andThen(ring(line), line.wire.withPermit(work));

  /** Matter started: the helpers its index names are followed again, each
   * computer's at once, reconciled by the follow before anything is told.
   * One whose conversation is gone has nothing to tell: it goes. While the
   * index can't be read, nothing is followed and no start goes elsewhere. */
  const begin = Effect.fn("HelpersElsewhere.begin")(function* () {
    const read = yield* deps.load.pipe(Effect.result);
    if (Result.isFailure(read)) {
      unreadable = true;
      yield* Deferred.succeed(loaded, undefined);
      deps.log(
        `Matter can't read its subagents on other computers: ${failureAccount(read.failure)}`,
      );
      return;
    }
    records = read.success;
    // Nothing is taken yet: what was, is taken again, and told no twice;
    // the first follow is answered at once.
    for (const line of lines.values()) {
      line.answered = false;
      for (const known of [line.taken, line.seen, line.sent, line.questions]) known.clear();
    }
    const gone = new Set<string>();
    for (const record of records) {
      const now = yield* rowNow(record).pipe(Effect.result);
      if (Result.isSuccess(now) ? !now.success.row : isGone(now.failure)) gone.add(record.helper);
    }
    const had = new Set(records.map((each) => each.computer));
    if (gone.size > 0) yield* drop(gone);
    deps.open(counts());
    yield* Deferred.succeed(loaded, undefined);
    // Each computer whose helpers' conversations all went is told so once.
    for (const computer of had) yield* follow(lineOf(computer));
  });

  /**
   * A tree's conversation closed for good here (its quark stopped, updated
   * or removed, or it was deleted): its helpers there stop, as its helpers
   * here close with it, the next follow carrying it. Matter's own quit
   * (`cutOff`) stops none: they work on, and are followed again at its start.
   */
  const treeClosed = Effect.fn("HelpersElsewhere.treeClosed")(function* (
    tree: ParentConversation,
    cutOff?: CutOffKind,
  ) {
    if (cutOff) return;
    const inTree = (record: FollowedRecord) => {
      const starter = starterOf(record);
      return sameConversation(starter.kind === "helper" ? starter.parent : starter, tree);
    };
    const stopping = records.filter(inTree);
    if (stopping.length === 0) return;
    const helpers = new Set(stopping.map((each) => each.helper));
    yield* keep((now) =>
      Effect.succeed(
        now.map((each) => (helpers.has(each.helper) ? { ...each, stop: true as const } : each)),
      ),
    ).pipe(Effect.catch((error) => Effect.sync(() => deps.log(failureAccount(error)))));
    for (const computer of new Set(stopping.map((each) => each.computer)))
      yield* follow(lineOf(computer));
  });

  /** What this computer holds of a computer's line goes: none of its
   * helpers is named any more. */
  const forgetLine = (computer: string) => {
    const line = lines.get(computer);
    if (!line) return;
    line.removing = false;
    line.off = true;
    lines.delete(computer);
  };

  return {
    treeClosed,
    forgetLine,
    lineOf,
    recordOf,
    openOn,
    admit,
    messageAdmitted,
    messageAnswered,
    admitting,
    settle,
    update,
    drop,
    withWire,
    askStart,
    follow,
    ring,
    wake,
    note,
    writeRow,
    told,
    endAll,
    forget,
    addressOf,
    starterOf,
    boundOf,
    begin,
    /** The index was read, or can't be: what keeps it may go on. */
    loaded: Deferred.await(loaded),
    lines: () => lines,
    /** Its index couldn't be read as Matter started: nothing more is kept. */
    unreadable: () => unreadable,
  };
});

/** The pause before asking again for what a journal couldn't keep, after
 * `times` such answers in a row: as a failure's backoff, from 2 s doubling
 * to at most 5 minutes, jittered by a quarter. */
const unkeptPause = (times: number) => {
  const base = Math.min(2_000 * 2 ** Math.max(0, times - 1), 300_000);
  return Effect.map(Random.next, (draw) => Duration.millis(base * (0.75 + draw / 2)));
};

/** Whether `a` allows less than `b`: accesses go narrowest first. */
export const narrower = (a: HelperAccess, b: HelperAccess) =>
  HELPER_ACCESS.indexOf(a) < HELPER_ACCESS.indexOf(b);

/** Whether its row, as its starter's journal keeps it, says what `standing`
 * decides: how it stands, what waits there, and that its computer is heard. */
const rowHolds = (row: HelperRow, standing: HelperStanding) =>
  row.state === (standing.settled?.state ?? "running") &&
  row.waits === waitsOf(standing) &&
  row.asks === asksOf(standing) &&
  row.unheard === undefined;

/** Whether it waits there on what it started, as a row says it. */
const waitsOf = ({ settled, waits }: HelperStanding) => (settled ? undefined : waits);

/** What waits on the person there, as a row says it. */
const asksOf = (standing: HelperStanding) =>
  standing.settled
    ? undefined
    : standing.asks.approvals > 0
      ? ("approval" as const)
      : standing.asks.questions.length > 0
        ? ("input" as const)
        : undefined;

/** Its row, as where it stands there says it: ended as it ended, or at
 * work with what waits on the person there; what it runs on, once said.
 * The same row where nothing differs, so nothing is written. */
const rowAt = (row: HelperRow, standing: HelperStanding): HelperRow => {
  const runs = standing.runs ?? row.runs;
  const { settled } = standing;
  const asks = asksOf(standing);
  const started = standing.startedAt ?? row.startedAt;
  const time = started === undefined ? {} : { startedAt: started };
  const next: HelperRow = settled
    ? {
        ...withoutUnheard(withoutAsks(withoutDoing(row))),
        ...time,
        state: settled.state,
        ...(settled.summary === undefined ? {} : { summary: settled.summary }),
        ...(settled.report === undefined ? {} : { report: settled.report }),
        ...(settled.endedAt === undefined ? {} : { endedAt: settled.endedAt }),
        ...(runs ? { runs } : {}),
      }
    : {
        // Applied from an answer, that computer is heard.
        ...withoutUnheard(withoutAsks(withoutDoing(row))),
        ...time,
        state: "running",
        ...(standing.waits ? { waits: true, summary: AGENT_STANDING_WORDS.waiting } : {}),
        ...(asks ? { asks } : {}),
        ...(runs ? { runs } : {}),
      };
  return JSON.stringify(next) === JSON.stringify(row) ? row : next;
};

const withoutDoing = ({ summary: _summary, waits: _waits, ...row }: HelperRow): HelperRow => row;
const withoutAsks = ({ asks: _asks, ...row }: HelperRow): HelperRow => row;
const withoutUnheard = ({ unheard: _unheard, ...row }: HelperRow): HelperRow => row;

/** A starter's conversation that no longer is: its helpers have no one to tell. */
const GONE = new Set(["AGENT_GONE", "AGENT_NOT_FOUND", "CONVERSATION_GONE", "SUBAGENT_UNKNOWN"]);
const isGone = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && GONE.has(String(error.code));

export type HelpersElsewhereCore = Effect.Success<ReturnType<typeof makeHelpersElsewhere>>;

/** What a refused tool's answer from there says, as a failed step's line
 * says it: its coded failure's words, never its envelope. */
const refusalWords = (answer: ComputerToolAnswer | ComputerHelpersAnswer): string =>
  ("content" in answer ? codedFailureIn({ content: [...answer.content] })?.message : undefined) ??
  resultOf(answer).text;

/** A tool's answer from there, as this computer's agent reads it. */
export const resultOf = (answer: ComputerToolAnswer | ComputerHelpersAnswer): SubagentResult =>
  "content" in answer
    ? {
        text: answer.content
          .flatMap((each) => (each.type === "text" ? [each.text] : []))
          .join("\n"),
        failed: answer.isError === true,
      }
    : failedWith(matterFailureOf({ message: "That computer answered something else" }));

/** A message to a helper there, with the most its work may run in. */
export const sendCall = (helper: string, message: string, bound: Bound): ComputerAsk => ({
  kind: "tool",
  call: { tool: MATTER_TOOLS.subagentSend, helper, input: { subagent: helper, message }, bound },
  withinMs: ASK_WITHIN_MS,
});

/** One call of a tool on a helper's tree there, by this computer's ID for it. */
export const treeCall = (
  tool: (typeof TREE_TOOLS)[number],
  helper: string,
  input: unknown,
): ComputerAsk => ({ kind: "tool", call: { tool, helper, input }, withinMs: ASK_WITHIN_MS });
