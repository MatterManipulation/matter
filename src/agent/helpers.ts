import { randomBytes, randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { STRICT } from "../home/file.ts";
import { HELPER_ACCESS, type HelperAccess, type HelperRecord } from "../home/helpers.ts";
import type { Entry, MessageDraft } from "../home/transcript.ts";
import type { MessageWriter } from "../home/transcript-schema.ts";
import { helperHere } from "../sdk/agent-entries.ts";
import { MODEL_OPTION } from "../sdk/agent-state.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import {
  type HelperConversation,
  type HelperTree,
  type QuarkConversation,
  sameConversation,
  sameTree,
  targetKey,
} from "../sdk/conversations.ts";
import type { CopyAsk, CopyPlan } from "../sdk/copies-schema.ts";
import { cutOffTurn } from "../sdk/cut-off.ts";
import { failureAccount, problemText } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { personAnswered } from "./catch-up.ts";
import { type ConversationError, OwnConversationGone } from "./conversation-failures.ts";
import { DEFAULT_CHOICE, type EngineOption, usedFor } from "./drivers/engine.ts";
import type { OptionsReadFailure } from "./engine-options.ts";
import { failure } from "./engine-session/failures.ts";
import type { EngineSession, SessionHelpers } from "./engine-session.ts";
import { accessWords, allowsNoMore, type EngineId, engineSpec, networkWords } from "./engines.ts";
import {
  activeTurnStartedAt,
  answerText,
  carriedOn,
  closingOf,
  endedOf,
  endingOf,
  headOf,
  json,
  logged,
  modeNext,
  NO_REPLY_LINE,
  parentTurns,
  partialWork,
  readingOf,
  rowFromRecord,
  rowOf,
  saidIn,
  sameRow,
  startedWorks,
  stuck,
  type TurnEnding,
  turnsFor,
  unstartedOf,
  updateOpen,
  waitsOf,
} from "./helper-rows.ts";
import {
  type ElsewhereDeps,
  type Starter as ElsewhereStarter,
  makeHelpersElsewhere,
  narrower,
  startsHere,
} from "./helpers-elsewhere.ts";
import { type FarRow, makeElsewhereCalls } from "./helpers-elsewhere-calls.ts";
import {
  SubagentAccessRefused,
  SubagentAnswerInvalid,
  type SubagentChoiceRefused,
  SubagentEngineUnavailable,
  SubagentInputInvalid,
  SubagentNameShared,
  SubagentNotWorking,
  SubagentNotYours,
  SubagentNoWorktree,
  SubagentQuestionGone,
  SubagentUnknown,
} from "./subagent-failures.ts";
import {
  accessName,
  answerSubagentInput,
  askedMode,
  boundOf,
  chosenOf,
  failedWith,
  modesOf,
  readSubagentInput,
  refusedChoice,
  runsOn,
  SUBAGENT_WAIT_MAX_S,
  type SubagentResult,
  sendSubagentInput,
  sendWith,
  startedText,
  startInputOf,
  stopSubagentInput,
  waitSubagentInput,
} from "./subagents.ts";
import { withData as wakeWords } from "./turns/state.ts";
import type { HelperRow } from "./turns.ts";
import type { HelperAsksView, SessionView } from "./view.ts";

/** What a wait with none at work answers. */
const NONE_AT_WORK = `None of them is at work: read what one said with ${MATTER_TOOLS.subagentRead}.`;
/** What a wait the person's message ended answers first. */
const PERSON_WROTE = "The person wrote to you.";
/** The mode a turn its mode blocked names: Matter's Read only is the one
 * that declines a step (`TurnEnd.declined`, worded in `Turns.answered`). */
const READ_ONLY = "Read only";
/** Why a subagent that only waits on what it started isn't stopped. */
const NO_TURN = "It has no turn to stop, and what it started goes on";

const isFar = (one: Held | FarRow): one is FarRow => "far" in one;

/** What a helper reaches of its starter's session, or its tree's. */
export interface ParentSession
  extends Pick<
    EngineSession,
    | "transcript"
    | "fromMatter"
    | "carried"
    | "uncarried"
    | "helperBound"
    | "helperRow"
    | "helperAsks"
    | "helperWait"
    | "turnNow"
  > {
  /** What its helpers read of where it stands: whether Stop reached it, and
   * the engine its mode is named on. */
  readonly view: Effect.Effect<Pick<SessionView, "stopping" | "engine" | "sendNow">>;
  /** A starter whose agent is on another computer keeps what it is told, by
   * what it is, for that computer to take (`LinkedTrees`); every other
   * starter is told it as a message. */
  readonly told?: (
    message: Extract<MessageDraft, { kind: "matter" }>,
    what: Told,
  ) => Effect.Effect<void>;
  /** With `told`: its helper's row ended, and all there was to tell is told. */
  readonly settled?: Effect.Effect<void>;
}

/** What a message Helpers tells a helper's starter is: a question of the
 * helper's own, or an end of work its starter gave it, by how that work
 * ended (its turn's own outcome, never its row's) and when, and why where
 * it failed. */
export type Told =
  | { readonly kind: "question" }
  | {
      readonly kind: "ended";
      readonly state: "done" | "failed" | "stopped";
      /** It answered, and what it started goes on: it isn't finished. */
      readonly waits?: true;
      readonly at?: number;
      readonly reason?: string;
    };

/** `message` to a starter, as what it is (`ParentSession.told`). */
const toStarter = (
  session: ParentSession,
  message: Extract<MessageDraft, { kind: "matter" }>,
  what: Told,
  accepts?: Effect.Effect<boolean>,
) => (session.told ? session.told(message, what) : session.fromMatter(message, undefined, accepts));

/** A starter's conversation as its helpers reach it, held now. */
export interface HelperParent {
  readonly session: ParentSession;
  /** Its agent, as Matter stamps it on the messages it gives its helpers. */
  readonly stamp: MessageWriter;
  /** Its agent starts without its folder's setup (`SessionStart.untrustedFolder`). */
  readonly untrustedFolder?: true;
}

/** Who starts a helper: its tree's own conversation (Matter's agent's or a
 * life of a quark's agent's), or a helper in that tree. A tree is flat:
 * every helper's address names its tree's conversation as its `parent`. */
type Starter = HelperTree | HelperConversation;
const treeOf = (starter: Starter): HelperTree =>
  starter.kind === "helper" ? starter.parent : starter;

const sameStarter = (a: Starter, b: Starter): boolean =>
  a.kind === "helper"
    ? b.kind === "helper" && sameConversation(a, b)
    : b.kind !== "helper" && sameTree(a, b);

/** A wait of a starter's agent (`matter_subagent_wait`), answered by the
 * first end or question of the helpers it waits for, which is then not sent
 * again as a message. */
interface Waiter {
  readonly starter: Starter;
  /** The helpers it waits for; none, each its starter started. */
  readonly ids: ReadonlySet<string> | undefined;
  readonly session: ParentSession;
  /** The starter's turn the wait was called in: one Stop ended answers nobody. */
  readonly turn: string | null;
  /** Its answer's first words; `stopped`, its whole answer: its tree closed;
   * `carried`, the report kept as carried by it, whose words it then owes. */
  readonly done: Deferred.Deferred<{ words: string; stopped?: true; carried?: string }>;
}

/** One engine a helper can run on, as Matter has it now. */
interface HelperEngineOf {
  installed(): boolean;
  /** Refresh once before refusing a model absent from the held catalogue. */
  options(model?: string): Effect.Effect<readonly EngineOption[] | undefined, OptionsReadFailure>;
}

export interface HelpersDeps {
  engine(engine: EngineId): HelperEngineOf;
  /** The parent conversation, as it is held now. */
  parent(address: HelperTree): Effect.Effect<HelperParent, ConversationError>;
  /** The choices a new helper on `engine` starts with: `given`, else the
   * person's last pick for that engine, as a quark's new agent starts. */
  starting(
    engine: EngineId,
    given: Readonly<Record<string, string>>,
  ): Effect.Effect<Readonly<Record<string, string>>>;
  /** A worktree for a helper of `tree`, planned by the quark of that tree's
   * agent before anything of the helper exists (`Copies.plan`). */
  plan(tree: QuarkConversation, ask: Omit<CopyAsk, "agent">): Effect.Effect<CopyPlan, CodedFailure>;
  /** A helper's record, written again: the person chose its mode. */
  keep(helper: HelperConversation, record: HelperRecord): Effect.Effect<void, ConversationError>;
  /** A new helper's files: its record, its engine, and its session file in
   * the mode and with the choices it starts in. */
  create(
    helper: HelperConversation,
    record: HelperRecord,
    engine: EngineId,
    start: { mode: string; choices: Readonly<Record<string, string>> },
  ): Effect.Effect<void, ConversationError>;
  /** The helper's conversation, opened or held, and its record: none for one
   * that has no files. */
  open(
    helper: HelperConversation,
  ): Effect.Effect<{ session: EngineSession; record: HelperRecord } | undefined, ConversationError>;
  /** A helper's journal as it last was, read without opening its
   * conversation: the rows of the helpers it started. One that can't be
   * read reads as none: what names helpers then names fewer. */
  journal(helper: HelperConversation): Effect.Effect<readonly Entry[]>;
  /** Other computers, for the helpers started there: asking one, and the
   * index of those open there (`helpers-elsewhere.ts`). */
  readonly elsewhere: Pick<ElsewhereDeps, "ask" | "load" | "save" | "open">;
  log(text: string): void;
}

/** A helper held now, with what its one writer last wrote of it. */
interface Held {
  readonly address: HelperConversation;
  session: EngineSession;
  record: HelperRecord;
  /** The row as last written. */
  row?: HelperRow;
  /** Its cards as last shown over its parent's box, and the parent session
   * they were shown to: one made since (a switch of engine) is shown them again. */
  shown?: { ids: string; to: ParentSession; asks: HelperAsksView | undefined };
  /** Its turns and parent messages whose end its parent heard. */
  readonly told: Set<string>;
  /** Its questions whose notice its parent's agent had. */
  readonly noticed: Set<string>;
  /** The mode the person chose for it, as its starter was last told. */
  toldMode: string | undefined;
  /** Its parent's agent stopped it: the turn that stop ends tells nothing more. */
  agentStopped: boolean;
  /** Its turns and messages that had ended as it was opened: who stopped
   * one of those isn't known any more. */
  readonly endedBefore: ReadonlySet<string>;
  /** It was opened again after Matter's end, its cut-off work carried on or not. */
  resumed: boolean;
  /** One reading of it at a time. */
  readonly lane: Semaphore.Semaphore;
}

/**
 * Helpers: conversations a conversation's agent starts on any helper
 * engine, its own included.
 * Each is a conversation of its own, run as every conversation is; this is
 * the one place that moves facts between a helper and its parent: its row in
 * the parent (its only writer), its end as a message to the parent's agent,
 * its cards over the parent's box, messages its parent's agent sends it,
 * and the mode its parent bounds it to.
 */
export const makeHelpers = Effect.fn("Helpers.make")(function* (deps: HelpersDeps) {
  const scope = yield* Effect.scope;
  const held = new Map<string, Held>();
  const opening = yield* Semaphore.make(1);
  const waiters = new Set<Waiter>();
  const spawn = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("A helper's work failed", cause)),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  // A helper is its tree's: another tree naming its ID reaches nothing.
  const keyOf = (helper: HelperConversation) => targetKey(helper);

  /** The helper `helper`, held from here on; none without its files. One
   * held anew opens again its own helpers its rows say still work, as its
   * tree's conversation does as it opens. */
  const hold = (helper: HelperConversation): Effect.Effect<Held | undefined, ConversationError> =>
    opening
      .withPermit(
        Effect.gen(function* () {
          const known = held.get(keyOf(helper));
          // One of an earlier life of its tree is not this one.
          if (known) return { one: sameConversation(known.address, helper) ? known : undefined };
          const opened = yield* deps.open(helper);
          if (!opened) return { one: undefined };
          const fresh: Held = {
            address: helper,
            session: opened.session,
            record: opened.record,
            told: new Set(),
            noticed: new Set(),
            // One opened again was told what was chosen before, in its earlier life.
            toldMode: opened.record.chosenMode,
            agentStopped: false,
            endedBefore: new Set(
              (yield* opened.session.transcript()).flatMap((entry) =>
                entry.kind === "turn" ||
                (entry.kind === "matter" && entry.delivery.state === "dropped")
                  ? [entry.id]
                  : [],
              ),
            ),
            resumed: false,
            lane: yield* Semaphore.make(1),
          };
          held.set(keyOf(helper), fresh);
          return { one: fresh, fresh: true };
        }),
      )
      .pipe(
        Effect.tap(({ one, fresh }) =>
          one && fresh
            ? spawn(Effect.flatMap(one.session.transcript(), (entries) => resume(helper, entries)))
            : Effect.void,
        ),
        Effect.map(({ one }) => one),
      );

  /** Who started `one`: the helper its record names, else its tree's agent. */
  const starterOf = (one: Held): Starter =>
    one.record.startedBy
      ? { kind: "helper", parent: one.address.parent, helper: one.record.startedBy }
      : one.address.parent;

  /** Whether `starter` started `one`: its answer, wait and ends are its
   * starter's alone. */
  const startedBy = (one: Held, starter: Starter) =>
    sameTree(one.address.parent, treeOf(starter)) &&
    one.record.startedBy === (starter.kind === "helper" ? starter.helper : undefined);

  /** A starter's conversation, held now: its tree's, or a helper's own,
   * stamped by its row's words on what it gives its helpers. */
  const reach = (
    starter: Starter,
  ): Effect.Effect<HelperParent, ConversationError | SubagentUnknown> =>
    starter.kind === "helper"
      ? Effect.flatMap(hold(starter), (one) =>
          one
            ? Effect.succeed({
                session: one.session,
                stamp: { kind: "helper", description: one.record.description } as const,
              })
            : Effect.fail(new SubagentUnknown({ words: "The subagent that started it is gone" })),
        )
      : deps.parent(starter);

  /** `parent`'s helper `helper`, while held. */
  const heldOf = (parent: HelperTree, helper: string) => {
    const address: HelperConversation = { kind: "helper", parent, helper };
    const one = held.get(keyOf(address));
    return one && sameConversation(one.address, address) ? one : undefined;
  };

  /** The helpers of `parent` held now. */
  const childrenOf = (parent: HelperTree) =>
    [...held.values()].filter((each) => sameTree(each.address.parent, parent));

  /** The most a helper on `engine` in the tree `parent` may run in now:
   * the tree's conversation's mode carried to its engine. */
  const boundNow = Effect.fn("Helpers.boundNow")(function* (parent: HelperTree, engine: EngineId) {
    const from = yield* deps.parent(parent).pipe(Effect.option);
    if (from._tag === "None") return engineSpec(engine).readOnlyMode;
    const session = from.value.session;
    const mode = yield* session.helperBound();
    const parentEngine = (yield* session.view).engine;
    return boundOf(
      { engine: parentEngine, modes: mode === undefined ? [] : [mode], mode },
      { engine, modes: modesOf(engine) },
    );
  });

  /** A helper's own engine, as its conversation runs it now. */
  const engineOfHeld = (one: Held) => Effect.map(one.session.view, (view) => view.engine);

  /** The mode a helper's next turn runs in: the one the person chose in its
   * box, whatever its bound; else the access its starter asked for while the
   * bound allows it, else the bound. */
  const modeFor = (engine: EngineId, record: HelperRecord, bound: string) => {
    if (record.chosenMode !== undefined) return record.chosenMode;
    const asked = record.access && askedMode(engine, record.access);
    return asked && allowsNoMore(engine, asked, bound) ? asked : bound;
  };

  /** The most a new helper on `engine` that `starter` starts may run in:
   * its tree's bound, narrowed for a helper's start to the mode its starter
   * runs in now, carried to `engine`. */
  const startBound = Effect.fn("Helpers.startBound")(function* (
    starter: Starter,
    engine: EngineId,
  ) {
    const tree = yield* boundNow(treeOf(starter), engine);
    if (starter.kind !== "helper") return tree;
    const one = heldOf(starter.parent, starter.helper);
    if (!one) return engineSpec(engine).readOnlyMode;
    const own = yield* engineOfHeld(one);
    const mode = modeFor(own, one.record, yield* boundNow(starter.parent, own));
    const carried = boundOf(
      { engine: own, modes: modesOf(own), mode },
      { engine, modes: modesOf(engine) },
    );
    return allowsNoMore(engine, carried, tree) ? carried : tree;
  });

  // The child's side ------------------------------------------------------

  /** What its session is given as its `bound`: the most it may run in now,
   * its parent's bound narrowed to the access its starter asked for. */
  const bound = Effect.fn("Helpers.bound")(function* (helper: HelperConversation) {
    const one = heldOf(helper.parent, helper.helper);
    const engine = one ? yield* engineOfHeld(one) : undefined;
    if (!one || engine === undefined) return engineSpec(engine ?? "claude").readOnlyMode;
    return modeFor(engine, one.record, yield* boundNow(helper.parent, engine));
  });

  /** Whether `agent` is a helper, or a quark's read-only agent, in its
   * read-only mode now. The person's own conversation in Plan never is. */
  const readsOnly = Effect.fn("Helpers.readsOnly")(function* (agent: Starter) {
    if (agent.kind !== "helper" && !(yield* deps.parent(agent)).untrustedFolder) return false;
    const { engine } = yield* (yield* reach(agent)).session.view;
    const mode = agent.kind === "helper" ? yield* bound(agent) : yield* boundNow(agent, engine);
    return mode === engineSpec(engine).readOnlyMode;
  });
  /** Refuses a message from an agent that changes nothing to one that may,
   * or that works on another computer. */
  const wider = Effect.fn("Helpers.wider")(function* (agent: Starter, one: Held | FarRow) {
    if (!(yield* readsOnly(agent)) || (!isFar(one) && (yield* readsOnly(one.address)))) return;
    return yield* new SubagentInputInvalid({
      words: "You are read-only, and that subagent may change something",
      agentHint: "Put what it should do in your reply instead.",
    });
  });

  /** Its mode set to what it may run in now, which a parent that narrowed
   * since lowers, never above what its starter asked for, and the person's
   * pick whatever its bound: before each of its turns, and as soon as its
   * tree's mode moves, so its row, head and box say what its next turn runs in. */
  const narrow = Effect.fn("Helpers.narrow")(function* (one: Held) {
    const engine = yield* engineOfHeld(one);
    const target = modeFor(engine, one.record, yield* boundNow(one.address.parent, engine));
    if (modeNext(yield* one.session.view) !== target)
      yield* one.session
        .setMode(target)
        .pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              deps.log(`A helper's mode wasn't narrowed: ${failureAccount(error)}`),
            ),
          ),
        );
  });
  const beforeTurn = Effect.fn("Helpers.beforeTurn")(function* (helper: HelperConversation) {
    const one = heldOf(helper.parent, helper.helper);
    if (one) yield* narrow(one);
  });

  /** The person's pick of a helper's mode in its box: its mode from here,
   * even broader than its tree's, until they pick again. Only the person's
   * act reaches it, on Matter's window's connection (`matterAgent.act`, then
   * `OwnConversations`). */
  const chosenMode = Effect.fn("Helpers.chosenMode")(function* (
    helper: HelperConversation,
    mode: string,
  ): Effect.fn.Return<void, ConversationError> {
    const one = yield* hold(helper);
    if (!one) return yield* new OwnConversationGone({});
    // One its engine doesn't offer is no pick: the engine says so, and
    // nothing is kept.
    const offered = (yield* one.session.view).mode?.values;
    if (offered && !offered.some((each) => each.value === mode))
      return yield* one.session.setMode(mode);
    // Kept before it is applied, and kept if applying it fails now: its next
    // turn starts in it (`beforeTurn`), never in the broader one it had.
    one.record = { ...one.record, chosenMode: mode };
    yield* deps.keep(helper, one.record);
    yield* one.session.setMode(mode);
  });

  /** Its conversation changed: its row, cards and ends are read again. One
   * the person opened first (after a restart, from its row) is held from here. */
  const heard = Effect.fn("Helpers.heard")(function* (helper: HelperConversation) {
    yield* spawn(
      Effect.gen(function* () {
        const one = heldOf(helper.parent, helper.helper) ?? (yield* hold(helper));
        if (one) yield* sync(one);
      }),
    );
  });

  // Reading one helper ------------------------------------------------------

  const sync = (one: Held) =>
    one.lane.withPermit(
      Effect.gen(function* () {
        // Its row, ends and questions are its starter's; its cards wait over its tree's box.
        const tree = yield* deps.parent(one.address.parent).pipe(Effect.option);
        if (tree._tag === "None") return;
        const starter = one.record.startedBy
          ? yield* reach(starterOf(one)).pipe(Effect.option)
          : tree;
        if (starter._tag === "None") return;
        const view = yield* one.session.view;
        const entries = yield* one.session.transcript();
        const row = rowOf(
          {
            helper: one.address.helper,
            description: one.record.description,
            access: one.row?.runs?.access,
            copy: one.record.copy?.label,
            resumed: one.resumed,
          },
          view,
          entries,
        );
        yield* showAsks(one, tree.value, starter.value, view);
        // Its end is kept in its starter's journal before its row says it
        // ended: a crash between the two leaves a report its row then
        // follows, never an ended row whose report is lost.
        const told = yield* tellEnds(one, starter.value, row, view, entries);
        if (!told && row.state !== "running") return;
        if (!sameRow(one.row, row)) {
          if (yield* starter.value.session.helperRow(one.record.call, row)) one.row = row;
        }
        if (row.state === "running") return;
        if (starter.value.session.settled) yield* starter.value.session.settled;
        yield* noneLeft;
      }),
    );

  /** Each wait of its starter's that is for `one`, while the turn it was
   * called in runs, answered with `message`'s words, an end or a question of
   * `one`'s: then the message is kept in the starter's journal as never sent
   * (`carried`), so it is told once, after a reopen or a restart too. A
   * waiter is taken by whoever takes it out of the set: a wait whose time
   * is up or whose call ended, or this. */
  const handOff = (one: Held, message: Extract<MessageDraft, { kind: "matter" }>, what: Told) =>
    handOffTo(
      (waiter) =>
        startedBy(one, waiter.starter) && (!waiter.ids || waiter.ids.has(one.address.helper)),
      message,
      what,
    );
  /** The same, for a helper `starter` started on another computer. */
  const handOffFar = (
    starter: ElsewhereStarter,
    helper: string,
    message: Extract<MessageDraft, { kind: "matter" }>,
    what: Told,
  ) =>
    handOffTo(
      (waiter) =>
        startsHere(waiter.starter) &&
        sameConversation(waiter.starter, starter) &&
        (!waiter.ids || waiter.ids.has(helper)),
      message,
      what,
    );
  /** Whether the turn a wait was called in still runs, to hear its answer. */
  const listens = (waiter: Waiter) =>
    Effect.zipWith(
      waiter.session.view,
      waiter.session.turnNow(),
      (view, turn) => !view.stopping && turn === waiter.turn,
    );
  const handOffTo = Effect.fn("Helpers.handOff")(function* (
    isFor: (waiter: Waiter) => boolean,
    message: Extract<MessageDraft, { kind: "matter" }>,
    what: Told,
  ) {
    const words = wakeWords(message.text, message.data);
    const ready: Waiter[] = [];
    for (const waiter of [...waiters]) {
      if (isFor(waiter) && (yield* listens(waiter))) ready.push(waiter);
    }
    const to = ready.at(-1)?.session;
    if (!to) return false;
    const kept = Effect.map(to.transcript(), (entries) =>
      entries.some((entry) => entry.id === message.id),
    );
    // Told before, as a helper held anew reads its ends again: it answers no new wait.
    if (!to.told && (yield* kept)) return false;
    yield* to.told ? to.told(message, what) : to.carried(message);
    // Its receipt before any wait wakes: a wait woken with words its starter's
    // journal didn't keep would hear them again after a restart, or never.
    if (!to.told && !(yield* kept)) return false;
    let woke = false;
    for (const waiter of ready) {
      if (!waiters.delete(waiter)) continue;
      yield* Deferred.succeed(waiter.done, { words, ...(to.told ? {} : { carried: message.id }) });
      woke = true;
    }
    // Each wait ended as it was kept for them: it goes as a message of its
    // own, and its row shows by the one kept.
    if (!woke && !to.told) {
      const { ended: _ended, ...again } = message;
      yield* to
        .fromMatter({ ...again, id: `${message.id}:again` })
        .pipe(Effect.catch((error) => logged("A report its wait left wasn't told", error)));
    }
    return true;
  });

  /** A row came to its end and all there was to tell is told: each wait
   * with none at work any more is answered as one that found none. */
  const noneLeft = Effect.gen(function* () {
    for (const waiter of [...waiters]) {
      if (!(yield* listens(waiter))) continue;
      if ((yield* atWorkCount(waiter.starter, waiter, waiter.ids)) > 0) continue;
      if (waiters.delete(waiter)) yield* Deferred.succeed(waiter.done, { words: NONE_AT_WORK });
    }
  });

  /** The person wrote to `starter`'s agent in its running turn: each wait of
   * its answers now, so it reads that next, and its helpers work on. */
  const personWrote = Effect.fn("Helpers.personWrote")(function* (starter: Starter) {
    for (const waiter of [...waiters]) {
      if (!sameStarter(waiter.starter, starter) || !(yield* listens(waiter))) continue;
      if (waiters.delete(waiter)) yield* Deferred.succeed(waiter.done, { words: PERSON_WROTE });
    }
  });

  /** The row in its tree's conversation that holds `one`: its own, or the
   * one of the helper its tree's agent started above it. */
  const treeCall = (one: Held): string => {
    let at = one;
    for (let depth = 0; at.record.startedBy && depth < held.size; depth++) {
      const above = heldOf(at.address.parent, at.record.startedBy);
      if (!above) break;
      at = above;
    }
    return at.record.call;
  };

  /** Its cards over its tree's box, and each question of its own its
   * starter's agent may answer, told to that agent once. */
  const showAsks = Effect.fn("Helpers.showAsks")(function* (
    one: Held,
    parent: HelperParent,
    starter: HelperParent,
    view: SessionView,
  ) {
    const asks: HelperAsksView | undefined =
      view.approvals.length || view.questions.length
        ? {
            helper: one.address.helper,
            address: one.address,
            // Its tree's box draws it on the row there it is under, at any depth.
            call: treeCall(one),
            name: one.record.description,
            approvals: view.approvals,
            questions: view.questions,
          }
        : undefined;
    const ids = asks ? [...asks.approvals, ...asks.questions].map((each) => each.id).join(" ") : "";
    if (ids !== one.shown?.ids || parent.session !== one.shown.to) {
      one.shown = { ids, to: parent.session, asks };
      yield* parent.session.helperAsks(one.address.helper, asks);
    }
    for (const question of view.questions) {
      if (question.kind !== "agent" || one.noticed.has(question.id)) continue;
      one.noticed.add(question.id);
      const text = `Your subagent "${one.record.description}" has a question (${question.id}). Answer it with ${MATTER_TOOLS.subagentAnswer} when its task or the person's instructions settle it; otherwise leave it for the person, who sees it too.`;
      const data = json({
        question: question.id,
        subagent: one.record.description,
        fields: question.fields,
      });
      const asked: Told = { kind: "question" };
      const message = {
        kind: "matter" as const,
        id: `helper-question:${question.id}`,
        text,
        data,
        report: one.record.call,
        ended: endedOf(asked),
      };
      if (yield* handOff(one, message, asked)) continue;
      yield* toStarter(
        starter.session,
        message,
        asked,
        Effect.map(one.session.view, (now) =>
          now.questions.some((each) => each.id === question.id),
        ),
      ).pipe(Effect.catch((error) => logged("A helper's question wasn't told", error)));
    }
  });

  /** Each end of work its starter gave it, told to its starter's agent once,
   * by a message or a wait: a turn its message started or went into (a
   * cut-off one's carry-on too), or a message of its that never ran. */
  const tellEnds = Effect.fn("Helpers.tellEnds")(function* (
    one: Held,
    parent: HelperParent,
    row: HelperRow,
    view: SessionView,
    entries: readonly Entry[],
  ) {
    const engine = view.engine;
    const named = `${engineSpec(engine).title} subagent "${one.record.description}"`;
    /** Whether each end due is kept in its starter's journal: only then may
     * its row say it ended (`sync`). */
    let kept = true;
    /** Told once by `id`, kept in its starter's journal before it counts as
     * told; `answer`, the answer its row's line starts. */
    const tell = (id: string, what: Told, text: string, data?: string, answer?: string) =>
      one.told.has(id)
        ? Effect.void
        : Effect.gen(function* () {
            const message = {
              kind: "matter" as const,
              id: `helper:${one.address.helper}:${id}`,
              text,
              ...(data === undefined ? {} : { data }),
              report: one.record.call,
              ended: endedOf(what, answer),
            };
            if (!(yield* handOff(one, message, what))) {
              yield* toStarter(parent.session, message, what);
              // A journal that couldn't write it keeps nothing: told again later.
              if (
                !parent.session.told &&
                !(yield* parent.session.transcript()).some((entry) => entry.id === message.id)
              )
                return yield* Effect.sync(() => {
                  kept = false;
                });
            }
            one.told.add(id);
          }).pipe(
            Effect.catch((error) =>
              Effect.andThen(
                Effect.sync(() => {
                  kept = false;
                }),
                logged("A helper's end wasn't told", error),
              ),
            ),
          );
    const theirs = parentTurns(entries);
    /** What a stop of the turn or message `id` is told as, where its starter's
     * agent isn't known to have made it: the person's only since it was opened. */
    const stopped = (id: string) =>
      one.endedBefore.has(id)
        ? `The subagent "${one.record.description}" was stopped`
        : `The person stopped the subagent "${one.record.description}"`;
    /** An end of `turn`, by its own outcome. */
    const endOf = (
      state: "done" | "failed" | "stopped",
      turn: { at: number; reason?: string },
    ): Told => ({
      kind: "ended",
      state,
      at: turn.at,
      ...(turn.reason === undefined ? {} : { reason: turn.reason }),
    });
    const ended = entries.filter(
      (entry): entry is Extract<Entry, { kind: "turn" }> => entry.kind === "turn",
    );
    /** What the person did to it since its starter last heard of it, a line
     * each, so its starter reads its work as theirs: never their words. */
    const byPerson = (turn: string): string[] => {
      const end = entries.findIndex((entry) => entry.kind === "turn" && entry.id === turn);
      const from = entries.findLastIndex(
        (entry, at) => at < end && entry.kind === "turn" && theirs.has(entry.id),
      );
      const wrote = entries
        .slice(from + 1, end)
        .some((entry) => entry.kind === "user" && !entry.schedule);
      const chosen = one.record.chosenMode;
      const named =
        chosen === undefined || chosen === one.toldMode
          ? undefined
          : (view.mode?.values.find((each) => each.value === chosen)?.name ??
            accessWords(engine, chosen));
      return [
        ...(wrote ? ["The person wrote to it in its view."] : []),
        ...(named ? [`The person set its mode to ${named}.`] : []),
      ];
    };
    /** Told: the mode the person chose is one its starter knows. */
    const toldOf = Effect.sync(() => {
      one.toldMode = one.record.chosenMode;
    });
    const purposes = turnsFor(entries);
    /** The turns begun after each, in order. */
    const begunAt = entries.flatMap((entry) => (entry.kind === "start" ? [entry.turn] : []));
    /** A turn of its starter's work begun after `turn`: its end tells. */
    const carriedLater = (turn: string) =>
      begunAt.slice(begunAt.indexOf(turn) + 1).some((later) => purposes.get(later)?.theirs);
    const lastBegun = entries.findLast((entry) => entry.kind === "start");
    /** A question it asked without waiting is open, and `turn` is its last:
     * the question's notice is what its starter hears of it. */
    const asking = (turn: string) =>
      lastBegun?.kind === "start" &&
      lastBegun.turn === turn &&
      view.questions.some((question) => question.kind === "agent");
    /** A completed turn's end, told by how it reads (`endingOf`). */
    const tellCompleted = (
      turn: Extract<Entry, { kind: "turn"; outcome: "completed" }>,
      ending: Exclude<TurnEnding, { kind: "asks" | "quiet" | "carried" }>,
    ) => {
      // What the person answered on its cards reads as theirs, in Matter's
      // words, to every engine its starter's conversation has.
      const head = (line: string) => [line, ...personAnswered(entries, turn.id)].join("\n");
      if (ending.kind === "blocked")
        return tell(
          turn.id,
          endOf("failed", turn),
          head(`${named} was blocked by ${READ_ONLY}`),
          [...byPerson(turn.id), ending.reason].join("\n\n"),
        );
      const told: Told = {
        ...endOf("done", turn),
        ...(ending.kind === "update" ? { waits: true as const } : {}),
      };
      const headline =
        ending.kind === "answered"
          ? `${named} answered`
          : ending.kind === "update"
            ? `${named} sent an update; work it started is still running`
            : `${named} ended without a final reply`;
      return tell(
        turn.id,
        told,
        head(headline),
        [...byPerson(turn.id), answerText(row, view, turn, ending)].join("\n\n"),
        ending.kind === "noReply" ? NO_REPLY_LINE : ending.reply,
      );
    };
    const working = view.running || view.queued.length > 0;
    for (const turn of ended) {
      if (!purposes.get(turn.id)?.theirs || one.told.has(turn.id)) continue;
      switch (turn.outcome) {
        case "completed":
          // Declined, it didn't answer; cut at its length, its answer says so.
          if (turn.limit === "refusal")
            yield* tell(
              turn.id,
              endOf("failed", turn),
              `${named} failed`,
              [...byPerson(turn.id), turn.reason].filter(Boolean).join("\n\n") || undefined,
            );
          else {
            const waits = startedWorks(view);
            const ending = endingOf(entries, turn, purposes.get(turn.id), {
              waits,
              asking: asking(turn.id),
              person: false,
            });
            // Its question's notice tells it while the question is open.
            if (ending.kind === "asks") continue;
            // Work asked of it that said nothing: while what it started goes
            // on, or more of its work waits to begin, it waits too; then the
            // turn of its starter's work begun after it tells (it carries the
            // asking on), or, where none began, it ended with no final reply.
            const silent =
              purposes.get(turn.id)?.asked === true &&
              (ending.kind === "quiet" || ending.kind === "noReply");
            if (
              silent &&
              (waits || working) &&
              lastBegun?.kind === "start" &&
              lastBegun.turn === turn.id
            )
              continue;
            if (silent && carriedLater(turn.id)) one.told.add(turn.id);
            else if (ending.kind === "quiet" || ending.kind === "carried") one.told.add(turn.id);
            else if (silent)
              yield* tellCompleted(turn, { kind: "noReply", said: saidIn(entries, turn.id) });
            else yield* tellCompleted(turn, ending);
          }
          yield* toldOf;
          break;
        case "failed":
          yield* tell(
            turn.id,
            endOf("failed", turn),
            `${named} failed`,
            [
              [
                ...byPerson(turn.id),
                turn.reason ?? `${engineSpec(engine).title} failed`,
                // Its own conversation is the one too long, which its caller can't compact.
                turn.cause?.kind === "contextFull"
                  ? `Give the rest to a new subagent with ${MATTER_TOOLS.subagentStart}.`
                  : turn.cause?.kind === "usageLimit"
                    ? `Start another on another model or engine with ${MATTER_TOOLS.subagentStart}. After the limit resets, a message with ${MATTER_TOOLS.subagentSend} goes on with all it knew.`
                    : undefined,
              ]
                .filter(Boolean)
                .join(" "),
              partialWork(saidIn(entries, turn.id)),
            ]
              .filter(Boolean)
              .join("\n\n"),
          );
          yield* toldOf;
          break;
        case "cancelled":
          // Send now in it: the next turn's end tells.
          if (turn.sentNow) one.told.add(turn.id);
          // Its starter's agent stopped it: told nothing, unless its agent is on
          // another computer, which follows it until it takes how it ended.
          else if (one.agentStopped && !parent.session.told) {
            one.agentStopped = false;
            one.told.add(turn.id);
          } else if (one.agentStopped) {
            one.agentStopped = false;
            yield* tell(
              turn.id,
              endOf("stopped", turn),
              `The subagent "${one.record.description}" stopped`,
            );
          } else yield* tell(turn.id, endOf("stopped", turn), stopped(turn.id));
          break;
        case "interrupted":
          // Cut off by Matter's end, it carries on, or waits for more work:
          // said once it is known which, as it opens again.
          if (turn.cutOff && (!one.resumed || working || carriedOn(entries, turn.id))) break;
          yield* tell(
            turn.id,
            endOf("stopped", turn),
            turn.cutOff
              ? `The subagent "${one.record.description}" was cut off when Matter stopped, and didn't carry on: send it a message with ${MATTER_TOOLS.subagentSend} to go on`
              : `The subagent "${one.record.description}" stopped before it answered`,
          );
          break;
      }
    }
    // A message of its parent's that never ran.
    const begun = new Set(entries.flatMap((entry) => (entry.kind === "start" ? [entry.turn] : [])));
    const unconfirmed = (entry: Extract<Entry, { kind: "matter" }>) => {
      const unstarted = unstartedOf(entry, begun);
      return unstarted?.kind === "unconfirmed" ? unstarted.line : undefined;
    };
    for (const entry of entries) {
      if (entry.kind !== "matter" || !entry.writer || one.told.has(entry.id)) continue;
      if (entry.delivery.state === "rejected")
        yield* tell(
          entry.id,
          { kind: "ended", state: "failed", at: entry.at, reason: entry.delivery.reason },
          `${named} didn't take the work`,
          entry.delivery.reason,
        );
      // Stopped before a turn of its began; one Stop that ended a turn
      // after it came was told with that turn's end.
      // Judged once its stopped turn's end is written.
      else if (entry.delivery.state === "dropped" && !view.running) {
        if (
          ended.some(
            (turn) => theirs.has(turn.id) && turn.outcome === "cancelled" && turn.at >= entry.at,
          )
        )
          one.told.add(entry.id);
        else if (one.agentStopped && !parent.session.told) {
          one.agentStopped = false;
          one.told.add(entry.id);
        } else {
          one.agentStopped = false;
          yield* tell(
            entry.id,
            { kind: "ended", state: "stopped", at: entry.at },
            stopped(entry.id),
          );
        }
      }
      // Its engine or Matter ended while its copy was made ready or it was
      // sent: no turn began to end, and nothing sends it again.
      else if (unconfirmed(entry))
        yield* tell(
          entry.id,
          { kind: "ended", state: "failed", at: entry.at, reason: unconfirmed(entry) },
          `Couldn't confirm that the subagent "${one.record.description}" took the work`,
          `Its engine ended before saying whether it had the message. Read it with ${MATTER_TOOLS.subagentRead}: if the work isn't there, send it again with ${MATTER_TOOLS.subagentSend}.`,
        );
      // Queued while its engine can't start: nothing runs it until it can.
      else if (entry.delivery.state === "queued" && !view.running && stuck(view))
        yield* tell(
          entry.id,
          { kind: "ended", state: "failed", at: entry.at, reason: stuck(view) },
          `${named} failed`,
          stuck(view),
        );
    }
    // Its last report was an update, and it has nothing left: it says so,
    // once. A starter on another computer reads this from its own journal.
    if (kept && !parent.session.told && row.state === "done" && view.questions.length === 0) {
      const open = updateOpen(yield* parent.session.transcript(), one.record.call);
      const prefix = `helper:${one.address.helper}:`;
      if (open?.startsWith(prefix)) {
        const closing = closingOf(engineSpec(engine).title, one.record.description);
        yield* tell(
          `${open.slice(prefix.length)}:closed`,
          { kind: "ended", state: "done" },
          closing.text,
          closing.data,
          closing.line,
        );
      }
    }
    return kept;
  });

  // The starter's side -----------------------------------------------------

  /** What an agent reaches of its tree's helpers, through Matter's subagent
   * tools: it starts one on any helper engine, its own included; it reads
   * and sends to any in its tree; it stops its own, and the tree's own agent
   * stops any; it answers and waits for its own. */
  const forStarter = (starter: Starter, starterEngine: EngineId): SessionHelpers => {
    const tree = treeOf(starter);
    return {
      start: (request) =>
        start(starter, request).pipe(Effect.catch((error) => Effect.succeed(failedWith(error)))),
      // What its tree's helpers ask the person now, for a session of it just
      // made: shown over the tree's box alone.
      shown: () =>
        starter.kind === "helper"
          ? []
          : childrenOf(tree).flatMap((each) => (each.shown?.asks ? [each.shown.asks] : [])),
      send: (input) =>
        send(starter, input).pipe(Effect.catch((error) => Effect.succeed(failedWith(error)))),
      stop: (input) =>
        stop(starter, input).pipe(Effect.catch((error) => Effect.succeed(failedWith(error)))),
      read: (input) =>
        read(starter, input).pipe(Effect.catch((error) => Effect.succeed(failedWith(error)))),
      answer: (input) => answer(starter, starterEngine, input),
      // Its tree's mode moved: each helper's mode follows now, not at its next turn.
      boundMoved: () =>
        starter.kind === "helper"
          ? Effect.void
          : spawn(
              Effect.andThen(
                Effect.forEach(childrenOf(tree), narrow, { discard: true }),
                // Those on other computers: the next follow carries it.
                Effect.forEach(elsewhere.lines().values(), elsewhere.ring, { discard: true }),
              ),
            ),
      wait: (input) =>
        wait(starter, input).pipe(Effect.catch((error) => Effect.succeed(failedWith(error)))),
      personWrote: () => personWrote(starter),
      // The person's × on its row: held from here, as one the person stops may not be yet.
      stopRow: (helper, record) =>
        Effect.gen(function* () {
          if (typeof helper === "object") {
            if (!startsHere(starter))
              return yield* new SubagentNotWorking({ words: "That subagent isn't working" });
            const stopped = yield* calls.stop({ far: helper, call: record, starter });
            if (stopped.failed)
              return yield* new SubagentNotWorking({ words: "That subagent isn't working" });
            return;
          }
          const address: HelperConversation = { kind: "helper", parent: tree, helper };
          const one = heldOf(tree, helper) ?? (yield* hold(address));
          if (!one) return yield* lost(starter, address, record);
          if (yield* onlyWaits(one)) return yield* failure("SUBAGENT_NOT_STOPPABLE", NO_TURN);
          yield* one.session.stop();
        }).pipe(
          Effect.mapError((error) =>
            error._tag === "SUBAGENT_NOT_STOPPABLE"
              ? error
              : failure("SUBAGENT_NOT_STOPPABLE", "This subagent can't be stopped", {
                  detail: { report: failureAccount(error) },
                }),
          ),
        ),
    };
  };

  const start = Effect.fn("Helpers.start")(function* (
    starter: Starter,
    request: {
      input: unknown;
      record: Effect.Effect<string>;
      helper?: string;
      on?: { readonly id: string; readonly name: string; readonly device: string };
    },
  ): Effect.fn.Return<
    SubagentResult,
    | SubagentInputInvalid
    | SubagentEngineUnavailable
    | SubagentNotWorking
    | SubagentAccessRefused
    | SubagentChoiceRefused
    | SubagentUnknown
    | SubagentNoWorktree
    | CodedFailure
    | ConversationError
    | OptionsReadFailure
  > {
    const parsed = startInputOf(request.input);
    if (Result.isFailure(parsed)) return yield* parsed.failure;
    const input = parsed.success;
    if ((request.on || input.isolation === "worktree") && (yield* readsOnly(starter)))
      return yield* new SubagentInputInvalid({
        words: "You are read-only, so your subagents work here, in your folder",
        agentHint: "Leave on and isolation out.",
      });
    if (request.on) {
      // A tree another computer started here works on no third (one hop).
      if (!startsHere(starter))
        return yield* new SubagentInputInvalid({
          words: "A subagent another computer started works on no other computer",
          agentHint: "Leave on out: it starts here.",
        });
      // That computer would start it in a folder of the agent's choosing,
      // with that folder's own setup: a tree that starts without its folder's
      // starts nothing there.
      if ((yield* deps.parent(treeOf(starter))).untrustedFolder)
        return yield* new SubagentInputInvalid({
          words: "This agent's subagents work on this computer only",
          agentHint: "Leave on out: it starts here, in your folder.",
        });
      // Its worktree would start from a commit that computer may not have.
      if (input.isolation === "worktree")
        return yield* new SubagentInputInvalid({
          words: "A subagent on another computer has no worktree of its own",
          agentHint: "Leave isolation out, or leave on out.",
        });
      const from = yield* reach(starter);
      if ((yield* from.session.view).stopping)
        return yield* new SubagentNotWorking({ words: "The subagent was stopped" });
      return yield* calls
        .start(starter, from, input, request.on, request.record)
        .pipe(Effect.catch((error) => Effect.succeed(failedWith(error))));
    }
    if (input.folder !== undefined)
      return yield* new SubagentInputInvalid({
        words: "folder goes with on",
        agentHint: "Here a subagent works in this conversation's folder: leave folder out.",
      });
    const { engine } = input;
    const { title } = engineSpec(engine);
    const of = deps.engine(engine);
    if (!of.installed())
      return yield* new SubagentEngineUnavailable({
        words: `${title} isn't set up in Matter`,
        hint: `The person sets ${title} up in Settings → Providers.`,
      });
    const from = yield* reach(starter);
    // A turn that Stop reached, running or on its way, starts none.
    if ((yield* from.session.view).stopping)
      return yield* new SubagentNotWorking({ words: "The subagent was stopped" });
    // Never broader than who started it: its tree's mode, and its starter's own.
    const bound = yield* startBound(starter, engine);
    const asked = input.access && askedMode(engine, input.access);
    if (input.access && asked && !allowsNoMore(engine, asked, bound))
      return yield* new SubagentAccessRefused({
        asked: input.access,
        bound: accessName(engine, bound),
      });
    const offered = yield* of.options(input.choices?.[MODEL_OPTION]);
    if (offered) yield* refusedChoice(engine, offered, input.choices ?? {});
    const choices = yield* deps.starting(engine, input.choices ?? {});
    const address: HelperConversation = {
      kind: "helper",
      parent: treeOf(starter),
      helper: request.helper ?? randomBytes(16).toString("hex"),
    };
    const inherited =
      starter.kind === "helper" ? heldOf(starter.parent, starter.helper)?.record.copy : undefined;
    // Planned last: nothing after it refuses the start but a failed write.
    const plan =
      input.isolation === "worktree"
        ? yield* planned(address, input.description, inherited?.id)
        : undefined;
    const copy = plan ? { id: plan.copy, folder: plan.folder, label: plan.label } : inherited;
    // A helper's helper keeps the most it may run in from its start: what
    // it asked, else its bound then, never more than its starter's.
    const access =
      input.access ?? (starter.kind === "helper" ? accessOf(engine, bound) : undefined);
    // Its row's place, found once it is admitted: none for a start refused.
    const record: HelperRecord = {
      call: yield* request.record,
      description: input.description,
      ...(access ? { access } : {}),
      ...(starter.kind === "helper" ? { startedBy: starter.helper } : {}),
      ...(copy ? { copy } : {}),
    };
    const mode = modeFor(engine, record, yield* boundNow(address.parent, engine));
    const row: HelperRow = {
      helper: address.helper,
      description: input.description,
      runs: {
        engine,
        access: accessWords(engine, mode),
        ...(copy ? { copy: copy.label } : {}),
      },
      state: "running",
    };
    // Its row first: files with no row would be reached by nothing.
    if (!(yield* from.session.helperRow(record.call, row)))
      return yield* new SubagentUnknown({ words: `${title} subagent didn't start` });
    yield* deps.create(address, record, engine, { mode, choices }).pipe(
      Effect.tapError((error) =>
        from.session.helperRow(record.call, {
          ...row,
          state: "failed",
          summary: failureAccount(error),
        }),
      ),
    );
    const one = yield* hold(address);
    if (!one) return yield* new SubagentUnknown({ words: `${title} subagent didn't start` });
    one.row = row;
    yield* give(one, from, input.prompt);
    // Names the effective starting choices.
    const fresh = offered?.map((option) => ({ ...option, current: DEFAULT_CHOICE }));
    const on = runsOn(engine, chosenOf(fresh, choices));
    const unnamed =
      (choices[MODEL_OPTION] ?? DEFAULT_CHOICE) === DEFAULT_CHOICE
        ? `${title}'s default`
        : "the person's last";
    const started = startedText(
      input.description,
      engine,
      [
        on.model,
        on.effort && `${on.effort} effort`,
        accessWords(engine, mode),
        networkWords(engine, mode),
      ],
      input.choices?.[MODEL_OPTION] === undefined ? unnamed : undefined,
    );
    return { text: [started, plan?.told].filter(Boolean).join("\n\n"), failed: false };
  });

  /** A new helper's worktree, from the copy its starter works in (`from`),
   * as the quark of its tree's agent plans it. */
  const planned = Effect.fn("Helpers.planned")(function* (
    { parent, helper }: HelperConversation,
    name: string,
    from: string | undefined,
  ) {
    if (parent.kind !== "quark") return yield* new SubagentNoWorktree();
    return yield* deps.plan(parent, {
      helper,
      ...(from === undefined ? {} : { starter: from }),
      name,
    });
  });

  /** A message from any agent of a tree to a helper in it, by its ID, named
   * as that agent's. Its ends still go
   * to its starter. Held to the helper's own bound as any message is
   * (`SessionMessages.arrive`, then its next turn's `beforeTurn`):
   * into its running turn where its engine steers and its bound allows, else
   * its next turn. It carries no choices: those are the person's to change. */
  const send = Effect.fn("Helpers.send")(function* (
    starter: Starter,
    input: unknown,
  ): Effect.fn.Return<SubagentResult, SubagentInputInvalid | SubagentUnknown | ConversationError> {
    const parsed = Schema.decodeUnknownResult(sendSubagentInput)(input, STRICT);
    if (Result.isFailure(parsed))
      return yield* new SubagentInputInvalid({
        words: problemText(parsed.failure),
        agentHint: "Call it again with the input its schema describes.",
      });
    const { subagent, message } = parsed.success;
    const one = yield* inTree(starter, subagent);
    yield* wider(starter, one);
    if (isFar(one))
      return yield* calls
        .send(one, message)
        .pipe(Effect.catch((error) => Effect.succeed(failedWith(error))));
    yield* give(one, yield* reach(starter), message);
    // Its reply is its starter's, whoever sent the message.
    const reply = startedBy(one, starter)
      ? "its report comes as a message from Matter"
      : "its reply goes to the agent that started it";
    return { text: `Sent to "${one.record.description}": ${reply}.`, failed: false };
  });

  /** Work from its starter's agent: a message to the helper, drawn as that
   * agent's, its words the task alone. It goes in the background: its
   * engine may take its time to open, and a helper's work is a use of its
   * engine, so what that needs before its first use downloads. */
  const give = (one: Held, from: HelperParent, prompt: string) =>
    spawn(
      one.session
        .fromMatter({
          kind: "matter",
          id: randomUUID(),
          text: prompt,
          writer: from.stamp,
        })
        .pipe(Effect.andThen(one.session.use(usedFor("helper")))),
    ).pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (one.row) one.row = { ...one.row, state: "running" };
        }),
      ),
    );

  /** Whether it only waits on what it started: nothing of its own runs or
   * is queued, so a stop ends nothing, as its starter's there ends nothing. */
  const onlyWaits = (one: Held) =>
    Effect.map(
      one.session.view,
      (view) => startedWorks(view) && !view.running && view.queued.length === 0,
    );

  const stop = Effect.fn("Helpers.stop")(function* (starter: Starter, input: unknown) {
    const { subagent } = yield* Schema.decodeUnknownEffect(stopSubagentInput)(input, STRICT);
    const one = yield* inTree(starter, subagent);
    // Its starter's and its tree's own agent's to stop.
    if (isFar(one))
      return starter.kind === "helper" && !sameConversation(one.starter, starter)
        ? failedWith(new SubagentNotYours({}))
        : yield* calls.stop(one);
    if (starter.kind === "helper" && !startedBy(one, starter))
      return failedWith(new SubagentNotYours({}));
    if (yield* onlyWaits(one)) return failedWith(new SubagentNotWorking({ words: NO_TURN }));
    if (one.row?.state !== "running")
      return failedWith(
        new SubagentNotWorking({
          words: "That subagent isn't working",
          agentHint: "Its answer may be on its way as a message.",
        }),
      );
    one.agentStopped = true;
    yield* one.session.stop().pipe(Effect.catch((error) => logged("A helper didn't stop", error)));
    return { text: `Subagent "${one.record.description}" stopped.`, failed: false };
  });

  /** A helper of a tree as its starter's journal keeps its row, and itself
   * where it is held already. */
  interface Known {
    readonly row: HelperRow & { readonly helper: string };
    readonly one: Held | undefined;
    /** The helper whose journal keeps its row: its starter; none for the tree's agent. */
    readonly by: string | undefined;
    /** Where it works when that is another computer, and its row's record. */
    readonly far?: FarRow;
  }

  /** Every helper of `tree`, by the rows its starters' journals keep, from
   * its own conversation's down: what an agent of the tree may name. Nothing
   * is opened for it: a helper not held is read from its journal alone. */
  const knownIn = Effect.fn("Helpers.knownIn")(function* (tree: HelperTree) {
    type Journal = { entries: readonly Entry[]; by: string | undefined };
    const found: Known[] = [];
    let journals: Journal[] = [
      { entries: yield* (yield* deps.parent(tree)).session.transcript(), by: undefined },
    ];
    while (journals.length > 0) {
      const next: Journal[] = [];
      for (const { entries, by } of journals)
        for (const entry of entries) {
          const row = entry.kind === "tool" ? rowFromRecord(entry) : undefined;
          if (row && typeof row.helper === "object") {
            const far = row.helper;
            // Only a tree here starts one elsewhere (one hop).
            const here = tree;
            if (here.kind === "computer") continue;
            if (found.some((each) => each.row.helper === far.helper)) continue;
            const starter: ElsewhereStarter = by
              ? { kind: "helper", parent: here, helper: by }
              : here;
            found.push({
              row: { ...row, helper: far.helper },
              one: undefined,
              by,
              far: { far, call: entry.id, starter },
            });
            continue;
          }
          const helper = helperHere(row?.helper);
          if (!row || !helper || found.some((each) => each.row.helper === helper)) continue;
          const one = heldOf(tree, helper);
          found.push({ row: { ...row, helper }, one, by });
          next.push({
            entries: one
              ? yield* one.session.transcript()
              : yield* deps.journal({ kind: "helper", parent: tree, helper }),
            by: helper,
          });
        }
      journals = next;
    }
    return found;
  });

  /** How a helper is named to an agent of its tree: by its name, with its
   * ID where another shares the name, "you" where it is the reader, and
   * `more` (its state). */
  const nameIn = (known: readonly Known[], starter: Starter, row: HelperRow, more?: string) => {
    const shared = known.filter((each) => each.row.description === row.description).length > 1;
    const you = starter.kind === "helper" && starter.helper === row.helper;
    const far = known.find((each) => each.row.helper === row.helper)?.far;
    const notes = [
      shared && `ID ${row.helper}`,
      you && "you",
      far && `on ${far.far.on.name}`,
      more,
    ].filter(Boolean);
    return `"${row.description}"${notes.length ? ` (${notes.join(", ")})` : ""}`;
  };

  /** The helper of `starter`'s tree whose ID is `name`, or, where none has
   * that ID, the one it names: an exact ID always wins, so a name never
   * misroutes it. Held from here, it alone, when `ours` says it is the
   * caller's to reach; refused coded otherwise, saying who is there. */
  const reached = Effect.fn("Helpers.reached")(function* (
    known: readonly Known[],
    starter: Starter,
    name: string,
    ours: (one: Held) => boolean,
    whose: "here" | "of yours",
  ) {
    const tree = treeOf(starter);
    const byId = known.filter((each) => each.row.helper === name);
    const found = byId.length > 0 ? byId : known.filter((each) => each.row.description === name);
    if (found.length > 1)
      return yield* new SubagentNameShared({
        called: name,
        which: found.map((each) => `${each.row.helper} (${each.row.state})`).join(", "),
      });
    const [chosen] = found;
    const mineToo = chosen?.by === (starter.kind === "helper" ? starter.helper : undefined);
    if (chosen?.far && (whose === "here" || mineToo)) return chosen.far;
    const one =
      chosen &&
      !chosen.far &&
      (yield* hold({ kind: "helper", parent: tree, helper: chosen.row.helper }).pipe(
        Effect.orElseSucceed(() => undefined),
      ));
    if (one && ours(one)) return one;
    // Whose each is, its row's record says: none is opened to tell.
    const theirs = known.filter(
      (each) =>
        whose === "here" || each.by === (starter.kind === "helper" ? starter.helper : undefined),
    );
    return yield* new SubagentUnknown({
      words: `Matter has no subagent "${name}" ${whose}`,
      agentHint: theirs.length
        ? `${whose === "here" ? "Here" : "Yours"}: ${theirs.map((each) => nameIn(known, starter, each.row, each.row.state)).join(", ")}.`
        : `Start one with ${MATTER_TOOLS.subagentStart}.`,
    });
  });
  /** `starter`'s own helpers `names`: its waits are its alone. */
  const mine = Effect.fn("Helpers.mine")(function* (starter: Starter, names: readonly string[]) {
    const known = yield* knownIn(treeOf(starter));
    return yield* Effect.forEach(names, (name) =>
      reached(known, starter, name, (one) => startedBy(one, starter), "of yours"),
    );
  });
  /** Any helper `name` of `starter`'s tree: every agent of it reads and sends. */
  const inTree = (starter: Starter, name: string) =>
    Effect.flatMap(knownIn(treeOf(starter)), (known) =>
      reached(known, starter, name, () => true, "here"),
    );

  /** How `one` stands now, read from its own conversation. */
  const liveOf = Effect.fn("Helpers.liveOf")(function* (one: Held) {
    const view = yield* one.session.view;
    const entries = yield* one.session.transcript();
    const { description } = one.record;
    const row = rowOf(
      { helper: one.address.helper, description, resumed: one.resumed },
      view,
      entries,
    );
    return { view, entries, row };
  });

  /** The helpers of `starter`'s tree as an agent of it reads them, each a
   * line, as its row says it: its name, engine, what it runs on and its
   * state, and what it asks the person where it is held. Nothing is opened. */
  const listed = Effect.fn("Helpers.listed")(function* (starter: Starter) {
    const known = yield* knownIn(treeOf(starter));
    if (known.length === 0)
      return `No subagents here: start one with ${MATTER_TOOLS.subagentStart}.`;
    const lines = yield* Effect.forEach(known, ({ row, one }) =>
      one
        ? Effect.gen(function* () {
            const { view, entries, row: live } = yield* liveOf(one);
            return headOf(
              nameIn(known, starter, row),
              live,
              waitsOf(view),
              activeTurnStartedAt(view, entries),
            );
          })
        : Effect.succeed(headOf(nameIn(known, starter, row), row)),
    );
    const send = `Message one with ${MATTER_TOOLS.subagentSend}: subagent is its name, or its ID where one is shown.`;
    return [...lines, send].join("\n");
  });

  /** A helper of `starter`'s tree as its agent reads it (`readingOf`). */
  const read = Effect.fn("Helpers.read")(function* (starter: Starter, input: unknown) {
    const { subagent, before } = yield* Schema.decodeUnknownEffect(readSubagentInput)(
      input,
      STRICT,
    );
    if (subagent === undefined) return { text: yield* listed(starter), failed: false };
    const one = yield* inTree(starter, subagent);
    if (isFar(one))
      return yield* calls.reach(one, MATTER_TOOLS.subagentRead, {
        subagent: one.far.helper,
        ...(before === undefined ? {} : { before }),
      });
    const reading = readingOf(
      { helper: one.address.helper, description: one.record.description, resumed: one.resumed },
      yield* one.session.view,
      yield* one.session.transcript(),
      before,
    );
    if (!reading)
      return yield* new SubagentInputInvalid({
        words: "No such earlier line",
        agentHint: "Read it again without before.",
      });
    return {
      text: `${reading.text}\n\nMessage it with ${sendWith(one.record.description)}.`,
      failed: false,
    };
  });

  const answer = Effect.fn("Helpers.answer")(function* (
    starter: Starter,
    starterEngine: EngineId,
    input: unknown,
  ) {
    const parsed = Schema.decodeUnknownResult(answerSubagentInput)(input, STRICT);
    if (Result.isFailure(parsed))
      return failedWith(new SubagentAnswerInvalid({ expected: "{ question, answers }" }));
    const { question, answers } = parsed.success;
    for (const one of childrenOf(treeOf(starter))) {
      if (!startedBy(one, starter)) continue;
      const view = yield* one.session.view;
      const asked = view.questions.find((each) => each.id === question);
      if (!asked) continue;
      const done = yield* one.session.answerQuestion(question, answers, starterEngine).pipe(
        Effect.as(undefined),
        Effect.catch((error) =>
          Effect.succeed(
            error._tag === "INVALID_INPUT"
              ? new SubagentAnswerInvalid({ expected: json(asked.fields) })
              : new SubagentQuestionGone({}),
          ),
        ),
      );
      return done ? failedWith(done) : { text: "Answered the subagent's question.", failed: false };
    }
    // One of a helper's on another computer, answered there.
    return (
      (startsHere(starter) ? yield* calls.answer(starter, question, parsed.success) : undefined) ??
      failedWith(new SubagentQuestionGone({}))
    );
  });

  /** A wait of the starter's agent: answered by the first end or question of
   * the helpers it names (else each it started), with what that message
   * would have said, or once the time is up; at once when none is at work,
   * as soon as none is, and once the person writes to its agent.
   * It awaits what sends the message: no timer reads them again. */
  const wait = Effect.fn("Helpers.wait")(function* (starter: Starter, input: unknown) {
    const parsed = Schema.decodeUnknownResult(waitSubagentInput)(input, STRICT);
    if (Result.isFailure(parsed))
      return yield* new SubagentInputInvalid({
        words: problemText(parsed.failure),
        agentHint: "Call it again with the input its schema describes.",
      });
    const { subagents, seconds = SUBAGENT_WAIT_MAX_S } = parsed.success;
    const from = yield* reach(starter);
    const named = subagents && (yield* mine(starter, subagents));
    const ids =
      named && new Set(named.map((one) => (isFar(one) ? one.far.helper : one.address.helper)));
    const done = yield* Deferred.make<{ words: string; stopped?: true; carried?: string }>();
    // Waiting before it looks: an end between the two comes to it.
    const waiter: Waiter = {
      starter,
      ids,
      session: from.session,
      turn: yield* from.session.turnNow(),
      done,
    };
    return yield* Effect.gen(function* () {
      waiters.add(waiter);
      yield* from.session.helperWait(waiter.turn, true);
      // It took nothing, unless an end took it meanwhile.
      if ((yield* atWorkCount(starter, from, ids)) === 0 && waiters.delete(waiter))
        return { text: NONE_AT_WORK, failed: false };
      // Called with a message of the person's unread, as after another call of its step.
      if ((yield* from.session.view).sendNow?.length) yield* personWrote(starter);
      const timed = yield* Deferred.await(done).pipe(
        Effect.timeoutOption(Duration.seconds(seconds)),
      );
      // Its time is up: it is its own once it takes itself out of the set;
      // else an end took it meanwhile, and its words are the answer.
      const got =
        Option.isSome(timed) || waiters.delete(waiter)
          ? timed
          : Option.some(yield* Deferred.await(done));
      // Read live: an end wakes a wait before its row says it ended.
      const rows = yield* Effect.forEach(yield* atWorkOf(starter, from, ids), (one) =>
        Effect.map(liveOf(one), (live) => ({ one, ...live })),
      );
      const still = rows.filter(({ row }) => row.state === "running");
      const far = yield* farAtWork(from, ids);
      const farLines = far.map(
        ({ row, on }) => `${headOf(`"${row.description}" (on ${on})`, row)}`,
      );
      const lines = still.map(({ one, view, entries, row }) =>
        headOf(
          `"${one.record.description}"`,
          row,
          waitsOf(view),
          activeTurnStartedAt(view, entries),
        ),
      );
      if (Option.isSome(got) && got.value.stopped) return { text: got.value.words, failed: false };
      const head = Option.isSome(got) ? [got.value.words] : [`No answer within ${seconds} s.`];
      const count = still.length + far.length;
      const next = count
        ? [`${count} still at work: wait again with ${MATTER_TOOLS.subagentWait}.`]
        : [];
      return { text: [...head, ...lines, ...farLines, ...next].join("\n\n"), failed: false };
    }).pipe(
      // Ended once it had a report's words, it never answers with them: the
      // report goes as a message after all.
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          if (!(yield* Deferred.isDone(done))) return;
          const { carried } = yield* Deferred.await(done);
          if (carried !== undefined)
            yield* from.session
              .uncarried(carried)
              .pipe(Effect.catch((error) => logged("A report its wait lost wasn't told", error)));
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          waiters.delete(waiter);
          // Its turn waits until its last wait ends.
          return [...waiters].some(
            (each) => each.session === from.session && each.turn === waiter.turn,
          )
            ? Effect.void
            : from.session.helperWait(waiter.turn, false);
        }),
      ),
    );
  });

  /** The helpers of `starter`'s at work now, as its rows say (a helper whose
   * own helpers work is at work): those of `ids`, else each it started. */
  const atWorkOf = Effect.fn("Helpers.atWorkOf")(function* (
    starter: Starter,
    from: Pick<HelperParent, "session">,
    ids: ReadonlySet<string> | undefined,
  ) {
    const working = new Set(
      helpersIn(yield* from.session.transcript(), "running").map(({ helper }) => helper),
    );
    const found: Held[] = [];
    for (const id of working) {
      if (ids && !ids.has(id)) continue;
      const one = yield* hold({ kind: "helper", parent: treeOf(starter), helper: id }).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (one && startedBy(one, starter)) found.push(one);
    }
    return found;
  });

  /** The helpers of `starter`'s at work on other computers, as its rows
   * say: those of `ids`, else each it started. */
  const farAtWork = Effect.fn("Helpers.farAtWork")(function* (
    from: Pick<HelperParent, "session">,
    ids: ReadonlySet<string> | undefined,
  ) {
    const found: { row: HelperRow; on: string }[] = [];
    for (const entry of yield* from.session.transcript()) {
      const row = entry.kind === "tool" ? rowFromRecord(entry) : undefined;
      if (!row || typeof row.helper !== "object" || row.state !== "running") continue;
      if (ids && !ids.has(row.helper.helper)) continue;
      found.push({ row, on: row.helper.on.name });
    }
    return found;
  });
  const atWorkCount = (
    starter: Starter,
    from: Pick<HelperParent, "session">,
    ids: ReadonlySet<string> | undefined,
  ) =>
    Effect.map(
      Effect.all([atWorkOf(starter, from, ids), farAtWork(from, ids)]),
      ([here, far]) => here.length + far.length,
    );

  const starterKey = (starter: Starter): string =>
    starter.kind === "computer" ? `computer:${starter.device}:${starter.tree}` : targetKey(starter);
  const resumedStarters = new Map<
    string,
    { tree: HelperTree; done: Deferred.Deferred<readonly string[]> }
  >();
  /** A starter opened: each of its helpers its rows say still work is opened
   * again, its cut-off work carried on as any conversation's is, and its row
   * read once from its own conversation. Idempotent per starter life; returns
   * the names of helpers that are actually resuming. */
  const resume: (starter: Starter, entries: readonly Entry[]) => Effect.Effect<readonly string[]> =
    Effect.fn("Helpers.resume")(function* (starter: Starter, entries: readonly Entry[]) {
      const key = starterKey(starter);
      const existing = resumedStarters.get(key);
      if (existing) return yield* Deferred.await(existing.done);
      const targets = helpersIn(entries, "running");
      if (targets.length === 0) return [];
      const done = Deferred.makeUnsafe<readonly string[]>();
      resumedStarters.set(key, { tree: treeOf(starter), done });
      const names = yield* Effect.forEach(
        targets,
        ({ entry, helper }) =>
          Effect.gen(function* () {
            const address: HelperConversation = { kind: "helper", parent: treeOf(starter), helper };
            const opened = yield* hold(address).pipe(Effect.result);
            if (Result.isFailure(opened)) {
              yield* lost(starter, address, entry.id, failureAccount(opened.failure));
              return undefined;
            }
            const one = opened.success;
            if (!one) {
              yield* lost(starter, address, entry.id);
              return undefined;
            }
            one.row = rowFromRecord(entry);
            yield* one.session.continueCutOff();
            one.resumed = true;
            yield* sync(one);
            const view = yield* one.session.view;
            return view.running || view.queued.length > 0
              ? (entry.subagent?.description ?? entry.title ?? helper)
              : undefined;
          }).pipe(Effect.catchCause(() => Effect.succeed(undefined))),
        { concurrency: 4 },
      ).pipe(
        Effect.map((list) => list.filter((name): name is string => name !== undefined)),
        Effect.tap((list) => Deferred.succeed(done, list)),
        Effect.onInterrupt(() => Deferred.succeed(done, [])),
      );
      return names;
    });

  /** The person pressed Continue on a held parent turn: also resume any of its
   * cut-off helpers that are still held waiting for Continue, returning the
   * names of helpers that are now running or have released work. */
  const continueHeld: (
    starter: Starter,
    entries: readonly Entry[],
  ) => Effect.Effect<readonly string[]> = Effect.fn("Helpers.continueHeld")(function* (
    starter: Starter,
    entries: readonly Entry[],
  ) {
    const targets = helpersIn(entries, "running", "stopped");
    if (targets.length === 0) return [];
    const now = yield* Clock.currentTimeMillis;
    const names = yield* Effect.forEach(
      targets,
      ({ entry, helper }) =>
        Effect.gen(function* () {
          const address: HelperConversation = { kind: "helper", parent: treeOf(starter), helper };
          const opened = yield* hold(address).pipe(Effect.result);
          if (Result.isFailure(opened) || !opened.success) return undefined;
          const one = opened.success;
          const helperEntries = yield* one.session.transcript();
          const beforeView = yield* one.session.view;
          // Only resume helpers whose last turn is actually an uncontinued cut-off.
          const found = cutOffTurn(helperEntries, beforeView.queued.length, now, "ask");
          if (found?.kind !== "held") return undefined;
          one.row = rowFromRecord(entry);
          yield* one.session.continueTurn(found.turn);
          one.resumed = true;
          yield* sync(one);
          const view = yield* one.session.view;
          return view.running || (view.queued.length > 0 && !view.cutOffHeld)
            ? (entry.subagent?.description ?? entry.title ?? helper)
            : undefined;
        }).pipe(Effect.catchCause(() => Effect.succeed(undefined))),
      { concurrency: 4 },
    );
    return names.filter((name): name is string => name !== undefined);
  });

  /** A helper whose conversation can't be opened (its files are gone, or
   * can't be read): its row ends Failed with why, and its starter's agent
   * hears so, once. */
  const lost = Effect.fn("Helpers.lost")(function* (
    starter: Starter,
    helper: HelperConversation,
    record: string,
    why = "Its conversation is gone from Matter's home",
  ) {
    const from = yield* reach(starter);
    const saved = (yield* from.session.transcript()).find((entry) => entry.id === record);
    const row = saved?.kind === "tool" ? rowFromRecord(saved) : undefined;
    if (!row) return;
    yield* from.session.helperRow(record, { ...row, state: "failed", summary: why });
    const gone = new SubagentUnknown({
      words: why,
      agentHint: "Start a new one without `subagent`.",
    });
    yield* toStarter(
      from.session,
      {
        kind: "matter",
        id: `helper:${helper.helper}:lost`,
        text: `The subagent "${row.description}" failed`,
        data: failedWith(gone).text,
        report: record,
      },
      { kind: "ended", state: "failed", reason: why },
    );
  });

  /** A tree's conversation closes (its quark turned off, updated or
   * removed): each wait in the tree answers that it stopped, so the close
   * waits for none of them. */
  const endWaits = (tree: HelperTree, why: string) =>
    Effect.forEach(
      [...waiters],
      (waiter) =>
        sameTree(treeOf(waiter.starter), tree) && waiters.delete(waiter)
          ? Deferred.succeed(waiter.done, { words: `Stopped waiting: ${why}.`, stopped: true })
          : Effect.void,
      { discard: true },
    );

  /** A helper's conversation closed with its tree's: it is opened again
   * when something reaches it. */
  const released = (helper: HelperConversation) => {
    held.delete(keyOf(helper));
    resumedStarters.delete(starterKey(helper));
  };

  /** The most a helper `starter` starts on another computer may run in now,
   * as an access: its tree's bound carried from its own engine, narrowed to
   * what its start asked for. */
  const farBound = (starter: ElsewhereStarter, asked: HelperAccess | undefined) =>
    Effect.gen(function* () {
      const from = yield* reach(starter);
      const engine = (yield* from.session.view).engine;
      const tree = accessOf(engine, yield* startBound(starter, engine));
      return asked && narrower(asked, tree) ? asked : tree;
    }).pipe(Effect.orElseSucceed((): HelperAccess => "read"));
  const elsewhereDeps: ElsewhereDeps = {
    ...deps.elsewhere,
    reach,
    bound: farBound,
    handOff: handOffFar,
    noneLeft,
    log: deps.log,
  };
  const elsewhere = yield* makeHelpersElsewhere(elsewhereDeps);
  const calls = makeElsewhereCalls(elsewhere, elsewhereDeps);

  return {
    forStarter,
    bound,
    beforeTurn,
    chosenMode,
    heard,
    resume,
    continueHeld,
    released,
    endWaits: (tree: HelperTree, reason: string) =>
      Effect.sync(() => {
        for (const [key, entry] of resumedStarters)
          if (sameTree(entry.tree, tree)) resumedStarters.delete(key);
      }).pipe(Effect.andThen(endWaits(tree, reason))),
    /** Matter started: the helpers on other computers are followed again. */
    beginElsewhere: elsewhere.begin,
    /** A tree's conversation closed: its helpers on other computers stop
     * with it, unless Matter is quitting (`HelpersElsewhere.treeClosed`). */
    treeClosed: elsewhere.treeClosed,
    /** What the person did to a computer, for the helpers there (`ElsewhereCalls.act`). */
    computerAct: calls.act,
  };
});
export type Helpers = Effect.Success<ReturnType<typeof makeHelpers>>;

/** The calls among `entries` that hold a helper on this computer, in one of `states`. */
function helpersIn(entries: readonly Entry[], ...states: ("running" | "stopped")[]) {
  return entries.flatMap((entry) => {
    if (entry.kind !== "tool") return [];
    const helper = helperHere(entry.subagent?.helper);
    return helper && states.some((state) => state === entry.subagent?.state)
      ? [{ entry, helper }]
      : [];
  });
}

/** `mode` on `engine` as the access a helper's record keeps: read where
 * it names none of them. */
function accessOf(engine: EngineId, mode: string): HelperAccess {
  const name = accessName(engine, mode);
  return HELPER_ACCESS.find((each) => each === name) ?? "read";
}
