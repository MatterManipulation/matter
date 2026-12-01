import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type {
  Bound,
  ComputerHelpersAnswer,
  FollowedHelper,
  HelperOrigin,
  HelperStanding,
  HelperTold,
} from "../contract/computer-agents.ts";
import { HELPER_GONE, MESSAGE_MAX, TOLD_MAX } from "../contract/computer-agents.ts";
import type { HomeFiles } from "../home/home-files.ts";
import {
  devicesTrees,
  linkedDevices,
  loadTree,
  removeTree,
  saveTree,
  type TreeRecord,
} from "../home/linked-trees.ts";
import type { Entry, MessageDraft } from "../home/transcript.ts";
import { SUBAGENT_LINE_LIMIT } from "../home/transcript-schema.ts";
import type { ComputerTree, HelperConversation } from "../sdk/conversations.ts";
import { failureAccount } from "../sdk/errors.ts";
import { OwnConversationGone } from "./conversation-failures.ts";
import type { MatterSnapshot } from "./conversation-news.ts";
import type { EngineId } from "./engines.ts";
import { readingOf } from "./helper-rows.ts";
import type { HelperParent, Helpers, ParentSession, Told } from "./helpers.ts";
import { narrower } from "./helpers-elsewhere.ts";
import type { TreeAsk } from "./protocol.ts";
import {
  SubagentClosedHere,
  SubagentFolderMissing,
  SubagentNotKept,
  SubagentUnknown,
} from "./subagent-failures.ts";
import {
  askedMode,
  failedWith,
  readSubagentInput,
  type SubagentResult,
  startInputOf,
} from "./subagents.ts";
import type { HelperRow } from "./turns.ts";
import type { HelperAsksView } from "./view.ts";
import { makePlaces, sessionShown } from "./view.ts";

/**
 * Trees of helpers other computers' agents start here (X starts, this
 * computer, Y, runs): one tree per helper X starts, known by X's own ID for
 * it, its root. The tree's own agent is on X: nothing here holds a
 * conversation or a journal for it. What Helpers would tell that agent (the
 * root's ends, its questions) is kept in the tree's record until X takes
 * it, read by X's follow (`changes`); what its helpers ask the person waits
 * here, among this computer's waiting items. Nothing in one tree reaches
 * another: each is its own `HelperTree`.
 */

/** How many trees each computer keeps once X has taken their end, the
 * oldest going first. One X hasn't taken stays. */
export const SETTLED_KEPT = 50;

/** A tree's root, the helper X started. */
export const rootOf = (tree: ComputerTree): HelperConversation => ({
  kind: "helper",
  parent: tree,
  helper: tree.tree,
});

const keyOf = (tree: ComputerTree) => `${tree.device}/${tree.tree}`;

/** A standing's ID: the same while what it says is, from that alone. */
const standingId = (standing: Omit<HelperStanding, "id">) =>
  createHash("sha256").update(JSON.stringify(standing)).digest("hex").slice(0, 32);

/** `text` within `MESSAGE_MAX` code points, said where it was cut. */
const within = (text: string): string => {
  const points = [...text];
  if (points.length <= MESSAGE_MAX) return text;
  const note = "\n\n(Cut here: read the rest with matter_subagent_read.)";
  return points.slice(0, MESSAGE_MAX - note.length).join("") + note;
};

/** One tree as it is held now: its record, its start's answer once that
 * is decided (none while Helpers decides it: nothing but its own start
 * reaches it then, and nothing of it is kept), its root's row as last
 * written, and what each of its helpers asks the person. */
interface Tree {
  readonly address: ComputerTree;
  record: Omit<TreeRecord, "answer">;
  answer: SubagentResult | undefined;
  readonly asks: Map<string, HelperAsksView>;
}

/** What waits on the person or works here for another computer: one row of
 * this computer's mark menu, and its asks among the waiting items. */
export interface LinkedView {
  readonly helper: HelperConversation;
  /** The device its computer is here, as Remote access names it. */
  readonly from: string;
  readonly description: string;
  readonly engine: EngineId;
  readonly asks: readonly HelperAsksView[];
  /** Where it stands, as a local helper's row says it: waiting on the
   * person (an approval, or a question), or working, and since when. */
  readonly standing: { readonly state: "approval" | "input" | "working"; readonly since: number };
}

export interface LinkedTreesDeps {
  readonly home: string;
  /** Effects on the home's files, in its lane. */
  readonly inHome: <A, E>(work: Effect.Effect<A, E, HomeFiles>) => Effect.Effect<A, E>;
  readonly helpers: () => Helpers;
  /** A helper's journal as it was last written, its record's words and the
   * engine it last ran on, read without opening it; none without its files. */
  readonly kept: (
    helper: HelperConversation,
  ) => Effect.Effect<
    { entries: readonly Entry[]; description: string; engine?: EngineId } | undefined
  >;
  /** A tree closes: its waits end and its helpers' conversations close, their
   * files kept; the helpers it closed. */
  readonly close: (
    tree: ComputerTree,
    reason: string,
  ) => Effect.Effect<readonly HelperConversation[]>;
  /** What another computer follows here changed for `device`. */
  readonly changed: (device: string) => void;
  /** What waits or works here for another computer changed. */
  readonly shown: () => void;
  readonly log: (text: string) => void;
}

export const makeLinkedTrees = Effect.fn("LinkedTrees.make")(function* (deps: LinkedTreesDeps) {
  const trees = new Map<string, Tree>();
  /** The devices paired here, as main said at the start and as starts and
   * Unpairs have changed them since; none until main has said. */
  let paired: Set<string> | undefined;
  /** One change of the trees' records at a time. */
  const lane = yield* Semaphore.make(1);

  const keep = (tree: Tree) => {
    const { answer } = tree;
    if (!answer) return Effect.void;
    return deps
      .inHome(saveTree(deps.home, tree.address, { ...tree.record, answer }))
      .pipe(
        Effect.catch((error) =>
          Effect.sync(() => deps.log(`A linked tree wasn't kept: ${failureAccount(error)}`)),
        ),
      );
  };

  /** The tree, held from here; none without its record. One whose start is
   * still decided is its own start's alone (`decided`). */
  const held = Effect.fn("LinkedTrees.held")(function* (address: ComputerTree) {
    const known = trees.get(keyOf(address));
    if (known) return known;
    const record = yield* deps
      .inHome(loadTree(deps.home, address))
      .pipe(Effect.orElseSucceed(() => undefined));
    // Another read, or its start, may hold it by now: one copy, never two.
    const meanwhile = trees.get(keyOf(address));
    if (meanwhile || !record) return meanwhile;
    const { answer, ...kept } = record;
    const tree: Tree = {
      address,
      record: kept,
      answer,
      asks: new Map(),
    };
    trees.set(keyOf(address), tree);
    return tree;
  });

  /** The tree once its start is decided; none before, or without one. */
  const decided = (address: ComputerTree) =>
    Effect.map(held(address), (tree) => (tree?.answer ? tree : undefined));

  const told = (tree: Tree, change: HelperTold) =>
    Effect.gen(function* () {
      // Told once: the same message told again (a restart) is the same change.
      if (tree.record.told.some((each) => each.id === change.id)) return;
      if (tree.record.taken === change.id) return;
      // Helpers writes an ended row before it tells the end: only told, the
      // root settled, and X may let it go. One told while the row runs (a
      // run of its goes on) isn't the end that row comes to.
      const ended = change.kind === "ended" && tree.record.root?.state !== "running";
      tree.record = {
        ...tree.record,
        told: [...tree.record.told, change],
        ...(ended ? { endTold: true as const } : {}),
      };
      yield* keep(tree);
      deps.changed(tree.address.device);
    });

  /** A message Helpers tells the tree's own agent, as the change X takes:
   * what it is comes from Helpers (`Told`), an end's state from its own
   * turn's outcome, and its row's line from the message (`ended`). */
  const changeOf = (message: Extract<MessageDraft, { kind: "matter" }>, what: Told): HelperTold => {
    const said = {
      text: within(message.text),
      ...(message.data === undefined ? {} : { data: within(message.data) }),
    };
    if (what.kind === "question") return { id: message.id, kind: "question", message: said };
    return {
      id: message.id,
      kind: "ended",
      state: what.state,
      ...(what.waits ? { waits: what.waits } : {}),
      ...(what.at === undefined ? {} : { endedAt: what.at }),
      ...(message.ended?.line ? { line: message.ended.line } : {}),
      message: said,
    };
  };

  /** The tree's own agent, as its helpers reach it: on X, so it holds no
   * session here. Its row and messages go to the tree's record for X's
   * follow; what its helpers ask waits here. */
  const sessionOf = (tree: Tree): ParentSession => ({
    view: Effect.sync(() => ({
      engine: tree.record.engine,
      ...(tree.record.settled === undefined ? {} : { stopping: true as const }),
    })),
    transcript: () => Effect.sync(() => [rootEntry(tree)]),
    told: (message, what) => told(tree, changeOf(message, what)),
    // Working again meanwhile, its next end is still to be told.
    settled: Effect.suspend(() => {
      if (tree.record.endTold || tree.record.root?.state === "running") return Effect.void;
      tree.record = { ...tree.record, endTold: true };
      return Effect.andThen(
        keep(tree),
        Effect.sync(() => deps.changed(tree.address.device)),
      );
    }),
    // Helpers tells this starter only by what a message is (`told`).
    fromMatter: (message) =>
      Effect.sync(() => deps.log(`A linked tree was told a message of no kind: ${message.id}`)),
    carried: (message) =>
      Effect.sync(() => deps.log(`A linked tree was told a message of no kind: ${message.id}`)),
    uncarried: (id) =>
      Effect.sync(() => deps.log(`A linked tree was told a message of no kind: ${id}`)),
    helperBound: () => Effect.sync(() => askedMode(tree.record.engine, tree.record.bound)),
    helperRow: (record, row) =>
      Effect.gen(function* () {
        if (record !== tree.record.origin.call) return false;
        const { endTold: _told, ...rest } = tree.record;
        // Working again, its next end is still to be told.
        tree.record = {
          ...(row.state === "running" ? rest : tree.record),
          root: rootRecordOf(row),
        };
        yield* keep(tree);
        deps.changed(tree.address.device);
        deps.shown();
        return true;
      }),
    helperAsks: (helper, asks) =>
      Effect.sync(() => {
        if (asks) tree.asks.set(helper, asks);
        else tree.asks.delete(helper);
        deps.changed(tree.address.device);
        deps.shown();
      }),
    helperWait: () => Effect.void,
    turnNow: () => Effect.succeed(null),
  });

  /** The root's row as the tree's own agent's journal would keep it: its
   * one entry, which names the root to the tree's helper tools. */
  const rootEntry = (tree: Tree): Extract<Entry, { kind: "tool" }> => {
    const row = rowOf(tree);
    return {
      kind: "tool",
      id: tree.record.origin.call,
      at: 0,
      turn: null,
      title: row?.description ?? "Subagent",
      status: "completed",
      engine: tree.record.engine,
      subagent: {
        helper: tree.address.tree,
        ...(row ? { description: row.description } : {}),
        ...(row?.runs ? { runs: row.runs } : {}),
        state: row?.state ?? (tree.record.settled === undefined ? "running" : "stopped"),
      },
    };
  };

  /** The tree's own agent for Helpers (`HelpersDeps.parent`). */
  const parentOf = Effect.fn("LinkedTrees.parentOf")(function* (address: ComputerTree) {
    const tree = yield* held(address);
    if (!tree) return yield* new SubagentUnknown({ words: "That subagent's tree is gone" });
    return {
      session: sessionOf(tree),
      stamp: { kind: "computer", name: tree.record.name },
    } satisfies HelperParent;
  });

  /** The name the tree's computer's device had as it started it. */
  const nameOf = (address: ComputerTree) => Effect.map(held(address), (tree) => tree?.record.name);

  /** Where a tree's helpers work: the folder X asked, else where this
   * computer's Matter conversation works. */
  const folderOf = Effect.fn("LinkedTrees.folderOf")(function* (
    address: ComputerTree,
    otherwise: string,
  ) {
    const tree = yield* held(address);
    return tree?.record.origin.folder ?? otherwise;
  });

  // Starting ---------------------------------------------------------------

  /** A start from `device`'s computer, under X's ID for it: the same start
   * asked again (a lost answer) finds the tree and answers
   * as the first did, and starts nothing more. */
  const start = Effect.fn("LinkedTrees.start")(function* (asked: {
    device: string;
    name: string;
    origin: HelperOrigin;
    input: unknown;
  }) {
    const address: ComputerTree = {
      kind: "computer",
      device: asked.device,
      tree: asked.origin.helper,
    };
    return yield* lane.withPermit(
      Effect.gen(function* () {
        // Asked through the door, its device is paired.
        paired?.add(asked.device);
        const known = yield* held(address);
        if (known?.answer) {
          yield* bounded(known, asked.origin.bound);
          return known.answer;
        }
        // Refused in the start's own words before anything of the tree exists:
        // input it can't take, or a folder this computer doesn't have.
        const parsed = startInputOf(asked.input);
        if (Result.isFailure(parsed)) return failedWith(parsed.failure);
        const { folder } = asked.origin;
        if (folder !== undefined && !(yield* isFolder(folder)))
          return failedWith(new SubagentFolderMissing({ folder }));
        const { engine, access } = parsed.success;
        const { origin } = asked;
        const tree: Tree = {
          address,
          record: {
            origin: {
              conversation: origin.conversation,
              call: origin.call,
              ...(origin.folder === undefined ? {} : { folder: origin.folder }),
            },
            name: asked.name,
            engine,
            ...(access ? { asked: access } : {}),
            bound: origin.bound.access,
            read: { run: origin.bound.run, at: origin.bound.at },
            told: [],
          },
          answer: undefined,
          asks: new Map(),
        };
        trees.set(keyOf(address), tree);
        // The agent process finishes a start whatever happens to the request
        // that asked it (main asks without cancelling): the same start asked
        // again, after an answer that never arrived, finds it decided.
        const answer: SubagentResult = yield* deps
          .helpers()
          .forStarter(address, engine)
          .start({
            input: asked.input,
            record: Effect.succeed(origin.call),
            helper: origin.helper,
          });
        // A start refused leaves nothing: asked again, it is decided again.
        if (answer.failed && !tree.record.root) {
          trees.delete(keyOf(address));
          return answer;
        }
        tree.answer = answer;
        yield* keep(tree);
        deps.changed(address.device);
        return answer;
      }),
    );
  });

  /** A closed tree's root, read as `matter_subagent_read` reads a helper,
   * from its journal alone: no engine opens for it. */
  const readKept = Effect.fn("LinkedTrees.readKept")(function* (tree: Tree, input: unknown) {
    const { address } = tree;
    const parsed = Schema.decodeUnknownResult(readSubagentInput)(input, {
      onExcessProperty: "error",
    });
    if (Result.isFailure(parsed) || (parsed.success.subagent ?? address.tree) !== address.tree)
      return failedWith(new SubagentClosedHere());
    const root = rootOf(address);
    const kept = yield* deps.kept(root);
    if (!kept)
      return failedWith(new SubagentUnknown({ words: "Matter has no such subagent here" }));
    // Nothing runs in it: its row reads from its journal alone.
    const idle = sessionShown(null, tree.record.engine);
    const reading =
      idle &&
      readingOf(
        { helper: root.helper, description: kept.description, resumed: false },
        idle,
        kept.entries,
        parsed.success.before,
      );
    return reading ? { text: reading.text, failed: false } : failedWith(new SubagentClosedHere());
  });

  /** A helper's conversation in a closed tree, as its window reads it: from
   * what is kept while it is (`SETTLED_KEPT`), for its paired device, with
   * nothing opened, reopened or written. Undefined where its tree is open, or
   * it isn't another computer's: that opens as any conversation does. */
  const reading = Effect.fn("LinkedTrees.reading")(function* (helper: HelperConversation) {
    const { parent } = helper;
    if (parent.kind !== "computer") return undefined;
    const tree = yield* held(parent);
    if (tree && tree.record.settled === undefined) return undefined;
    if (!tree || paired?.has(parent.device) !== true) return yield* new OwnConversationGone({});
    const kept = yield* deps.kept(helper);
    const view = kept && sessionShown(null, kept.engine ?? tree.record.engine);
    if (!kept || !view) return yield* new OwnConversationGone({});
    const snapshot: MatterSnapshot = {
      seq: 0,
      view,
      settled: true,
      answered: true,
      entries: [...kept.entries],
      places: Object.fromEntries(makePlaces()(kept.entries)),
      // Nothing tells of it, and it is the same until its tree opens again.
      feed: `${helper.helper}@${tree.record.settled}`,
      told: {},
    };
    return snapshot;
  });

  /** A message to the tree's root, taken: its record says it works before
   * the reply leaves, as its row will at its turn's first step, so no follow
   * answered after the reply says it settled from before the message. One
   * its root wrote meanwhile (an end already) is newer, and stays. */
  const accepted = Effect.fn("LinkedTrees.accepted")(function* (
    tree: Tree,
    send: Effect.Effect<SubagentResult>,
  ) {
    const before = tree.record;
    const result = yield* send;
    const { root, endTold } = tree.record;
    const moved = root !== before.root || endTold !== before.endTold;
    if (result.failed || moved || !root || root.state === "running") return result;
    const { endTold: _told, ...rest } = tree.record;
    const { endedAt: _endedAt, report: _report, waits: _waits, ...working } = root;
    tree.record = { ...rest, root: { ...working, state: "running" } };
    yield* keep(tree);
    deps.changed(tree.address.device);
    deps.shown();
    return result;
  });

  /** A tree tool from `device`'s computer, in the tree its `helper` roots. */
  const call = Effect.fn("LinkedTrees.call")(function* (asked: { device: string } & TreeAsk) {
    const address: ComputerTree = { kind: "computer", device: asked.device, tree: asked.helper };
    const tree = yield* decided(address);
    if (!tree)
      return failedWith(
        asked.tool === "send"
          ? new SubagentNotKept()
          : new SubagentUnknown({ words: "Matter has no such subagent here" }),
      );
    // Closed here: a message gives it work again, as one ended here takes
    // one, while it is kept for its computer, which names it again first;
    // its read answers from what is kept, nothing opened; the rest say it
    // is closed.
    if (tree.record.settled !== undefined) {
      if (asked.tool === "read") return yield* readKept(tree, asked.input);
      if (asked.tool !== "send" || paired?.has(asked.device) !== true)
        return failedWith(new SubagentClosedHere());
      yield* lane.withPermit(reopen(tree));
    }
    const of = deps.helpers().forStarter(address, tree.record.engine);
    switch (asked.tool) {
      case "send":
        // Before the message: its turn starts within it, whenever the follow comes.
        yield* bounded(tree, asked.bound);
        return yield* accepted(tree, of.send(asked.input));
      case "stop":
        return yield* of.stop(asked.input);
      case "read":
        return yield* of.read(asked.input);
      case "answer":
        return yield* of.answer(asked.input);
    }
  });

  // Following --------------------------------------------------------------

  /** Where the tree's root stands now, from its record alone: its row as
   * Helpers last wrote it, ended once its starter was told so (until then at
   * work); what it runs on; and what waits on the person in its tree, each
   * question by its ID. */
  const standingOf = (tree: Tree): HelperStanding => {
    const asks = [...tree.asks.values()];
    const row = rowOf(tree);
    const settled =
      row !== undefined && row.state !== "running" && tree.record.endTold === true
        ? {
            state: row.state,
            ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
            ...(row.summary === undefined
              ? {}
              : { summary: [...row.summary].slice(0, SUBAGENT_LINE_LIMIT).join("") }),
            ...(row.state === "done" && row.report !== undefined
              ? { report: within(row.report) }
              : {}),
          }
        : undefined;
    const runs = row?.runs;
    const standing: Omit<HelperStanding, "id"> = {
      ...(settled ? { settled } : {}),
      ...(row?.state === "running" && row.waits ? { waits: row.waits } : {}),
      ...(row?.startedAt === undefined ? {} : { startedAt: row.startedAt }),
      ...(runs
        ? {
            runs: {
              engine: runs.engine,
              ...(runs.model ? { model: runs.model } : {}),
              ...(runs.effort ? { effort: runs.effort } : {}),
              ...(runs.access ? { access: runs.access } : {}),
            },
          }
        : {}),
      asks: {
        approvals: asks.reduce((sum, each) => sum + each.approvals.length, 0),
        questions: asks.flatMap((each) => each.questions.map((question) => question.id)),
      },
    };
    return { id: standingId(standing), ...standing };
  };

  /** What its starter was told after what X took, oldest first. */
  const toldAfter = (tree: Tree, taken: string | undefined): readonly HelperTold[] => {
    const all = tree.record.told;
    const at = taken === undefined ? -1 : all.findIndex((each) => each.id === taken);
    return all.slice(at + 1, at + 1 + TOLD_MAX);
  };

  /** X's bound for a tree, as a start, a message or a follow carries it: its
   * helpers' modes now, and every turn's start reads it again
   * (`Helpers.beforeTurn`). One read before the last one taken arrives late
   * and changes nothing, but that an earlier run's narrower one narrows: with
   * X's clock set back, the run it began since reads as earlier. */
  const bounded = Effect.fn("LinkedTrees.bounded")(function* (tree: Tree, bound: Bound) {
    const { access, run, at } = bound;
    const { read, bound: was, engine } = tree.record;
    const earlier = run < read.run;
    if (earlier ? !narrower(access, was) : run === read.run && at <= read.at) return;
    tree.record = { ...tree.record, bound: access, ...(earlier ? {} : { read: { run, at } }) };
    yield* keep(tree);
    if (access !== was) yield* deps.helpers().forStarter(tree.address, engine).boundMoved();
  });

  /** X's truth for one helper, applied: what it took goes, its bound
   * narrows its tree's helpers at once, Stop reaches its root. */
  const applyOne = Effect.fn("LinkedTrees.applyOne")(function* (
    tree: Tree,
    followed: FollowedHelper,
  ) {
    const { taken } = followed;
    const { record } = tree;
    if (taken !== undefined && taken !== record.taken) {
      const at = record.told.findIndex((each) => each.id === taken);
      const told = at >= 0 ? record.told.slice(at + 1) : record.told;
      tree.record = { ...record, told, taken };
      yield* keep(tree);
    }
    // Narrowed before anything further of the tree runs.
    yield* bounded(tree, followed.bound);
    const of = deps.helpers().forStarter(tree.address, tree.record.engine);
    if (followed.stop && rowOf(tree)?.state === "running")
      yield* of.stop({ subagent: tree.address.tree }).pipe(Effect.asVoid);
  });

  /** A tree let go opened again: it acts, and its computer follows it again. */
  const reopen = Effect.fn("LinkedTrees.reopen")(function* (tree: Tree) {
    if (tree.record.settled === undefined) return;
    const { settled: _settled, ...open } = tree.record;
    tree.record = open;
    yield* keep(tree);
    deps.changed(tree.address.device);
    deps.shown();
  });

  /** A tree closed: its helpers stopped and closed, nothing of it asked any
   * more, kept until `SETTLED_KEPT` newer ones of its computer push it out. */
  const closeTree = Effect.fn("LinkedTrees.closeTree")(function* (tree: Tree, reason: string) {
    if (tree.record.settled !== undefined) return [] as readonly HelperConversation[];
    tree.record = { ...tree.record, settled: yield* Clock.currentTimeMillis };
    yield* keep(tree);
    const closed = yield* deps.close(tree.address, reason);
    tree.asks.clear();
    deps.shown();
    return closed;
  });

  /** Only the newest `SETTLED_KEPT` closed trees of a computer stay. */
  const prune = Effect.fn("LinkedTrees.prune")(function* (device: string) {
    const all = yield* deps.inHome(devicesTrees(deps.home, device));
    const settled: Tree[] = [];
    for (const address of all) {
      const tree = yield* held(address);
      if (tree?.record.settled !== undefined) settled.push(tree);
    }
    const gone = settled
      .sort((a, b) => (b.record.settled ?? 0) - (a.record.settled ?? 0))
      .slice(SETTLED_KEPT);
    for (const tree of gone) {
      trees.delete(keyOf(tree.address));
      yield* deps.inHome(removeTree(deps.home, tree.address));
    }
  });

  /**
   * X's follow, applied: each tree it names takes its truth; each open tree
   * of `device` it doesn't name is closed. X names a helper from before it
   * asks its start, so a start under way is named; one that hasn't reached
   * here answers `gone`, which X takes only once its start has answered.
   * Answers the helpers closed, whose tokens and calls main ends.
   */
  const apply = Effect.fn("LinkedTrees.apply")(function* (asked: {
    device: string;
    helpers: readonly FollowedHelper[];
  }) {
    return yield* lane.withPermit(
      Effect.gen(function* () {
        const named = new Set(asked.helpers.map((each) => each.helper));
        for (const followed of asked.helpers) {
          const tree = yield* held({
            kind: "computer",
            device: asked.device,
            tree: followed.helper,
          });
          if (!tree) continue;
          // Closed, named again for a message on its way: the bound it opens in.
          yield* tree.record.settled === undefined
            ? applyOne(tree, followed)
            : bounded(tree, followed.bound);
        }
        const closed: HelperConversation[] = [];
        for (const address of yield* deps.inHome(devicesTrees(deps.home, asked.device))) {
          if (named.has(address.tree)) continue;
          const tree = yield* held(address);
          if (tree) closed.push(...(yield* closeTree(tree, "Its computer no longer follows it")));
        }
        yield* prune(asked.device);
        return closed;
      }),
    );
  });

  /** Each helper X names that differs from what X holds: where it stands,
   * or that it is gone, and what was told after what X took. */
  const changes = Effect.fn("LinkedTrees.changes")(function* (asked: {
    device: string;
    helpers: readonly FollowedHelper[];
  }) {
    const helpers: ComputerHelpersAnswer["helpers"][number][] = [];
    for (const followed of asked.helpers) {
      const tree = yield* decided({
        kind: "computer",
        device: asked.device,
        tree: followed.helper,
      });
      if (!tree) {
        if (followed.seen !== HELPER_GONE)
          helpers.push({ helper: followed.helper, standing: HELPER_GONE, told: [] });
        continue;
      }
      const standing = standingOf(tree);
      const told = toldAfter(tree, followed.taken);
      if (standing.id !== followed.seen || told.length > 0)
        helpers.push({ helper: followed.helper, standing, told: [...told] });
    }
    return { helpers } satisfies ComputerHelpersAnswer;
  });

  /** Unpair of `device`: every tree its computer started closes, before
   * anything of them can resume. */
  const closeDevice = Effect.fn("LinkedTrees.closeDevice")(function* (device: string) {
    return yield* lane.withPermit(
      Effect.gen(function* () {
        paired?.delete(device);
        const closed: HelperConversation[] = [];
        for (const address of yield* deps.inHome(devicesTrees(deps.home, device))) {
          const tree = yield* held(address);
          if (tree) closed.push(...(yield* closeTree(tree, "Its computer was unpaired here")));
        }
        yield* prune(device);
        return closed;
      }),
    );
  });

  /** At this Matter's start, once main has said which devices are paired
   * (`devices`; none when it couldn't read them, and then nothing resumes):
   * each tree X hasn't let go opens again, its root's cut-off work carried
   * on as a helper's is, if its device is paired; one whose device isn't is
   * closed, never resumed. */
  const resume = Effect.fn("LinkedTrees.resume")(function* (devices: readonly string[] | null) {
    if (devices === null)
      return deps.log("Which devices are paired couldn't be read: no tree resumes");
    paired = new Set(devices);
    yield* lane.withPermit(
      Effect.gen(function* () {
        for (const device of yield* deps.inHome(linkedDevices(deps.home)))
          for (const address of yield* deps.inHome(devicesTrees(deps.home, device))) {
            const tree = yield* decided(address);
            if (!tree || tree.record.settled !== undefined) continue;
            if (!paired?.has(device)) {
              yield* closeTree(tree, "Its computer is no longer paired here");
              continue;
            }
            // A root whose work ended, as its record keeps it, has nothing to carry on.
            const state = rowOf(tree)?.state;
            if (state !== undefined && state !== "running") continue;
            yield* deps.helpers().resume(address, [rootEntry(tree)]);
          }
      }),
    );
  });

  /** A helper's conversation opening (`open`: its token issued, its session
   * made), let through only while its tree acts: the one gate. A helper of a
   * tree here only; any other opens as it would. */
  const opening = <A, E>(
    helper: HelperConversation,
    open: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | OwnConversationGone> =>
    helper.parent.kind === "computer"
      ? Effect.flatMap(
          acts(helper.parent),
          (yes): Effect.Effect<A, E | OwnConversationGone> =>
            yes ? open : Effect.fail(new OwnConversationGone({})),
        )
      : open;

  /** Whether a tree acts: its start under way or decided, not closed, and
   * its device paired. */
  const acts = (address: ComputerTree) =>
    Effect.map(
      held(address),
      (tree) =>
        tree !== undefined &&
        tree.record.settled === undefined &&
        paired?.has(address.device) === true,
    );

  /** What waits or works here for other computers, for this computer's
   * mark menu and waiting items. */
  const shown = (): readonly LinkedView[] =>
    [...trees.values()].flatMap((tree): LinkedView[] => {
      if (tree.answer === undefined || tree.record.settled !== undefined) return [];
      const asks = [...tree.asks.values()];
      const approvals = asks.flatMap((each) => each.approvals);
      const questions = asks.flatMap((each) => each.questions);
      const waiting = [...approvals, ...questions];
      const working = rowOf(tree)?.state === "running";
      if (!waiting.length && !working) return [];
      const standing = waiting.length
        ? {
            state: approvals.length ? ("approval" as const) : ("input" as const),
            since: Math.min(...waiting.map((each) => each.askedAt)),
          }
        : { state: "working" as const, since: rowOf(tree)?.startedAt ?? 0 };
      return [
        {
          helper: rootOf(tree.address),
          from: tree.record.name,
          description: rowOf(tree)?.description ?? "Subagent",
          engine: rowOf(tree)?.runs?.engine ?? tree.record.engine,
          asks,
          standing,
        },
      ];
    });

  return {
    parentOf,
    nameOf,
    folderOf,
    start,
    call,
    apply,
    changes,
    closeDevice,
    resume,
    acts,
    opening,
    reading,
    shown,
  };
});
export type LinkedTrees = Effect.Success<ReturnType<typeof makeLinkedTrees>>;

/** Whether `path` is a folder on this computer now. */
const isFolder = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      (found) => found.isDirectory(),
      () => false,
    ),
  );

/** The root's row as its tree's record keeps it. */
const rootRecordOf = ({
  description,
  runs,
  summary,
  state,
  waits,
  startedAt,
  endedAt,
  report,
}: HelperRow): NonNullable<TreeRecord["root"]> => ({
  description,
  ...(runs ? { runs } : {}),
  ...(summary === undefined ? {} : { summary }),
  state,
  ...(waits ? { waits } : {}),
  ...(startedAt === undefined ? {} : { startedAt }),
  ...(endedAt === undefined ? {} : { endedAt }),
  ...(report === undefined ? {} : { report }),
});

/** The tree's root's row, as its record keeps it. */
const rowOf = (tree: { address: ComputerTree; record: Omit<TreeRecord, "answer"> }) =>
  tree.record.root ? { helper: tree.address.tree, ...tree.record.root } : undefined;
