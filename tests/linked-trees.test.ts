import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { Helpers, ParentSession, Told } from "../src/agent/helpers.ts";
import { makeLinkedTrees, rootOf, SETTLED_KEPT } from "../src/agent/linked-trees.ts";
import type { SubagentResult } from "../src/agent/subagents.ts";
import type { Bound, FollowedHelper, HelperOrigin } from "../src/contract/computer-agents.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { MessageDraft } from "../src/home/transcript.ts";
import type { ComputerTree } from "../src/sdk/conversations.ts";

const DEVICE = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
const OTHER = "6f0c1a52-2222-4c2b-9a3e-1d2c3b4a5f60";
const id = (n: number) => n.toString(16).padStart(32, "0");

const RUN = 10;
const bound = (access: Bound["access"], at = 1, run = RUN): Bound => ({ access, run, at });

const origin = (helper: string, access: Bound["access"] = "own"): HelperOrigin => ({
  conversation: { kind: "matter" },
  call: `call-${helper}`,
  helper,
  bound: bound(access),
});
const startInput = { description: "Fix the build", prompt: "Fix it", engine: "codex" };

/** Helpers as the trees reach them: each start writes its root's row in
 * the tree's own agent, as `Helpers.start` does, and each call says which
 * tree's starter it reached. */
const fakeHelpers = (
  refuse = false,
  hold?: { reached: Deferred.Deferred<void>; go: Deferred.Deferred<void> },
) => {
  const reached: { tree: string; tool: string; input?: unknown }[] = [];
  let linked:
    | {
        parentOf: (
          tree: ComputerTree,
        ) => Effect.Effect<
          { session: { helperRow: (call: string, row: never) => Effect.Effect<boolean> } },
          unknown
        >;
      }
    | undefined;
  const of = (tree: ComputerTree) => {
    const said = (tool: string) => (input: unknown) =>
      Effect.sync((): SubagentResult => {
        reached.push({ tree: tree.tree, tool, input });
        return { text: `${tool} in ${tree.tree}`, failed: false };
      });
    return {
      start: (request: { record: Effect.Effect<string>; helper?: string }) =>
        Effect.gen(function* () {
          reached.push({ tree: tree.tree, tool: "start" });
          if (hold) {
            yield* Deferred.succeed(hold.reached, undefined);
            yield* Deferred.await(hold.go);
          }
          if (refuse) return { text: "Refused", failed: true } satisfies SubagentResult;
          if (!linked) return yield* Effect.die(new Error("Not attached"));
          const parent = yield* Effect.orDie(linked.parentOf(tree));
          yield* parent.session.helperRow(yield* request.record, {
            helper: request.helper,
            description: "Fix the build",
            runs: { engine: "codex" },
            state: "running",
          } as never);
          return { text: `Started ${request.helper}`, failed: false } satisfies SubagentResult;
        }),
      send: said("send"),
      stop: said("stop"),
      read: said("read"),
      answer: said("answer"),
      wait: said("wait"),
      boundMoved: () => Effect.sync(() => void reached.push({ tree: tree.tree, tool: "narrow" })),
    };
  };
  const helpers = {
    forStarter: (tree: ComputerTree) => of(tree),
    resume: (tree: ComputerTree) =>
      Effect.sync(() => void reached.push({ tree: tree.tree, tool: "resume" })),
  } as unknown as Helpers;
  const attach = (to: typeof linked) => {
    linked = to;
  };
  return { helpers, reached, attach };
};

/** Told the tree's own agent as Helpers tells it, by what it is. */
const told = (
  parent: { session: ParentSession },
  message: Extract<MessageDraft, { kind: "matter" }>,
  what: Told,
) => {
  const by = parent.session.told;
  if (!by) return Effect.die(new Error("A tree's own agent keeps what it is told"));
  return by(message, what);
};

const homeLayer = (home: string) => HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home)));

/** The trees over a home of their own, with `fake` as Helpers. */
const trees = (fake = fakeHelpers()) =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "linked-trees-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const files = yield* Layer.build(homeLayer(home));
    const closed: string[] = [];
    /** The trees as this home's Matter holds them, made again as it starts again. */
    const made = Effect.gen(function* () {
      const made = yield* makeLinkedTrees({
        home,
        inHome: (work) => Effect.provide(work, files),
        helpers: () => fake.helpers,
        // What a helper's journal kept: its last answer.
        kept: (helper) =>
          Effect.succeed({
            description: "Fix the build",
            entries: [
              {
                kind: "agent",
                id: `m-${helper.helper}`,
                at: 1,
                turn: "t1",
                text: "The build is fixed.",
                engine: "codex",
              } as never,
            ],
          }),
        close: (tree) =>
          Effect.sync(() => {
            closed.push(tree.tree);
            return [rootOf(tree)];
          }),
        changed: () => {},
        shown: () => {},
        log: () => {},
      });
      fake.attach(made as never);
      return made;
    });
    const linked = yield* made;
    yield* linked.resume([DEVICE, OTHER]);
    const start = (helper: string, device = DEVICE, access?: Bound["access"]) =>
      linked.start({
        device,
        name: "Matter on studio",
        origin: origin(helper, access),
        input: startInput,
      });
    const followed = (helper: string, more: Partial<FollowedHelper> = {}): FollowedHelper => ({
      helper,
      bound: bound("own"),
      stop: false,
      ...more,
    });
    const treesIn = (device: string) =>
      Effect.promise(() => readdir(join(home, "linked", device)).catch(() => [] as string[]));
    return {
      linked,
      start,
      followed,
      closed,
      treesIn,
      reached: fake.reached,
      restarted: made,
    };
  });

it.effect(
  "at Matter's start a tree resumes only for a device still paired; one whose device isn't is closed",
  () =>
    Effect.gen(function* () {
      const { start, closed, reached, restarted } = yield* trees();
      yield* start(id(1));
      yield* start(id(2), OTHER);
      const again = yield* restarted;
      yield* again.resume([DEVICE]);
      expect(reached.filter((each) => each.tool === "resume").map((each) => each.tree)).toEqual([
        id(1),
      ]);
      expect(closed).toEqual([id(2)]);
      expect(yield* again.acts({ kind: "computer", device: OTHER, tree: id(2) })).toBe(false);
      expect(yield* again.acts({ kind: "computer", device: DEVICE, tree: id(1) })).toBe(true);
    }),
);

it.effect(
  "until main says which devices are paired, or when it can't, no tree resumes or acts",
  () =>
    Effect.gen(function* () {
      const { start, closed, reached, restarted } = yield* trees();
      yield* start(id(1));
      const again = yield* restarted;
      expect(yield* again.acts({ kind: "computer", device: DEVICE, tree: id(1) })).toBe(false);
      yield* again.resume(null);
      expect(reached.some((each) => each.tool === "resume")).toBe(false);
      expect(closed).toEqual([]);
    }),
);

it.effect(
  "a closed tree's read answers from what is kept, and its tools but a message say it is closed",
  () =>
    Effect.gen(function* () {
      const { linked, start, reached } = yield* trees();
      yield* start(id(1));
      yield* linked.apply({ device: DEVICE, helpers: [] });
      const read = yield* linked.call({ device: DEVICE, helper: id(1), tool: "read", input: {} });
      expect(read.failed).toBe(false);
      expect(read.text).toContain("The build is fixed.");
      // A message opens it again (its own test); a stop has nothing to stop.
      const stopped = yield* linked.call({
        device: DEVICE,
        helper: id(1),
        tool: "stop",
        input: { subagent: id(1) },
      });
      expect(stopped.failed).toBe(true);
      expect(stopped.text).toContain("SUBAGENT_CLOSED");
      expect(reached.filter((each) => each.tool !== "start")).toEqual([]);
    }),
);

it.effect(
  "a helper of a closed tree, or of an unpaired device's tree, opens no conversation and is issued no token",
  () =>
    Effect.gen(function* () {
      const { linked, start, restarted } = yield* trees();
      yield* start(id(1));
      yield* start(id(2), OTHER);
      let opened = 0;
      const open = Effect.sync(() => {
        opened += 1;
        return "session";
      });
      const helperOf = (device: string, tree: string) =>
        ({ kind: "helper", parent: { kind: "computer", device, tree }, helper: tree }) as const;
      // Open and paired: it opens.
      expect(yield* linked.opening(helperOf(DEVICE, id(1)), open)).toBe("session");
      // Closed: it doesn't, and nothing of its opening runs.
      yield* linked.apply({ device: DEVICE, helpers: [] });
      const closed = yield* Effect.flip(linked.opening(helperOf(DEVICE, id(1)), open));
      expect(closed._tag).toBe("CONVERSATION_GONE");
      // Its device unpaired at this Matter's start: it doesn't either.
      const again = yield* restarted;
      yield* again.resume([DEVICE]);
      expect((yield* Effect.flip(again.opening(helperOf(OTHER, id(2)), open)))._tag).toBe(
        "CONVERSATION_GONE",
      );
      expect(opened).toBe(1);
    }),
);

it.effect("a tree closed, or of a device unpaired, acts no more", () =>
  Effect.gen(function* () {
    const { linked, start } = yield* trees();
    yield* start(id(1));
    const tree = { kind: "computer", device: DEVICE, tree: id(1) } as const;
    expect(yield* linked.acts(tree)).toBe(true);
    yield* linked.closeDevice(DEVICE);
    expect(yield* linked.acts(tree)).toBe(false);
  }),
);

it.effect("a start under X's ID asked twice is one helper, answered as the first was", () =>
  Effect.gen(function* () {
    const { start, reached } = yield* trees();
    const first = yield* start(id(1));
    const again = yield* start(id(1));
    expect(again).toEqual(first);
    expect(reached.filter((each) => each.tool === "start")).toHaveLength(1);
  }),
);

it.effect("a refused start leaves nothing, and asked again is decided again", () =>
  Effect.gen(function* () {
    const { start, reached, treesIn } = yield* trees(fakeHelpers(true));
    expect((yield* start(id(1))).failed).toBe(true);
    expect(yield* treesIn(DEVICE)).toEqual([]);
    yield* start(id(1));
    expect(reached.filter((each) => each.tool === "start")).toHaveLength(2);
  }),
);

it.effect(
  "input a start can't take is refused in its own words before anything of a tree exists",
  () =>
    Effect.gen(function* () {
      const { linked, reached, treesIn } = yield* trees();
      const refused = yield* linked.start({
        device: DEVICE,
        name: "Matter on studio",
        origin: origin(id(1)),
        input: { description: "Fix", prompt: "Fix it", engine: "nonesuch" },
      });
      expect(refused).toMatchObject({ failed: true });
      expect(refused.text).toContain("Matter has no engine nonesuch");
      expect(reached).toEqual([]);
      expect(yield* treesIn(DEVICE)).toEqual([]);
    }),
);

it.effect(
  "while its start is decided a tree is its start's alone, and the same start asked again answers as the first did",
  () =>
    Effect.gen(function* () {
      const hold = { reached: yield* Deferred.make<void>(), go: yield* Deferred.make<void>() };
      const { linked, start, followed, reached } = yield* trees(fakeHelpers(false, hold));
      const first = yield* Effect.forkChild(start(id(1)));
      yield* Deferred.await(hold.reached);
      // Its answer never reached X: X asks it again while it is still decided.
      const again = yield* Effect.forkChild(start(id(1)));
      yield* Effect.yieldNow;
      expect(
        (yield* linked.call({ device: DEVICE, helper: id(1), tool: "read", input: {} })).failed,
      ).toBe(true);
      expect(
        (yield* linked.changes({ device: DEVICE, helpers: [followed(id(1))] })).helpers[0],
      ).toEqual({ helper: id(1), standing: "gone", told: [] });
      expect(linked.shown()).toEqual([]);
      yield* Deferred.succeed(hold.go, undefined);
      const answered = yield* Fiber.join(first);
      expect(yield* Fiber.join(again)).toEqual(answered);
      expect(reached.filter((each) => each.tool === "start")).toHaveLength(1);
    }),
);

it.effect("a tree's tool reaches its own tree alone, and one no tree roots reaches none", () =>
  Effect.gen(function* () {
    const { linked, start, reached } = yield* trees();
    yield* start(id(1));
    yield* start(id(2));
    yield* linked.call({
      device: DEVICE,
      helper: id(2),
      tool: "send",
      input: { subagent: id(2) },
      bound: bound("own"),
    });
    expect(reached.filter((each) => each.tool === "send").map((each) => each.tree)).toEqual([
      id(2),
    ]);
    // Another device's tree under the same ID is another tree.
    const elsewhere = yield* linked.call({ device: OTHER, helper: id(1), tool: "read", input: {} });
    expect(elsewhere.failed).toBe(true);
    expect(reached.some((each) => each.tool === "read")).toBe(false);
  }),
);

it.effect(
  "the follow answers where each helper stands and what was told that X hasn't taken, the same again when asked again, and nothing once X holds both",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed } = yield* trees();
      yield* start(id(1));
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      const first = (yield* linked.changes({ device: DEVICE, helpers: [followed(id(1))] }))
        .helpers[0];
      expect(first).toMatchObject({
        helper: id(1),
        standing: { runs: { engine: "codex" }, asks: { approvals: 0, questions: [] } },
        told: [],
      });
      const seen = first?.standing === "gone" ? undefined : first?.standing.id;
      if (!seen) throw new Error("No standing");
      // Held where it stands: nothing differs.
      expect(
        yield* linked.changes({ device: DEVICE, helpers: [followed(id(1), { seen })] }),
      ).toEqual({ helpers: [] });
      // Its root ends: told once, which X takes.
      const answered = { kind: "matter" as const, id: "helper:x:t1", text: "It answered" };
      const done = { kind: "ended" as const, state: "done" as const };
      yield* told(parent, answered, done);
      yield* told(parent, answered, done);
      const asked = { device: DEVICE, helpers: [followed(id(1), { seen })] };
      const ended = yield* linked.changes(asked);
      expect(ended.helpers[0]?.told.map((each) => each.id)).toEqual(["helper:x:t1"]);
      // An answer that never arrived: asked again with the same, the same.
      expect(yield* linked.changes(asked)).toEqual(ended);
      // Taken, nothing differs.
      const holds = followed(id(1), { seen, taken: "helper:x:t1" });
      yield* linked.apply({ device: DEVICE, helpers: [holds] });
      expect(yield* linked.changes({ device: DEVICE, helpers: [holds] })).toEqual({ helpers: [] });
    }),
);

it.effect(
  "a root's row that ended settles where it stands only once its starter was told its end",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed } = yield* trees();
      yield* start(id(1));
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      const standing = () =>
        Effect.map(
          linked.changes({ device: DEVICE, helpers: [followed(id(1))] }),
          (answer) => answer.helpers[0]?.standing,
        );
      yield* parent.session.helperRow(`call-${id(1)}`, {
        helper: id(1),
        description: "Fix the build",
        runs: { engine: "codex" },
        state: "done",
        summary: "All green",
      } as never);
      expect(yield* standing()).not.toHaveProperty("settled");
      yield* told(
        parent,
        { kind: "matter", id: "e1", text: "It answered" },
        { kind: "ended", state: "done" },
      );
      expect(yield* standing()).toMatchObject({ settled: { state: "done", summary: "All green" } });
    }),
);

it.effect(
  "a root that worked again and ended with nothing to tell settles once Helpers says so, never while it works",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed } = yield* trees();
      yield* start(id(1));
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      const standing = () =>
        Effect.map(
          linked.changes({ device: DEVICE, helpers: [followed(id(1))] }),
          (answer) => answer.helpers[0]?.standing,
        );
      const settled = parent.session.settled ?? Effect.die(new Error("It settles by its record"));
      const root = (state: "running" | "done") =>
        parent.session.helperRow(`call-${id(1)}`, {
          helper: id(1),
          description: "Fix the build",
          runs: { engine: "codex" },
          state,
          ...(state === "running" ? { waits: true as const } : {}),
        });
      // It answered, a run of its still going: told, and at work.
      yield* root("running");
      yield* told(
        parent,
        { kind: "matter", id: "e1", text: "It answered" },
        { kind: "ended", state: "done" },
      );
      yield* settled;
      expect(yield* standing()).not.toHaveProperty("settled");
      // Its own turn works, says nothing, and the run is over.
      yield* root("running");
      yield* root("done");
      expect(yield* standing()).not.toHaveProperty("settled");
      yield* settled;
      expect(yield* standing()).toMatchObject({ settled: { state: "done" } });
    }),
);

it.effect("an end told while its root's row runs isn't the end that row comes to", () =>
  Effect.gen(function* () {
    const { linked, start, followed } = yield* trees();
    yield* start(id(1));
    const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
    const standing = () =>
      Effect.map(
        linked.changes({ device: DEVICE, helpers: [followed(id(1))] }),
        (answer) => answer.helpers[0]?.standing,
      );
    const settled = parent.session.settled ?? Effect.die(new Error("It settles by its record"));
    const root = (state: "running" | "done") =>
      parent.session.helperRow(`call-${id(1)}`, {
        helper: id(1),
        description: "Fix the build",
        runs: { engine: "codex" },
        state,
      });
    // It answered as a run of its goes on, and the run ends: its row is done first.
    yield* root("running");
    yield* told(
      parent,
      { kind: "matter", id: "e1", text: "It answered" },
      { kind: "ended", state: "done" },
    );
    yield* root("done");
    expect(yield* standing()).not.toHaveProperty("settled");
    yield* settled;
    expect(yield* standing()).toMatchObject({ settled: { state: "done" } });
  }),
);

it.effect(
  "what is told comes from what Helpers said: an end by its turn's outcome, a question as one, anything else nothing",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed } = yield* trees();
      yield* start(id(1));
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      // Its row still says running (its own helpers work): the end is still done.
      yield* told(
        parent,
        {
          kind: "matter",
          id: "e1",
          text: "It answered",
          ended: { state: "done", line: "All green." },
        },
        { kind: "ended", state: "done" },
      );
      yield* told(
        parent,
        {
          kind: "matter",
          id: "e2",
          text: "It failed",
          ended: { state: "failed", line: "Out of tokens" },
        },
        { kind: "ended", state: "failed", reason: "Out of tokens" },
      );
      yield* told(
        parent,
        { kind: "matter", id: "helper-question:q1", text: "Stopped?" },
        { kind: "ended", state: "stopped" },
      );
      yield* told(parent, { kind: "matter", id: "q2", text: "Which?" }, { kind: "question" });
      yield* parent.session.fromMatter({ kind: "matter", id: "x", text: "Of no kind" });
      const told_ = (yield* linked.changes({ device: DEVICE, helpers: [followed(id(1))] }))
        .helpers[0]?.told;
      // An end carries the line its row reads, the answer's or the failure's, where it has one.
      expect(
        told_?.map((each) => [
          each.id,
          each.kind,
          "state" in each ? each.state : undefined,
          "line" in each ? each.line : undefined,
        ]),
      ).toEqual([
        ["e1", "ended", "done", "All green."],
        ["e2", "ended", "failed", "Out of tokens"],
        ["helper-question:q1", "ended", "stopped", undefined],
        ["q2", "question", undefined, undefined],
      ]);
    }),
);

it.effect("a helper Y doesn't have is gone, once", () =>
  Effect.gen(function* () {
    const { linked, followed } = yield* trees();
    const never = yield* linked.changes({ device: DEVICE, helpers: [followed(id(9))] });
    expect(never.helpers[0]).toEqual({ helper: id(9), standing: "gone", told: [] });
    expect(
      yield* linked.changes({ device: DEVICE, helpers: [followed(id(9), { seen: "gone" })] }),
    ).toEqual({ helpers: [] });
  }),
);

it.effect("a narrower bound is kept and narrows its tree's helpers before anything further", () =>
  Effect.gen(function* () {
    const { linked, start, followed, reached } = yield* trees();
    yield* start(id(1), DEVICE, "own");
    const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
    expect(yield* parent.session.helperBound()).toBe("agent-full-access");
    yield* linked.apply({
      device: DEVICE,
      helpers: [followed(id(1), { bound: bound("read", 2) })],
    });
    expect(reached.at(-1)).toEqual({ tree: id(1), tool: "narrow" });
    expect(yield* parent.session.helperBound()).toBe("plan");
  }),
);

it.effect(
  "a message's bound holds before the message runs, and one X read earlier, in this run or the one before, doesn't undo it",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed, reached } = yield* trees();
      yield* start(id(1), DEVICE, "own");
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      const now = parent.session.helperBound();
      const send = (carried: Bound) =>
        linked.call({
          device: DEVICE,
          helper: id(1),
          tool: "send",
          input: { subagent: id(1), message: "More." },
          bound: carried,
        });
      const follow = (carried: Bound) =>
        linked.apply({ device: DEVICE, helpers: [followed(id(1), { bound: carried })] });
      yield* send(bound("read", 3));
      expect(reached.map((each) => each.tool)).toEqual(["start", "narrow", "send"]);
      expect(yield* now).toBe("plan");
      yield* follow(bound("own", 2));
      expect(yield* now).toBe("plan");
      yield* send(bound("own", 2));
      expect(yield* now).toBe("plan");
      // The person widened its starter: a later read says so.
      yield* follow(bound("own", 4));
      expect(yield* now).toBe("agent-full-access");
      yield* send(bound("read", 3));
      expect(yield* now).toBe("agent-full-access");
      // X started again: its count starts over, and its last run's is past.
      const next = RUN + 1;
      yield* follow(bound("read", 1, next));
      expect(yield* now).toBe("plan");
      yield* send(bound("own", 5));
      expect(yield* now).toBe("plan");
      yield* send(bound("own", 1, RUN - 1));
      expect(yield* now).toBe("plan");
      // A run X's clock, set back, makes read as earlier: it narrows, and widens nothing.
      yield* follow(bound("own", 2, next));
      expect(yield* now).toBe("agent-full-access");
      yield* follow(bound("read", 1, RUN - 1));
      expect(yield* now).toBe("plan");
      yield* follow(bound("own", 2, RUN - 1));
      expect(yield* now).toBe("plan");
    }),
);

it.effect(
  "a closed tree keeps the bound a follow naming it again carries: an older message arriving after it opens it no wider",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed, reached } = yield* trees();
      yield* start(id(1), DEVICE, "own");
      yield* linked.apply({ device: DEVICE, helpers: [] });
      yield* linked.apply({
        device: DEVICE,
        helpers: [followed(id(1), { bound: bound("read", 3) })],
      });
      const address = { kind: "computer" as const, device: DEVICE, tree: id(1) };
      expect(yield* linked.acts(address)).toBe(false);
      yield* linked.call({
        device: DEVICE,
        helper: id(1),
        tool: "send",
        input: { subagent: id(1), message: "More." },
        bound: bound("own", 2),
      });
      expect(reached.at(-1)).toMatchObject({ tool: "send" });
      expect(yield* (yield* linked.parentOf(address)).session.helperBound()).toBe("plan");
    }),
);

it.effect(
  "the same start asked again takes the bound it carries, and answers as the first did",
  () =>
    Effect.gen(function* () {
      const { linked, start } = yield* trees();
      const first = yield* start(id(1), DEVICE, "own");
      const again = yield* linked.start({
        device: DEVICE,
        name: "Matter on studio",
        origin: { ...origin(id(1)), bound: bound("read", 2) },
        input: startInput,
      });
      expect(again).toEqual(first);
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      expect(yield* parent.session.helperBound()).toBe("plan");
    }),
);

it.effect(
  "started again, Matter still takes no bound read before the last one it took, though that one changed nothing",
  () =>
    Effect.gen(function* () {
      const { start, followed, linked, restarted } = yield* trees();
      yield* start(id(1), DEVICE, "own");
      const follow = (on: typeof linked, carried: Bound) =>
        on.apply({ device: DEVICE, helpers: [followed(id(1), { bound: carried })] });
      yield* follow(linked, bound("read", 3));
      yield* follow(linked, bound("read", 5));
      const again = yield* restarted;
      yield* again.resume([DEVICE]);
      const parent = yield* again.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      const now = parent.session.helperBound();
      yield* follow(again, bound("own", 4));
      expect(yield* now).toBe("plan");
      yield* follow(again, bound("own", 6));
      expect(yield* now).toBe("agent-full-access");
    }),
);

it.effect("two first reads of a tree at once hold one tree: what one takes, the other sees", () =>
  Effect.gen(function* () {
    const { start, followed, restarted } = yield* trees();
    yield* start(id(1), DEVICE, "own");
    const again = yield* restarted;
    const read = again.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
    const both = yield* Effect.all([read, read], { concurrency: "unbounded" });
    yield* again.apply({
      device: DEVICE,
      helpers: [followed(id(1), { bound: bound("read", 2) })],
    });
    const now = yield* Effect.forEach(both, (parent) => parent.session.helperBound());
    expect(now).toEqual(["plan", "plan"]);
  }),
);

it.effect(
  "a tree closed here and opened by a message runs it within the bound that message carries",
  () =>
    Effect.gen(function* () {
      const { linked, start, reached } = yield* trees();
      yield* start(id(1), DEVICE, "own");
      yield* linked.apply({ device: DEVICE, helpers: [] });
      yield* linked.call({
        device: DEVICE,
        helper: id(1),
        tool: "send",
        input: { subagent: id(1), message: "More." },
        bound: bound("read", 2),
      });
      expect(reached.map((each) => each.tool)).toEqual(["start", "narrow", "send"]);
      const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: id(1) });
      expect(yield* parent.session.helperBound()).toBe("plan");
    }),
);

it.effect("a follow closes the trees it doesn't name, and none of another device", () =>
  Effect.gen(function* () {
    const { linked, start, followed, closed } = yield* trees();
    yield* start(id(1));
    yield* start(id(2));
    yield* start(id(3), OTHER);
    const ended = yield* linked.apply({ device: DEVICE, helpers: [followed(id(2))] });
    expect(closed).toEqual([id(1)]);
    expect(ended.map((helper) => helper.helper)).toEqual([id(1)]);
  }),
);

it.effect(
  "a follow naming a helper whose start is under way waits for that start: its Stop reaches it",
  () =>
    Effect.gen(function* () {
      const hold = { reached: yield* Deferred.make<void>(), go: yield* Deferred.make<void>() };
      const { linked, start, followed, closed, reached } = yield* trees(fakeHelpers(false, hold));
      const starting = yield* Effect.forkChild(start(id(1)));
      yield* Deferred.await(hold.reached);
      const applying = yield* Effect.forkChild(
        linked.apply({ device: DEVICE, helpers: [followed(id(1), { stop: true })] }),
      );
      // Its turn to run: one not waiting for the start decides its Stop now, on no row.
      yield* Effect.yieldNow;
      yield* Deferred.succeed(hold.go, undefined);
      yield* Fiber.join(starting);
      expect(yield* Fiber.join(applying)).toEqual([]);
      expect(closed).toEqual([]);
      expect(reached.map((each) => each.tool)).toEqual(["start", "stop"]);
    }),
);

it.effect("Unpair closes every tree its computer started, and none of another's", () =>
  Effect.gen(function* () {
    const { linked, start, closed } = yield* trees();
    yield* start(id(1));
    yield* start(id(2));
    yield* start(id(3), OTHER);
    yield* linked.closeDevice(DEVICE);
    expect([...closed].sort()).toEqual([id(1), id(2)]);
  }),
);

it.effect(`only the newest ${SETTLED_KEPT} closed trees of a computer stay`, () =>
  Effect.gen(function* () {
    const { linked, start, followed, treesIn } = yield* trees();
    const count = SETTLED_KEPT + 1;
    for (let n = 1; n <= count; n++) yield* start(id(n));
    // Closed one by one, oldest first: each follow names those left.
    for (let n = 1; n <= count; n++) {
      const left = Array.from({ length: count - n }, (_, at) => followed(id(n + 1 + at)));
      yield* linked.apply({ device: DEVICE, helpers: left });
      yield* TestClock.adjust(1);
    }
    const kept = yield* treesIn(DEVICE);
    expect(kept).toHaveLength(SETTLED_KEPT);
    expect(kept).not.toContain(id(1));
  }),
);

it.effect(
  "a start whose folder isn't a folder here is refused in its own words, naming the folder, before anything of a tree exists",
  () =>
    Effect.gen(function* () {
      const { linked, reached, treesIn } = yield* trees();
      const refused = yield* linked.start({
        device: DEVICE,
        name: "Matter on studio",
        origin: { ...origin(id(1)), folder: "/no/such/folder" },
        input: startInput,
      });
      expect(refused).toMatchObject({ failed: true });
      expect(refused.text).toContain("SUBAGENT_FOLDER_MISSING");
      expect(refused.text).toContain("/no/such/folder");
      expect(reached).toEqual([]);
      expect(yield* treesIn(DEVICE)).toEqual([]);
      // A folder that is one starts.
      const started = yield* linked.start({
        device: DEVICE,
        name: "Matter on studio",
        origin: { ...origin(id(2)), folder: tmpdir() },
        input: startInput,
      });
      expect(started).toMatchObject({ failed: false });
    }),
);

it.effect(
  "restarted, a root at work on a follow-up says it works and resumes, its earlier end not taken standing for nothing; one that ended and was told so says it settled",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed, reached, restarted } = yield* trees();
      yield* start(id(1));
      yield* start(id(2));
      const row = (helper: string, state: string) =>
        Effect.gen(function* () {
          const parent = yield* linked.parentOf({ kind: "computer", device: DEVICE, tree: helper });
          yield* parent.session.helperRow(`call-${helper}`, {
            helper,
            description: "Fix the build",
            runs: { engine: "codex" },
            state,
            ...(state === "running" ? {} : { endedAt: 5 }),
          } as never);
          return parent;
        });
      // Each ends, told its end, which X hasn't taken.
      for (const helper of [id(1), id(2)]) {
        const parent = yield* row(helper, "done");
        yield* told(
          parent,
          { kind: "matter", id: `end-${helper}`, text: "It answered" },
          { kind: "ended", state: "done" },
        );
      }
      // The first is given a follow-up: it works again.
      yield* row(id(1), "running");
      const again = yield* restarted;
      yield* again.resume([DEVICE]);
      const standing = (helper: string) =>
        Effect.map(
          again.changes({ device: DEVICE, helpers: [followed(helper)] }),
          (answer) => answer.helpers[0]?.standing,
        );
      const working = yield* standing(id(1));
      expect(working).not.toHaveProperty("settled");
      expect(reached.filter((each) => each.tool === "resume").map((each) => each.tree)).toEqual([
        id(1),
      ]);
      expect(yield* standing(id(2))).toMatchObject({ settled: { state: "done", endedAt: 5 } });
    }),
);

it.effect(
  "a message to a tree its computer let go opens it again while it is kept; one no longer kept says so",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed, reached } = yield* trees();
      yield* start(id(1));
      yield* start(id(2));
      // Its computer names only the second: the first is let go, closed here.
      yield* linked.apply({ device: DEVICE, helpers: [followed(id(2))] });
      const address = { kind: "computer" as const, device: DEVICE, tree: id(1) };
      expect(yield* linked.acts(address)).toBe(false);
      const sent = yield* linked.call({
        device: DEVICE,
        helper: id(1),
        tool: "send",
        input: { subagent: id(1), message: "And the tests." },
        bound: bound("own"),
      });
      expect(sent.failed).toBe(false);
      expect(reached.at(-1)).toMatchObject({ tree: id(1), tool: "send" });
      expect(yield* linked.acts(address)).toBe(true);
      // One never kept here.
      const none = yield* linked.call({
        device: DEVICE,
        helper: id(9),
        tool: "send",
        input: { subagent: id(9), message: "Hello." },
        bound: bound("own"),
      });
      expect(none.failed).toBe(true);
      expect(none.text).toContain("SUBAGENT_NOT_KEPT");
    }),
);

it.effect(
  "a closed tree's conversation reads, for its paired device, as what is kept: nothing opens or reopens; pruned, or its device unpaired, it is gone",
  () =>
    Effect.gen(function* () {
      const { linked, start, followed, reached, restarted } = yield* trees();
      const helperOf = (device: string, tree: string) =>
        ({ kind: "helper", parent: { kind: "computer", device, tree }, helper: tree }) as const;
      const count = SETTLED_KEPT + 1;
      for (let n = 1; n <= count; n++) yield* start(id(n));
      yield* start(id(99), OTHER);
      // Open, it opens as any conversation: nothing is read in its place.
      expect(yield* linked.reading(helperOf(DEVICE, id(1)))).toBeUndefined();
      // Closed one by one, oldest first: the oldest is pruned.
      for (let n = 1; n <= count; n++) {
        const left = Array.from({ length: count - n }, (_, at) => followed(id(n + 1 + at)));
        yield* linked.apply({ device: DEVICE, helpers: left });
        yield* TestClock.adjust(1);
      }
      // Kept: what was said, settled, nothing opened or reopened.
      const read = yield* linked.reading(helperOf(DEVICE, id(2)));
      expect(read?.entries.map((entry) => entry.id)).toEqual([`m-${id(2)}`]);
      expect(read?.settled).toBe(true);
      expect(yield* linked.acts({ kind: "computer", device: DEVICE, tree: id(2) })).toBe(false);
      expect(reached.filter((each) => each.tool !== "start")).toEqual([]);
      // Pruned: gone.
      expect((yield* Effect.flip(linked.reading(helperOf(DEVICE, id(1)))))._tag).toBe(
        "CONVERSATION_GONE",
      );
      // Its device unpaired at this Matter's start: closed, and gone too.
      const again = yield* restarted;
      yield* again.resume([DEVICE]);
      expect((yield* Effect.flip(again.reading(helperOf(OTHER, id(99)))))._tag).toBe(
        "CONVERSATION_GONE",
      );
    }),
);
