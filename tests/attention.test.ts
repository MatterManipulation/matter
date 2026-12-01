import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { test } from "vitest";
import { turnFailure } from "../src/agent/engine-failures.ts";
import type { AgentView, EngineView, SessionView } from "../src/agent/view.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { ViewPreferences } from "../src/home/preferences.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import type { NotifyChoice } from "../src/sdk/preferences.ts";
import {
  Attention,
  AttentionDesk,
  endedTurns,
  type Finished,
  QUIET_MS,
  QuietTurns,
} from "../src/server/attention.ts";
import { quarkStates } from "./main-parts.ts";
import { heardOn, testSides } from "./test-connection.ts";

const request = (id: string, title: string, from = "Board"): ConfirmationRequest => ({
  id,
  title,
  rows: [],
  confirmLabel: "Go",
  requester: { id: from.toLowerCase(), installation: from.toLowerCase(), title: from },
  askedAt: 0,
});
/** Matter's agent with these waiting on the person. */
const agent = (
  approvals: SessionView["approvals"],
  questions: SessionView["questions"] = [],
): AgentView => {
  const installed: EngineView = {
    program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
    get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
    install: { state: "installed", version: "1" },
    signIn: { state: "idle" },
  };
  return {
    engines: {
      claude: installed,
      codex: installed,
      opencode: installed,
      pi: installed,
      antigravity: installed,
    },
    session: {
      engine: "claude",
      auth: { state: "signedIn", label: "Claude Max" },
      connection: { state: "ready" },
      options: [],
      running: true,
      queued: [],
      approvals,
      questions,
      commands: [],
    },
  };
};

/** The Dock, the notifications posted, how often the person was drawn to
 * Matter, the sounds played, the cards shown, and where a click took them,
 * told as `told` says. A click is the desk's event, and has been taken once
 * Matter's window came forward. */
const desk = (told: NotifyChoice = "notification") =>
  Effect.gen(function* () {
    const fronted = yield* Queue.unbounded<void>();
    const events = Context.get(yield* Layer.build(DeskEvents.layer), DeskEvents);
    const { sides, heard } = testSides();
    const pushed = (path: string) => heardOn(heard, path).map(([value]) => value);
    const seen = {
      told,
      get sounds() {
        return pushed("matter.onSound");
      },
      get cards() {
        return pushed("matter.onFinished");
      },
      badge: 0,
      attended: 0,
      focused: false,
      notes: [] as { id: string; title: string; body: string; closed: boolean }[],
      get shown() {
        return pushed("matter.onShowWaiting");
      },
      nudged: 0,
      get opened() {
        return pushed("matter.onShowConversation");
      },
    };
    const context = yield* Layer.build(
      Attention.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(AttentionDesk, {
              badge: (count) =>
                Effect.sync(() => {
                  seen.badge = count;
                }),
              notify: (id, note) =>
                Effect.sync(() => void seen.notes.push({ id, ...note, closed: false })),
              close: (id) =>
                Effect.sync(() => {
                  for (const note of seen.notes) if (note.id === id) note.closed = true;
                }),
              attend: Effect.sync(() => {
                seen.attended += 1;
              }),
              nudge: Effect.sync(() => {
                seen.nudged += 1;
              }),
              front: Queue.offer(fronted, undefined),
            }),
            Layer.succeed(DeskEvents, events),
            Layer.succeed(ViewPreferences, {
              value: () => Effect.sync(() => seen.told),
            } as unknown as ViewPreferences["Service"]),
            (yield* quarkStates([])).layer,
            Connections.layer,
          ),
        ),
      ),
    );
    const connections = Context.get(context, Connections);
    // Matter's window, whose focus is the test's to say.
    yield* connections.open("window", {
      ...sides,
      presence: () => ({ visible: true, focused: seen.focused }),
    });
    /** The person clicks a posted notification. */
    const click = (note: { id: string } | undefined) =>
      note
        ? Effect.andThen(
            events.raise.notification({ id: note.id, act: "clicked" }),
            Queue.take(fronted),
          )
        : Effect.void;
    return { seen, notice: Context.get(context, Attention), click, connections };
  });

it.effect("the Dock counts everything waiting, from the queue and the agent alike", () =>
  Effect.gen(function* () {
    const { seen, notice } = yield* desk();
    yield* notice.confirmations([request("a", "Deploy?"), request("b", "Assume admin?")]);
    yield* notice.agent(agent([{ id: "x", askedAt: 0, title: "Run pnpm test", options: [] }]));
    expect(seen.badge).toBe(3);
    yield* notice.confirmations([request("b", "Assume admin?")]);
    expect(seen.badge).toBe(2);
    yield* notice.agent(null);
    yield* notice.confirmations([]);
    expect(seen.badge).toBe(0);
  }),
);

it.effect(
  "what arrives while Matter isn't in front is posted once, and goes when it no longer waits",
  () =>
    Effect.gen(function* () {
      const { seen, notice, click } = yield* desk();
      yield* notice.confirmations([request("a", "Deploy web-app to production?")]);
      expect(seen.notes).toEqual([
        expect.objectContaining({
          title: "Board",
          body: "Deploy web-app to production?",
          closed: false,
        }),
      ]);
      // Still waiting, alongside another: posted once each.
      yield* notice.confirmations([
        request("a", "Deploy web-app to production?"),
        request("b", "Assume admin?"),
      ]);
      expect(seen.notes.map((note) => note.body)).toEqual([
        "Deploy web-app to production?",
        "Assume admin?",
      ]);
      // Each arrival draws the person to Matter, needing no permission a notification does.
      expect(seen.attended).toBe(2);
      yield* notice.confirmations([request("b", "Assume admin?")]);
      expect(seen.notes.map((note) => note.closed)).toEqual([true, false]);
      yield* click(seen.notes[1]);
      expect(seen.shown).toEqual(["b"]);
    }),
);

it.effect(
  "nothing is posted while the person is looking at Matter, nor later for what they saw",
  () =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk();
      seen.focused = true;
      yield* notice.confirmations([request("a", "Deploy?")]);
      seen.focused = false;
      yield* notice.confirmations([request("a", "Deploy?")]);
      expect(seen.notes).toEqual([]);
      yield* notice.agent(agent([{ id: "x", askedAt: 0, title: "Edit check.ts", options: [] }]));
      expect(seen.notes).toEqual([
        expect.objectContaining({ title: "Matter's agent", body: "Edit check.ts" }),
      ]);
      expect(seen.attended).toBe(1);
    }),
);

it.effect("several arriving at once read as one notification, which opens on the oldest", () =>
  Effect.gen(function* () {
    const { seen, notice, click } = yield* desk();
    yield* notice.confirmations([request("a", "Deploy?"), request("b", "Assume admin?")]);
    expect(seen.notes).toEqual([
      expect.objectContaining({ title: "Matter", body: expect.stringContaining("2") }),
    ]);
    yield* click(seen.notes[0]);
    expect(seen.shown).toEqual([null]);
    // It goes only once neither waits.
    yield* notice.confirmations([request("b", "Assume admin?")]);
    expect(seen.notes[0]?.closed).toBe(false);
    yield* notice.confirmations([]);
    expect(seen.notes[0]?.closed).toBe(true);
  }),
);

it.effect(
  "a question the agent asks waits as an approval does: counted, and posted while Matter isn't in front",
  () =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk();
      yield* notice.agent(
        agent([], [{ id: "q", kind: "form", askedAt: 0, message: "Which year?", fields: [] }]),
      );
      expect(seen.badge).toBe(1);
      expect(seen.attended).toBe(1);
      expect(seen.notes.map(({ title, body }) => ({ title, body }))).toEqual([
        { title: "Matter's agent", body: "Which year?" },
      ]);
      yield* notice.agent(agent([]));
      expect(seen.badge).toBe(0);
      expect(seen.notes[0]?.closed).toBe(true);
    }),
);

const said = (id: string, turn: string, text: string, more: object = {}): Entry =>
  ({ kind: "agent", id, at: 2_000, turn, text, engine: "claude", ...more }) as Entry;
const begun = (turn: string, at = 1_500): Entry => ({
  kind: "start",
  id: `s-${turn}`,
  at,
  turn,
  engine: "claude",
});
const ended = (turn: string, outcome: string, at = 2_000): Entry =>
  ({ kind: "turn", id: turn, at, outcome }) as Entry;

test("a turn that ended is told once, with how its answer starts: the engine's marked answer, never a subagent's words", () => {
  const read = endedTurns(1_000);
  expect(
    read([
      begun("t1"),
      said("a1", "t1", "Looking at the lockfile."),
      said("a2", "t1", "## Bumped\nesbuild is 0.25 now.", { final: true }),
      said("a3", "t1", "Subagent chatter", { parent: "task" }),
      said("a4", "t1", "One more thing."),
      ended("t1", "completed"),
    ]),
  ).toEqual([{ id: "t1", answer: "Bumped" }]);
  // Read again whole, as a conversation is after a restart: nothing is news.
  expect(read([ended("t1", "completed")])).toEqual([]);
});

test("a notice starts where the turn's answer starts: the first of its blocks after the last call", () => {
  const read = endedTurns(1_000);
  const call = {
    kind: "tool",
    id: "s:1",
    at: 2_000,
    turn: "t1",
    title: "npm test",
    status: "completed",
    engine: "claude",
  } as Entry;
  expect(
    read([
      begun("t1"),
      said("a1", "t1", "Running the tests."),
      call,
      said("a2", "t1", "All 12 pass."),
      said("a3", "t1", "Nothing else changed."),
      ended("t1", "completed"),
    ]),
  ).toEqual([{ id: "t1", answer: "All 12 pass." }]);
});

test("a turn that ended before reading began, or that the person stopped, is no news", () => {
  const read = endedTurns(1_000);
  expect(
    read([
      begun("old", 400),
      ended("old", "completed", 500),
      begun("t2"),
      ended("t2", "cancelled"),
      begun("t3"),
      ended("t3", "interrupted", 2_100),
    ]),
  ).toEqual([]);
  expect(read([begun("t4", 2_200), ended("t4", "failed", 2_300)])).toEqual([
    { id: "t4", answer: "", failed: "" },
  ]);
  // A message the engine refused started no turn: its end is no news.
  expect(read([ended("t5", "failed", 2_400)])).toEqual([]);
});

test("a clock set back after a turn ended hides no later turn, and a conversation read again whole says nothing twice", () => {
  const read = endedTurns(1_000);
  const turn = (id: string, at: number) => [
    begun(id, at - 10),
    said(`a-${id}`, id, `Answer ${id}`),
    ended(id, "completed", at),
  ];
  expect(read(turn("t1", 5_000)).map((each) => each.id)).toEqual(["t1"]);
  // The clock is corrected back an hour's worth: the next turn ends "earlier".
  expect(read(turn("t2", 4_000)).map((each) => each.id)).toEqual(["t2"]);
  // Read again whole, as after the agent process opened it again.
  expect(read([...turn("t1", 5_000), ...turn("t2", 4_000)])).toEqual([]);
});

test("a turn's record that comes after the turn ended belongs to nothing, and leaves no answer to a later turn", () => {
  const read = endedTurns(1_000);
  expect(
    read([begun("t1"), said("a1", "t1", "Started the build."), ended("t1", "completed")]),
  ).toEqual([{ id: "t1", answer: "Started the build." }]);
  // Its background work reports on its call long after.
  expect(read([said("a2", "t1", "Build finished in the background.")])).toEqual([]);
  expect(
    read([begun("t2", 2_500), said("a3", "t2", "Deployed."), ended("t2", "completed", 2_600)]),
  ).toEqual([{ id: "t2", answer: "Deployed." }]);
});

it.effect(
  "a turn that ends while the person is away counts on the Dock, nudges once and opens its conversation; looking clears it",
  () =>
    Effect.gen(function* () {
      const { seen, notice, click } = yield* desk();
      yield* notice.finished({
        id: "t1",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      });
      expect(seen.badge).toBe(1);
      expect(seen.nudged).toBe(1);
      expect(seen.notes.map((note) => [note.title, note.body])).toEqual([["Claude", "Bumped"]]);
      yield* click(seen.notes[0]);
      expect(seen.opened).toEqual([{ kind: "matter" }]);
      yield* notice.looked;
      expect(seen.badge).toBe(0);
      expect(seen.notes[0]?.closed).toBe(true);
    }),
);

it.effect(
  "a turn that ends while the person looks at Matter posts nothing, and goes to the card",
  () =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk("both");
      seen.focused = true;
      const turn: Finished = {
        id: "t1",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      };
      yield* notice.finished(turn);
      expect(seen.badge).toBe(0);
      expect(seen.notes).toEqual([]);
      expect(seen.sounds).toEqual([]);
      expect(seen.cards).toEqual([
        { id: "t1", from: "Claude", line: "Bumped", conversation: { kind: "matter" } },
      ]);
    }),
);

// Fails if the person's focus is read from Matter's window alone: they watch
// Matter on a paired phone, and the computer posted and counted the turn.
it.effect(
  "a turn that ends while the person looks at a paired page, Matter's window unfocused, goes to the card and is neither posted nor counted",
  () =>
    Effect.gen(function* () {
      const { seen, notice, connections } = yield* desk("both");
      yield* connections.open(
        { device: "phone" },
        testSides({ visible: true, focused: true }).sides,
      );
      yield* notice.finished({
        id: "t1",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      });
      expect(seen.cards).toEqual([
        { id: "t1", from: "Claude", line: "Bumped", conversation: { kind: "matter" } },
      ]);
      expect(seen.notes).toEqual([]);
      expect(seen.sounds).toEqual([]);
      expect(seen.nudged).toBe(0);
      expect(seen.badge).toBe(0);
    }),
);

it.effect.each([
  ["notification", [["Claude", "Bumped"]], [], 1],
  ["sound", [], ["finished"], 1],
  ["both", [["Claude", "Bumped"]], ["finished"], 1],
  ["off", [], [], 0],
] as const)(
  "a turn that ends while the person is away, told as %s",
  ([told, notes, sounds, nudged]) =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk(told);
      yield* notice.finished({
        id: "t1",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      });
      expect(seen.notes.map((note) => [note.title, note.body])).toEqual(notes);
      expect(seen.sounds).toEqual(sounds);
      expect(seen.nudged).toBe(nudged);
      // The Dock counts it whatever the choice, until the person looks.
      expect(seen.badge).toBe(1);
      yield* notice.looked;
      expect(seen.badge).toBe(0);
    }),
);

it.effect.each([
  ["notification", ["Deploy?"], [], 1],
  ["sound", [], ["needs"], 1],
  ["both", ["Deploy?"], ["needs"], 1],
  ["off", [], [], 0],
] as const)(
  "a request that arrives while the person is away, told as %s",
  ([told, notes, sounds, attended]) =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk(told);
      yield* notice.confirmations([request("a", "Deploy?")]);
      expect(seen.notes.map((note) => note.body)).toEqual(notes);
      expect(seen.sounds).toEqual(sounds);
      expect(seen.attended).toBe(attended);
      expect(seen.badge).toBe(1);
      // Still waiting, it is told no second time.
      yield* notice.confirmations([request("a", "Deploy?")]);
      expect(seen.sounds).toEqual(sounds);
    }),
);

it.effect(
  "a turn that failed says it stopped and why in the person's words, and a removed quark's notices go with it",
  () =>
    Effect.gen(function* () {
      const { seen, notice } = yield* desk();
      const [failed] = endedTurns(1_000)([
        begun("t1"),
        {
          kind: "turn",
          id: "t1",
          at: 2_000,
          engine: "codex",
          outcome: "failed",
          reason: turnFailure("codex"),
        },
      ]);
      if (!failed) throw new Error("The failed turn is news");
      yield* notice.finished({
        ...failed,
        from: "Projects · Planner",
        conversation: { kind: "quark", installation: "q1", key: "builder", record: "life-1" },
      });
      yield* notice.finished({
        id: "t2",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      });
      expect(seen.notes[0]?.body).toContain(turnFailure("codex"));
      expect(seen.badge).toBe(2);
      yield* notice.removed((installation) => installation !== "q1");
      expect(seen.notes.map((note) => note.closed)).toEqual([true, false]);
      expect(seen.badge).toBe(1);
    }),
);

const done = (id: string, answer: string): Finished => ({
  id,
  from: "Projects",
  answer,
  conversation: { kind: "quark", installation: "q1", key: "builder", record: "life-1" },
});

/** The quiet wait on the test's clock, and what it told. */
const quietly = Effect.gen(function* () {
  const told: Finished[] = [];
  const context = yield* Layer.build(
    QuietTurns.layer.pipe(
      Layer.provide(
        Layer.succeed(Attention, {
          finished: (turn) => Effect.sync(() => void told.push(turn)),
          looked: Effect.void,
          removed: () => Effect.void,
          confirmations: () => Effect.void,
          agent: () => Effect.void,
        }),
      ),
    ),
  );
  return {
    quiet: Context.get(context, QuietTurns),
    told,
    /** The quiet window passes, as it does when nothing new comes. */
    pass: TestClock.adjust(QUIET_MS),
    advance: (ms: number) => TestClock.adjust(ms),
  };
});

it.effect(
  "a quark's agents handing work between them tell nothing until they have all finished, then tell the last answer once",
  () =>
    Effect.gen(function* () {
      const { quiet, told, pass } = yield* quietly;
      yield* quiet.state("q1", "lead", false);
      // The lead finishes and goes quiet; the writer it handed to starts within the window.
      yield* quiet.ended("q1", done("t1", "Asked the writer"));
      yield* quiet.state("q1", "lead", true);
      yield* quiet.state("q1", "writer", false);
      yield* pass;
      expect(told).toEqual([]);
      yield* quiet.ended("q1", done("t2", "Draft ready"));
      yield* quiet.state("q1", "writer", true);
      expect(told).toEqual([]);
      yield* pass;
      expect(told).toEqual([done("t2", "Draft ready")]);
      // Told once: going quiet again with nothing new tells nothing.
      yield* quiet.state("q1", "writer", true);
      yield* pass;
      expect(told).toHaveLength(1);
    }),
);

it.effect("turns that end together tell once, with the last answer, each quark on its own", () =>
  Effect.gen(function* () {
    const { quiet, told, pass } = yield* quietly;
    yield* quiet.ended("q1", done("t1", "First"));
    yield* quiet.ended("q1", done("t2", "Second"));
    yield* pass;
    expect(told).toEqual([done("t2", "Second")]);
    yield* quiet.state("q2", "other", false);
    yield* quiet.ended("q2", { ...done("t3", "Busy still"), conversation: { kind: "matter" } });
    yield* pass;
    expect(told).toHaveLength(1);
  }),
);

it.effect("an agent deleted while busy, or a quark removed, keeps nothing waiting", () =>
  Effect.gen(function* () {
    const { quiet, told, pass } = yield* quietly;
    yield* quiet.state("q1", "stuck", false);
    yield* quiet.ended("q1", done("t1", "Done"));
    yield* pass;
    expect(told).toEqual([]);
    yield* quiet.gone("q1", "stuck");
    yield* pass;
    expect(told).toEqual([done("t1", "Done")]);
    yield* quiet.ended("q2", {
      ...done("t2", "Gone"),
      conversation: { kind: "quark", installation: "q2", key: "builder", record: "life-1" },
    });
    yield* quiet.keep((source) => source !== "q2");
    yield* pass;
    expect(told).toHaveLength(1);
  }),
);

it.effect(
  "an agent that stays quiet while its background work reports progress doesn't hold the notice back",
  () =>
    Effect.gen(function* () {
      const { quiet, told, advance } = yield* quietly;
      yield* quiet.state("q1", "lead", false);
      yield* quiet.ended("q1", done("t1", "Answered"));
      yield* quiet.state("q1", "lead", true);
      yield* advance(QUIET_MS - 1_000);
      yield* quiet.state("q1", "lead", true);
      yield* advance(1_000);
      expect(told).toEqual([done("t1", "Answered")]);
    }),
);

it.effect(
  "an agent deleted, or one whose reopen failed, holds no notice back, and what it read is forgotten",
  () =>
    Effect.gen(function* () {
      const { quiet, told, pass } = yield* quietly;
      const about = { from: "Projects", conversation: { kind: "matter" } as const };
      yield* quiet.state("q1", "lead", false);
      yield* quiet.heard(
        "q1",
        "writer",
        [begun("t1"), said("a1", "t1", "Draft ready"), ended("t1", "completed")],
        about,
      );
      yield* pass;
      expect(told).toEqual([]);
      // The lead's process died and couldn't open again: it runs nothing, so it is quiet.
      yield* quiet.state("q1", "lead", true);
      yield* pass;
      expect(told.map((turn) => turn.answer)).toEqual(["Draft ready"]);
      // Deleted and made again under the key, the writer reads afresh: its new life's turn is news.
      yield* quiet.gone("q1", "writer");
      yield* quiet.heard(
        "q1",
        "writer",
        [begun("t1", 3_000), said("b1", "t1", "Again"), ended("t1", "completed", 3_100)],
        about,
      );
      yield* pass;
      expect(told.map((turn) => turn.answer)).toEqual(["Draft ready", "Again"]);
    }),
);
