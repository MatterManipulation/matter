// Agent links' two halves joined without the door: this computer's (X's)
// helpers and follower asking another computer's (Y's) real trees, as the
// door's two routes would (`ComputerAgents`), Y's own helpers played by a
// fake that writes their rows and tells their starter as Helpers does. What
// is held on each side, X's restarts and Y's answers meet here as they do
// between two Matters.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import type { Helpers, ParentSession } from "../src/agent/helpers.ts";
import { makeLinkedTrees, rootOf } from "../src/agent/linked-trees.ts";
import type { ComputerAsk } from "../src/agent/protocol.ts";
import type { SubagentResult } from "../src/agent/subagents.ts";
import type { HelperRow } from "../src/agent/turns.ts";
import type {
  ComputerHelpersAnswer,
  ComputerToolAnswer,
  FollowedHelper,
} from "../src/contract/computer-agents.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { Entry } from "../src/home/transcript.ts";
import { type CodedFailure, matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ComputerTree } from "../src/sdk/conversations.ts";
import { call, helperHarness, row } from "./helper-harness.ts";

const DEVICE = "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const MAC = { id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f", name: "Mac", device: DEVICE };
const job = (description: string) => ({ engine: "codex", description, prompt: `${description}.` });

/** Lets forked work reach where it waits, the clock moving past a
 * follow's floor between two that brought nothing (`FOLLOW_GAP_MS`). */
const settle = Effect.repeat(
  Effect.andThen(
    Effect.andThen(
      Effect.repeat(Effect.yieldNow, { times: 100 }),
      // Y's trees write files: their callbacks run between macrotasks.
      Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1))),
    ),
    TestClock.adjust("1 second"),
  ),
  { times: 4 },
);

/** Settles until `done` holds, at most twenty times: under a loaded
 * suite, one settle may not reach the end of a follow. */
const settleUntil = (done: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    for (let times = 0; times < 20 && !(yield* done); times++) yield* settle;
  });

/** How Y answers now: as it should, never reached, reached and silent, or unpaired. */
type Away = "unreachable" | "silent" | "unpaired" | undefined;

/**
 * Y: its real trees over a home of their own, its helpers a fake: a start
 * writes its root's row running; `end` ends it, its row and its starter
 * told as Helpers does; `question` asks its starter a question, which waits
 * on the person there too; a send gives it work again; an answer reaches
 * it while its question waits, and is refused in Y's words once it was
 * answered there.
 */
const theMac = Effect.gen(function* () {
  const home = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "links-join-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const files = yield* Layer.build(HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home))));
  let changed = Deferred.makeUnsafe<void>();
  const rows = new Map<string, { call: string; row: HelperRow }>();
  const waiting = new Map<string, string>();
  /** The most each message's turn may run in, read as the message runs. */
  const turnsWithin: (string | undefined)[] = [];
  let count = 0;
  let linked: Effect.Success<ReturnType<typeof makeLinkedTrees>> | undefined;
  const tree = (helper: string): ComputerTree => ({
    kind: "computer",
    device: DEVICE,
    tree: helper,
  });
  const parent = (helper: string) =>
    Effect.flatMap(
      Effect.sync(() => linked),
      (trees) =>
        trees ? Effect.orDie(trees.parentOf(tree(helper))) : Effect.die(new Error("Not made")),
    );
  const writeRow = (helper: string, change: (row: HelperRow) => HelperRow) =>
    Effect.gen(function* () {
      const held = rows.get(helper);
      if (!held) return yield* Effect.die(new Error(`No helper ${helper} there`));
      const next = { call: held.call, row: change(held.row) };
      rows.set(helper, next);
      yield* (yield* parent(helper)).session.helperRow(next.call, next.row);
    });
  const toldIt = (
    helper: string,
    message: { id: string; text: string; data?: string },
    what: never,
  ) =>
    Effect.gen(function* () {
      const by = (yield* parent(helper)).session.told as ParentSession["told"];
      if (!by) return yield* Effect.die(new Error("A tree's agent keeps what it is told"));
      yield* by({ kind: "matter", ...message }, what);
    });
  const said = (text: string, failed = false): SubagentResult => ({ text, failed });
  const of = (at: ComputerTree) => ({
    start: (request: { record: Effect.Effect<string>; helper?: string; input: unknown }) =>
      Effect.gen(function* () {
        const call = yield* request.record;
        const description = (request.input as { description: string }).description;
        rows.set(at.tree, {
          call,
          row: { helper: at.tree, description, runs: { engine: "codex" }, state: "running" },
        });
        yield* writeRow(at.tree, (now) => now);
        return said(`Started ${at.tree}`);
      }),
    // As Helpers does: the message goes in the background and the reply at
    // once; its row says it works at its turn's first step (`works`).
    send: () =>
      Effect.gen(function* () {
        // The most its turn may run in, as Helpers reads it before the turn.
        turnsWithin.push(yield* (yield* parent(at.tree)).session.helperBound());
        return said("Sent.");
      }),
    stop: () => Effect.succeed(said("Stopped.")),
    read: () => Effect.succeed(said("Read.")),
    answer: (input: unknown) =>
      Effect.gen(function* () {
        const { question } = input as { question: string };
        if (waiting.get(question) !== at.tree)
          return said("SUBAGENT_QUESTION_GONE: That question was answered on Mac already.", true);
        waiting.delete(question);
        yield* (yield* parent(at.tree)).session.helperAsks(at.tree, undefined);
        return said("Answered the subagent's question.");
      }),
    wait: () => Effect.succeed(said("Waited.")),
    boundMoved: () => Effect.void,
  });
  const helpers = {
    forStarter: (at: ComputerTree) => of(at),
    resume: () => Effect.void,
  } as unknown as Helpers;
  linked = yield* makeLinkedTrees({
    home,
    inHome: (work) => Effect.provide(work, files),
    helpers: () => helpers,
    // What a helper's journal kept: its row's words alone.
    kept: (helper) =>
      Effect.sync(() => {
        const held = rows.get(helper.helper);
        return held ? { entries: [], description: held.row.description } : undefined;
      }),
    close: (closed) => Effect.succeed([rootOf(closed)]),
    changed: () => {
      const was = changed;
      changed = Deferred.makeUnsafe<void>();
      Deferred.doneUnsafe(was, Effect.void);
    },
    shown: () => {},
    log: () => {},
  });
  yield* linked.resume([DEVICE]);
  const trees = linked;
  let away: Away;
  const refused = (code: string) => Effect.fail(matterFailureOf({ code, message: `Mac ${code}` }));
  const answerOf = (result: SubagentResult): ComputerToolAnswer => ({
    content: [{ type: "text", text: result.text }],
    ...(result.failed ? { isError: true as const } : {}),
  });
  /** What the door's follow does: X's truth applied, then what differs, held
   * while nothing does. */
  /** Armed, the next message waits there until a follow's answer naming a
   * helper went to X and X asked again after it: X applied that answer
   * before the message arrives, as when the message's way there is slower
   * than a follow's. */
  let ordering: { answered: boolean; release: Deferred.Deferred<void> } | undefined;
  /** Armed, the next message waits there until it is let through, then is refused. */
  let refusal: Deferred.Deferred<void> | undefined;
  /** Run once by the next follow naming none, once applied and before its answer. */
  let afterApply: Effect.Effect<void> | undefined;
  /** What each follow named, in order. */
  const followed: (readonly string[])[] = [];
  /** Each follow's helpers, as X sent them. */
  const truths: (readonly FollowedHelper[])[] = [];
  /** While set, no follow arrives there until it is let through. */
  let followsHeld: Deferred.Deferred<void> | undefined;
  const follow = (truth: { helpers: readonly FollowedHelper[]; waitMs: number }) =>
    Effect.gen(function* () {
      followed.push(truth.helpers.map((each) => each.helper));
      truths.push(truth.helpers);
      if (followsHeld) yield* Deferred.await(followsHeld);
      if (ordering?.answered) Deferred.doneUnsafe(ordering.release, Effect.void);
      yield* trees.apply({ device: DEVICE, helpers: truth.helpers });
      const then = truth.helpers.length === 0 ? afterApply : undefined;
      if (then) {
        afterApply = undefined;
        yield* then;
      }
      const heard = changed;
      const answered = (now: ComputerHelpersAnswer) => {
        if (ordering && now.helpers.length > 0) ordering.answered = true;
        return now;
      };
      const now = yield* trees.changes({ device: DEVICE, helpers: truth.helpers });
      if (now.helpers.length > 0 || truth.waitMs === 0) return answered(now);
      yield* Effect.raceFirst(Deferred.await(heard), Effect.sleep(Duration.millis(truth.waitMs)));
      return answered(yield* trees.changes({ device: DEVICE, helpers: truth.helpers }));
    });
  const tool = (ask: Extract<ComputerAsk, { kind: "tool" }>) =>
    Effect.gen(function* () {
      const asked = ask.call;
      if ("origin" in asked)
        return answerOf(
          yield* trees.start({
            device: DEVICE,
            name: "Matter on studio",
            origin: asked.origin,
            input: asked.input,
          }),
        );
      if ("helper" in asked) {
        const short = asked.tool.replace("matter_subagent_", "") as never;
        const held = short === ("send" as never) ? ordering : undefined;
        if (held) {
          yield* Deferred.await(held.release);
          ordering = undefined;
        }
        const refusing = short === ("send" as never) ? refusal : undefined;
        if (refusing) {
          refusal = undefined;
          yield* Deferred.await(refusing);
          return answerOf(said("SUBAGENT_CLOSED_HERE: That subagent is closed on Mac.", true));
        }
        return answerOf(
          yield* trees.call({
            device: DEVICE,
            helper: asked.helper,
            tool: short,
            input: asked.input,
            ...("bound" in asked ? { bound: asked.bound } : {}),
          }),
        );
      }
      return answerOf(said(`Did ${asked.tool}`));
    });
  const ask = (computer: string, asked: ComputerAsk) =>
    Effect.suspend((): Effect.Effect<ComputerToolAnswer | ComputerHelpersAnswer, CodedFailure> => {
      if (computer !== MAC.id) return refused("COMPUTER_NOT_ADDED");
      if (away === "unreachable") return refused("COMPUTER_UNREACHABLE");
      if (away === "silent") return refused("COMPUTER_DIDNT_ANSWER");
      if (away === "unpaired") return refused("COMPUTER_UNPAIRED");
      return asked.kind === "tool" ? tool(asked) : follow(asked.truth);
    });
  return {
    ask,
    followed,
    truths,
    turnsWithin,
    /** The follow X sent with `helpers` arrives there now, late. */
    arrivesLate: (helpers: readonly FollowedHelper[]) => trees.apply({ device: DEVICE, helpers }),
    /** What a turn of the tree X knows by `helper` may run in there now. */
    within: (helper: string) => Effect.flatMap(parent(helper), (at) => at.session.helperBound()),
    /** No follow arrives there until the effect it answers runs. */
    holdFollows: () => {
      const held = Deferred.makeUnsafe<void>();
      followsHeld = held;
      return Effect.suspend(() => {
        followsHeld = undefined;
        return Deferred.succeed(held, undefined);
      });
    },
    /** The next follow naming none runs `then` once applied, before it
     * answers: what happens there while its answer is on its way. */
    set afterApply(then: Effect.Effect<void>) {
      afterApply = then;
    },
    /** Whether the tree X knows by `helper` acts there: not closed. */
    acts: (helper: string) => trees.acts(tree(helper)),
    /** What its column reads there of the tree X knows by `helper`. */
    reading: (helper: string) => trees.reading({ kind: "helper", parent: tree(helper), helper }),
    /** The next message waits there until X applied a follow's answer that
     * came before it. */
    messageAfterAnswer: () =>
      Effect.sync(() => {
        ordering = { answered: false, release: Deferred.makeUnsafe<void>() };
      }),
    /** The next message waits there until `through` is done, then is refused. */
    refuseNextMessage: () =>
      Effect.sync(() => {
        const through = Deferred.makeUnsafe<void>();
        refusal = through;
        return Deferred.succeed(through, undefined);
      }),
    /** Its turn's first step there, after a message: its row works. */
    works: (helper: string) =>
      writeRow(helper, ({ summary: _summary, report: _report, waits: _waits, ...now }) => ({
        ...now,
        state: "running",
      })),
    /** Where it stands there, as a follow that took its first end reads it. */
    standing: (helper: string) =>
      Effect.map(
        trees.changes({
          device: DEVICE,
          helpers: [
            {
              helper,
              bound: { access: "own", run: 1, at: 0 },
              stop: false,
            },
          ],
        }),
        (answer) => answer.helpers[0]?.standing,
      ),
    /** It asks the person there to allow an edit; `approved` answers it there. */
    approval: (helper: string) =>
      Effect.gen(function* () {
        const held = rows.get(helper);
        yield* (yield* parent(helper)).session.helperAsks(helper, {
          helper,
          address: rootOf(tree(helper)),
          call: held?.call ?? "",
          name: held?.row.description ?? "",
          approvals: [{ id: "a1", askedAt: 1, title: "Edit a file", options: [] } as never],
          questions: [],
        });
      }),
    approved: (helper: string) =>
      Effect.flatMap(parent(helper), (at) => at.session.helperAsks(helper, undefined)),
    set away(now: Away) {
      away = now;
    },
    /** The helper X knows by `helper` ends there, done, its starter told. */
    end: (helper: string, endedAt?: number) =>
      Effect.gen(function* () {
        yield* writeRow(helper, (now) => ({
          ...now,
          state: "done",
          ...(endedAt === undefined ? {} : { endedAt }),
          summary: "All green",
          report: "All green.",
        }));
        yield* toldIt(
          helper,
          {
            id: `end-${++count}`,
            text: `"${rows.get(helper)?.row.description}" answered`,
            data: "All green.",
          },
          { kind: "ended", state: "done" } as never,
        );
      }),
    /** It answers there, its starter told, as a run of its goes on. */
    answers: (helper: string, text: string, startedAt?: number) =>
      Effect.gen(function* () {
        yield* writeRow(helper, (now) => ({
          ...now,
          state: "running",
          waits: true,
          ...(startedAt === undefined ? {} : { startedAt }),
        }));
        const id = `end-${++count}`;
        const ended = { kind: "ended", state: "done", waits: true } as never;
        yield* toldIt(helper, { id, text, data: text }, ended);
      }),
    /** Its row there ends, as its run does; `settled` once all is told. */
    rowEnds: (helper: string) =>
      writeRow(helper, ({ waits: _waits, ...now }) => ({ ...now, state: "done" })),
    settled: (helper: string) =>
      Effect.flatMap(
        parent(helper),
        (at) => at.session.settled ?? Effect.die(new Error("It settles by its record")),
      ),
    /** It asks its starter `question`, which waits on the person there too. */
    question: (helper: string, question: string) =>
      Effect.gen(function* () {
        const held = rows.get(helper);
        waiting.set(question, helper);
        yield* (yield* parent(helper)).session.helperAsks(helper, {
          helper,
          address: rootOf(tree(helper)),
          call: held?.call ?? "",
          name: held?.row.description ?? "",
          approvals: [],
          questions: [{ id: question, kind: "agent", askedAt: 1, fields: [] }],
        });
        yield* toldIt(
          helper,
          {
            id: `question-${question}`,
            text: `Your subagent asks (${question}).`,
            data: JSON.stringify({ question }),
          },
          { kind: "question" } as never,
        );
      }),
    /** Answered on the person's screen there, before this computer heard so. */
    answeredThere: (question: string) =>
      Effect.sync(() => {
        waiting.delete(question);
      }),
  };
});

type H = Effect.Success<ReturnType<typeof helperHarness>>;

/** The row of the call `id` in the parent's journal, as written now. */
const rowOf = (h: H, id: string) =>
  Effect.map(h.parent.session.transcript(), (entries) => {
    const entry = entries.find((each) => each.id === row(id));
    return entry?.kind === "tool" ? entry.subagent : undefined;
  });

/** This computer's ID for the helper whose row is the call `id`. */
const helperOf = (h: H, id: string) =>
  Effect.map(rowOf(h, id), (subagent) => {
    const helper = subagent?.helper;
    return typeof helper === "object" ? helper.helper : "";
  });

/** What its starter was told of the helper `helper`, in order. */
const toldOf = (h: H, helper: string) =>
  h.parent
    .of("matter")
    .filter((entry) => entry.id.startsWith(`elsewhere:${helper}:`))
    .map((entry) => entry.text);

/** Settles until an entry of the parent's matches, the clock moving as a
 * follow's floor needs, then that entry. */
const reaches = (h: H, matches: (entry: Entry) => boolean) =>
  Effect.andThen(
    settleUntil(Effect.map(h.parent.session.transcript(), (entries) => entries.some(matches))),
    h.parent.whenEntry(matches),
  );

/** A turn of the parent's own, for a wait to run in. */
const parentTurn = Effect.fn(function* (h: H, text: string) {
  yield* h.parent.session.send({ text });
  const c = h.connected.current ?? (yield* h.parent.opened);
  h.connected.current = c;
  return { c, p: yield* Queue.take(c.prompts) };
});

it.effect(
  "X restarted with A ended and its end taken, B at work: A's row stays ended, B's works, and a wait on A answers at once",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      yield* call(h, "sa2", job("B"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* reaches(
        h,
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      // Its end taken there: the next follow carries it.
      yield* settle;
      yield* h.helpers.beginElsewhere();
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done", summary: "All green" });
      expect(yield* rowOf(h, "sa2")).toMatchObject({ state: "running" });
      expect(toldOf(h, a)).toEqual(['"A" answered']);
      yield* parentTurn(h, "Wait for A");
      const waited = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: { subagents: ["A"] } }),
      );
      yield* settle;
      expect(waited.pollUnsafe()).toBeDefined();
    }),
);

it.effect(
  "X restarted with a helper's question open there: its answer reaches it; answered there meanwhile, the answer says so in Y's words",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      yield* call(h, "sa2", job("B"), MAC);
      const a = yield* helperOf(h, "sa1");
      const b = yield* helperOf(h, "sa2");
      yield* settle;
      yield* mac.question(a, "q1");
      yield* mac.question(b, "q2");
      yield* reaches(h, (entry) => entry.id === `elsewhere:${b}:question-q2`);
      yield* settle;
      const before = mac.truths.length;
      yield* h.helpers.beginElsewhere();
      // X knows which questions wait there once it applied where each stands
      // there, which its next follow says it saw: until then an answer finds none.
      const sawBoth = (helpers: readonly FollowedHelper[]) =>
        [a, b].every((helper) =>
          helpers.some((each) => each.helper === helper && each.seen !== undefined),
        );
      const since = () => mac.truths.slice(before);
      yield* settleUntil(Effect.sync(() => since().some(sawBoth)));
      // A follow slower than the settles fails here, as that, not as an answer.
      const sent = since().map((helpers) =>
        Object.fromEntries(helpers.map((each) => [each.helper, each.seen ?? null])),
      );
      expect(
        since().some(sawBoth),
        `no follow since X restarted said it saw ${a} and ${b}; each said seen ${JSON.stringify(sent)}`,
      ).toBe(true);
      const answer = (question: string) =>
        h.parent.session.subagent({ tool: "answer", input: { question, answers: { go: "yes" } } });
      expect(yield* answer("q1")).toEqual({
        text: "Answered the subagent's question.",
        failed: false,
      });
      // Answered on the person's screen there before this computer heard.
      yield* mac.answeredThere("q2");
      const late = yield* answer("q2");
      expect(late.failed).toBe(true);
      expect(late.text).toContain("That question was answered on Mac already.");
    }),
);

it.effect(
  "the same answer applied twice leaves the rows, the starter's journal and its waits as once; restarted before its end was taken, the starter hears it once",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      // Every follow answers as if nothing were held here: the same again each time.
      const forgetful = (computer: string, asked: ComputerAsk) =>
        mac.ask(
          computer,
          asked.kind === "follow"
            ? {
                ...asked,
                truth: {
                  ...asked.truth,
                  helpers: asked.truth.helpers.map(({ helper, bound, stop }) => ({
                    helper,
                    bound,
                    stop,
                  })),
                },
              }
            : asked,
        );
      const h = yield* helperHarness({ elsewhere: { ask: forgetful } });
      yield* call(h, "sa1", job("A"), MAC);
      yield* call(h, "sa2", job("B"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* parentTurn(h, "Wait for A");
      const waited = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: { subagents: ["A"] } }),
      );
      yield* settle;
      yield* mac.end(a);
      yield* Fiber.join(waited);
      yield* settle;
      const once = { a: yield* rowOf(h, "sa1"), b: yield* rowOf(h, "sa2"), told: toldOf(h, a) };
      yield* h.helpers.beginElsewhere();
      yield* settle;
      expect({ a: yield* rowOf(h, "sa1"), b: yield* rowOf(h, "sa2"), told: toldOf(h, a) }).toEqual(
        once,
      );
      expect(once.told).toEqual(['"A" answered']);
      expect(once.a).toMatchObject({ state: "done" });
    }),
);

it.effect(
  "Y unpairs X with A done and B at work: A's row and its starter are as they were; B ends once, saying why",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      yield* call(h, "sa2", job("B"), MAC);
      const a = yield* helperOf(h, "sa1");
      const b = yield* helperOf(h, "sa2");
      yield* settle;
      yield* mac.end(a);
      yield* reaches(
        h,
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      yield* settle;
      mac.away = "unpaired";
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* reaches(
        h,
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa2") && entry.subagent?.state === "stopped",
      );
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done", summary: "All green" });
      expect(toldOf(h, a)).toEqual(['"A" answered']);
      expect(yield* rowOf(h, "sa2")).toMatchObject({
        state: "stopped",
        summary: "Mac no longer lets this computer in.",
      });
      expect(toldOf(h, b)).toEqual(["The subagent on Mac stopped"]);
    }),
);

it.effect(
  "a message to a helper that rests there works it again: it is followed again, and its next end is told",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      // Its follow there writes files: settled until it closed it there.
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      // It rests: let go here, closed there.
      expect(h.index.current).toEqual([]);
      expect(yield* mac.acts(a)).toBe(false);
      const sent = yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "A", message: "And the tests." },
      });
      expect(sent.failed).toBe(false);
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "a send to an ended helper that surely didn't arrive leaves it unfollowed and uncounted; one that may have arrived is followed until Y says where it stands",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* reaches(
        h,
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      yield* settle;
      const send = () =>
        h.parent.session.subagent({
          tool: "send",
          input: { subagent: "A", message: "And the tests." },
        });
      mac.away = "unreachable";
      expect((yield* send()).failed).toBe(true);
      yield* settle;
      expect(yield* h.helpers.computerAct(MAC.id, "count")).toBe(0);
      expect(h.index.current).toEqual([]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      // Reached and silent: it may have arrived.
      mac.away = "silent";
      yield* send();
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      mac.away = undefined;
      yield* h.helpers.computerAct(MAC.id, "on");
      // Y says it settled, as it was: followed no more once its answer,
      // which its trees write files for, is applied; its row as it was.
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      expect(h.index.current).toEqual([]);
      expect(yield* h.helpers.computerAct(MAC.id, "count")).toBe(0);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
    }),
);

it.effect(
  "a helper started, ended, X's follow started again, a second helper started: both rows right",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* settle;

      yield* reaches(
        h,
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      yield* settle;
      yield* h.helpers.beginElsewhere();
      yield* settle;
      yield* call(h, "sa2", job("B"), MAC);
      yield* settleUntil(Effect.map(rowOf(h, "sa2"), (now) => now?.runs?.engine === "codex"));
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done", summary: "All green" });
      expect(yield* rowOf(h, "sa2")).toMatchObject({ state: "running", runs: { engine: "codex" } });
      expect(toldOf(h, a)).toEqual(['"A" answered']);
    }),
);

it.effect(
  "a helper that ended with its question still open there isn't let go: it is followed and its question answered, then it rests",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.question(a, "q1");
      yield* mac.end(a);
      yield* settleUntil(Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done"));
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      const answered = yield* h.parent.session.subagent({
        tool: "answer",
        input: { question: "q1", answers: { go: "yes" } },
      });
      expect(answered).toEqual({ text: "Answered the subagent's question.", failed: false });
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "a message to a helper that rests, sent while the last follow (naming none) is answered, is followed all the same: its next end is told",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      // While the follow after it rests (naming none) is on its way back, the
      // person's message names it again.
      const sent: { text?: string } = {};
      // Sent from elsewhere, it isn't the follow's: its bell ends this wait.
      mac.afterApply = Effect.andThen(
        Effect.forkDetach(
          Effect.map(
            h.parent.session.subagent({
              tool: "send",
              input: { subagent: "A", message: "And the tests." },
            }),
            (result) => {
              sent.text = result.text;
            },
          ),
        ),
        Effect.never,
      );
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => sent.text !== undefined));
      expect(sent.text).toBe("Sent.");
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      yield* settle;
      // Followed again: a follow names it after the message.
      expect(mac.followed.at(-1)).toEqual([a]);
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "a start naming a folder that computer doesn't have is refused in words that name the folder and the computer, and its row fails so",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const started = yield* call(h, "sa1", { ...job("A"), folder: "/no/such/folder" }, MAC);
      expect(started.failed).toBe(true);
      expect(started.text).toContain("SUBAGENT_FOLDER_MISSING");
      expect(started.text).toContain("/no/such/folder isn't a folder on Mac.");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        state: "failed",
        summary: "/no/such/folder isn't a folder on Mac.",
      });
    }),
);

it.effect(
  "an end that couldn't be kept in its starter's journal keeps the helper followed, across a restart before Try again; kept, it is told once and rests",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      // The starter's journal can't be written while A ends there.
      h.parent.disk.refusing = true;
      yield* mac.end(a);
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      // Matter starts again before Try again: still followed, its end still owed.
      yield* h.helpers.beginElsewhere();
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      // Try again: its journal takes what waited; the end is told once, then it rests.
      h.parent.disk.refusing = false;
      yield* h.parent.session.retryWrites();
      yield* settle;
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      expect(toldOf(h, a)).toEqual(['"A" answered']);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "the path as two computers walk it: started, approved there, ended, its column read, sent more work whose way there is slower than a follow's, it replies once, and ends again",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      // It asks there; the person allows it there.
      yield* mac.approval(a);
      yield* settleUntil(Effect.map(rowOf(h, "sa1"), (now) => now?.asks === "approval"));
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", asks: "approval" });
      yield* mac.approved(a);
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      // Its column reads what it said there.
      expect(yield* mac.reading(a)).toMatchObject({ settled: true });
      // Its agent sends it more work.
      yield* mac.messageAfterAnswer();
      const sent = yield* Effect.forkChild(
        h.parent.session.subagent({
          tool: "send",
          input: { subagent: "A", message: "Reply exactly: helper second turn." },
        }),
      );
      yield* settleUntil(Effect.sync(() => sent.pollUnsafe() !== undefined));
      expect(yield* Fiber.join(sent)).toEqual({ text: "Sent.", failed: false });
      yield* settle;
      // Working there, followed here.
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      expect(yield* mac.acts(a)).toBe(true);
      // Its reply comes, told once, and it rests again.
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "sent more work whose way there is slower than a follow's, it stops from its row and by its agent: both reach it there",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      yield* mac.messageAfterAnswer();
      const sent = yield* Effect.forkChild(
        h.parent.session.subagent({
          tool: "send",
          input: { subagent: "A", message: "And the tests." },
        }),
      );
      yield* settleUntil(Effect.sync(() => sent.pollUnsafe() !== undefined));
      expect(yield* Fiber.join(sent)).toEqual({ text: "Sent.", failed: false });
      yield* settle;
      // The row's Stop: it reaches it there.
      const far = (yield* rowOf(h, "sa1"))?.helper;
      if (typeof far !== "object") return yield* Effect.die(new Error("No far row"));
      const rowStop = yield* Effect.result(
        h.helpers.forStarter({ kind: "matter" }, "claude").stopRow(far, row("sa1")),
      );
      expect(rowStop._tag).toBe("Success");
      // The agent's stop: it reaches it there too.
      const stopped = yield* h.parent.session.subagent({
        tool: "stop",
        input: { subagent: "A" },
      });
      expect(stopped).toEqual({ text: "Stopped.", failed: false });
    }),
);

it.effect(
  "a message taken there says so in its standing before the reply leaves: a follow answered after it, before the helper's first step, never lets it go",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      const sent = yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "A", message: "And the tests." },
      });
      expect(sent).toEqual({ text: "Sent.", failed: false });
      // Between the reply and its first step: it works, as standing says.
      expect((yield* mac.standing(a)) as { settled?: unknown }).not.toHaveProperty("settled");
      // The follows after the reply keep it.
      yield* settle;
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
      // Its first step, then its end: told once more, and it rests.
      yield* mac.works(a);
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
    }),
);

it.effect(
  "a message to a helper that works, taken while this computer commits that helper's end, keeps it followed: Working is never left with nothing following it",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      // Its end is told to its starter's journal: paused there, past the
      // follow's look at what is on its way to it, before it lets it go.
      let release: () => void = () => {};
      const resumed = new Promise<void>((resolve) => {
        release = resolve;
      });
      const paused = { now: false };
      h.parent.disk.beforeAppend = async (text) => {
        if (paused.now || !text.includes(`elsewhere:${a}:`)) return;
        paused.now = true;
        await resumed;
      };
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => paused.now));
      expect(paused.now).toBe(true);
      // Its agent sends it more work meanwhile; that computer takes it.
      const sent = yield* Effect.forkChild(
        h.parent.session.subagent({
          tool: "send",
          input: { subagent: "A", message: "And the tests." },
        }),
      );
      yield* settleUntil(
        Effect.map(mac.standing(a), (now) => typeof now === "object" && !now.settled),
      );
      release();
      yield* settleUntil(Effect.sync(() => sent.pollUnsafe() !== undefined));
      expect(yield* Fiber.join(sent)).toEqual({ text: "Sent.", failed: false });
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      // Its next end is heard.
      yield* mac.works(a);
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
    }),
);

it.effect(
  "two messages to a helper that rests, the first refused after the second was taken: it stays followed, and its next end is told",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      // The first names it again, and waits there; the second is taken.
      const through = yield* mac.refuseNextMessage();
      const send = (message: string) =>
        h.parent.session.subagent({ tool: "send", input: { subagent: "A", message } });
      const first = yield* Effect.forkChild(send("First."));
      yield* settleUntil(Effect.sync(() => h.index.current.length === 1));
      const second = yield* send("Second.");
      expect(second).toEqual({ text: "Sent.", failed: false });
      // The first is refused there.
      yield* through;
      yield* settleUntil(Effect.sync(() => first.pollUnsafe() !== undefined));
      expect((yield* Fiber.join(first)).failed).toBe(true);
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
      expect(h.index.current.map((each) => each.helper)).toEqual([a]);
      yield* mac.works(a);
      yield* mac.end(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      expect(toldOf(h, a)).toEqual(['"A" answered', '"A" answered']);
    }),
);

it.effect(
  "its starter's mode narrowed, a message to a helper that rests runs there within the narrower one though no follow has arrived, and a follow sent before it, arriving after, doesn't widen it",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ access: "own", elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      const wide = mac.truths.findLast((each) => each.some((one) => one.helper === a));
      if (!wide) return yield* Effect.die(new Error("No follow named it"));
      yield* mac.end(a);
      yield* settleUntil(Effect.sync(() => h.index.current.length === 0));
      yield* settleUntil(Effect.map(mac.acts(a), (acts) => !acts));
      expect(yield* mac.within(a)).toBe("agent-full-access");
      yield* h.parent.session.setMode("plan");
      const letThrough = mac.holdFollows();
      const sent = yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "A", message: "And the tests." },
      });
      expect(sent).toEqual({ text: "Sent.", failed: false });
      expect(mac.turnsWithin).toEqual(["plan"]);
      yield* mac.arrivesLate(wide);
      expect(yield* mac.within(a)).toBe("plan");
      yield* letThrough;
      yield* settle;
      expect(yield* mac.within(a)).toBe("plan");
      // Widened again by the person, the next follow says so.
      yield* h.parent.session.setMode("bypassPermissions");
      yield* settleUntil(Effect.map(mac.within(a), (now) => now === "agent-full-access"));
      expect(yield* mac.within(a)).toBe("agent-full-access");
    }),
);

it.effect(
  "a helper there that answered as its run went on stays followed past the run's end, and its own turn's report comes",
  () =>
    Effect.gen(function* () {
      const mac = yield* theMac;
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* call(h, "sa1", job("A"), MAC);
      const a = yield* helperOf(h, "sa1");
      yield* settle;
      yield* mac.answers(a, "The build runs.");
      yield* settle;
      yield* mac.rowEnds(a);
      yield* settle;
      expect(yield* mac.acts(a)).toBe(true);
      expect(h.index.current).toHaveLength(1);
      // Its own turn, and then nothing more.
      yield* mac.works(a);
      yield* mac.answers(a, "The build is green.");
      yield* mac.rowEnds(a);
      yield* mac.settled(a);
      yield* settleUntil(
        Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done" && h.index.current.length === 0),
      );
      // Both were updates, and nothing more came: the last is closed, once.
      expect(toldOf(h, a)).toEqual([
        "The build runs.",
        "The build is green.",
        'Codex subagent "A" has nothing more running and told you nothing more',
      ]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
    }),
);

it.effect("a row here reads its helper there as home's does: waiting, and its time", () =>
  Effect.gen(function* () {
    const mac = yield* theMac;
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    yield* call(h, "sa1", job("A"), MAC);
    const a = yield* helperOf(h, "sa1");
    yield* settle;
    yield* mac.answers(a, "The build runs.", 1_000);
    yield* settle;
    expect(yield* rowOf(h, "sa1")).toMatchObject({
      state: "running",
      waits: true,
      summary: "Waiting",
      startedAt: 1_000,
    });
    const first = h.parent.of("matter").find((entry) => entry.text === "The build runs.");
    expect(first?.ended).toMatchObject({ state: "done", waits: true });
    yield* mac.works(a);
    yield* settle;
    const working = yield* rowOf(h, "sa1");
    expect(working).toMatchObject({ state: "running", startedAt: 1_000 });
    expect(working).not.toHaveProperty("waits");
    expect(working).not.toHaveProperty("summary");
    yield* mac.end(a, 69_000);
    yield* settleUntil(Effect.map(rowOf(h, "sa1"), (now) => now?.state === "done"));
    expect(yield* rowOf(h, "sa1")).toMatchObject({
      state: "done",
      startedAt: 1_000,
      endedAt: 69_000,
    });
  }),
);

it.effect("a wait here is answered once its helper there settles, by its update's close", () =>
  Effect.gen(function* () {
    const mac = yield* theMac;
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    yield* call(h, "sa1", job("A"), MAC);
    const a = yield* helperOf(h, "sa1");
    yield* settle;
    yield* mac.answers(a, "The build runs.");
    yield* settle;
    yield* parentTurn(h, "Wait for A");
    const waited = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: { subagents: ["A"] } }),
    );
    yield* settle;
    expect(waited.pollUnsafe()).toBeUndefined();
    yield* mac.rowEnds(a);
    yield* mac.settled(a);
    yield* settleUntil(Effect.sync(() => waited.pollUnsafe() !== undefined));
    expect(waited.pollUnsafe()).toBeDefined();
    expect((yield* Fiber.join(waited)).text).toMatch(
      /^Codex subagent "A" has nothing more running and told you nothing more\n/,
    );
  }),
);

it.effect("a message of the person's here ends a wait for a helper there, which works on", () =>
  Effect.gen(function* () {
    const mac = yield* theMac;
    const h = yield* helperHarness({
      elsewhere: { ask: mac.ask },
      parentScript: {
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "joined" as const }) }),
      },
    });
    yield* call(h, "sa1", job("A"), MAC);
    const a = yield* helperOf(h, "sa1");
    yield* settle;
    yield* parentTurn(h, "Wait for A");
    const waited = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: { subagents: ["A"] } }),
    );
    yield* settle;
    expect(waited.pollUnsafe()).toBeUndefined();
    yield* h.parent.session.send({ text: "Skip the docs." });
    yield* settleUntil(Effect.sync(() => waited.pollUnsafe() !== undefined));
    expect(waited.pollUnsafe()).toBeDefined();
    expect((yield* Fiber.join(waited)).text).toMatch(
      /^The person wrote to you\.\n\n"A" \(on Mac\).*\n\n1 still at work/,
    );
    expect(yield* mac.acts(a)).toBe(true);
    yield* mac.end(a);
    yield* settleUntil(Effect.sync(() => toldOf(h, a).length > 0));
    const told = h.parent.of("matter").find((entry) => entry.text === '"A" answered');
    expect(told?.delivery.state).not.toBe("carried");
  }),
);
