// A helper starts helpers of its own, as T3 Code's children delegate: a flat
// tree, today's rules carried one level down, no cap, and a wait.
import { existsSync } from "node:fs";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect, test, vi } from "vitest";
import { activeTurnStartedAt, headOf, readingOf } from "../src/agent/helper-rows.ts";
import { publicEntries, publicState } from "../src/agent/public-agent.ts";
import { sessionShown } from "../src/agent/view.ts";
import { helperFiles, loadHelper, saveHelper } from "../src/home/helpers.ts";
import { deleteAgent } from "../src/home/quark-agents.ts";
import type { Entry } from "../src/home/transcript.ts";
import { helperHere } from "../src/sdk/agent-entries.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { call, helperHarness, row, startIn } from "./helper-harness.ts";
import { inHome } from "./home.ts";
import { textOf } from "./session-harness.ts";
import { tempFolder } from "./temp-folder.ts";

type H = Effect.Success<ReturnType<typeof helperHarness>>;

const review = { engine: "codex", description: "Review", prompt: "Review it." };
const tests = { engine: "opencode", description: "Tests", prompt: "Run them." };
const question = {
  kind: "agent" as const,
  id: "q1",
  fields: [
    {
      key: "target",
      title: "Which target?",
      kind: "choice" as const,
      required: true,
      options: [
        { value: "linux", title: "Linux" },
        { value: "mac", title: "macOS" },
      ],
    },
  ],
};

/** The tree's agent starts a Codex helper, which starts an OpenCode one in
 * its first turn, still running. */
const tree = Effect.fn(function* (
  h: H,
  first: Record<string, unknown> = review,
  second: Record<string, unknown> = tests,
) {
  const one = (yield* call(h, "sa1", first)).id;
  const child = h.child(one);
  const c1 = yield* child.opened;
  const t1 = yield* Queue.take(c1.prompts);
  const started = yield* startIn(child, c1, t1.turn, "sb1", second);
  return { one, child, c1, t1, started, two: started.id };
});

/** The second helper's harness and its first turn. */
const secondOf = Effect.fn(function* (h: H, two: string) {
  const child = h.child(two);
  const c = yield* child.opened;
  const work = yield* Queue.take(c.prompts);
  return { child, c, work };
});

/** A turn of the tree's agent, running. */
const rootTurn = Effect.fn(function* (h: H, text: string) {
  yield* h.parent.session.send({ text });
  const c = h.connected.current ?? (yield* h.parent.opened);
  h.connected.current = c;
  const p = yield* Queue.take(c.prompts);
  return { c, p };
});

/** Lets a forked call reach where it waits. */
const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

it.effect(
  "a helper starts a helper: its record names its starter, and its end wakes the starter, not the tree's agent",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      expect(t.started.failed).toBe(false);
      expect(h.made.get(t.two)?.record.startedBy).toBe(t.one);
      expect(h.made.get(t.one)?.record.startedBy).toBeUndefined();
      // Its row is its starter's; its task names who gave it.
      yield* t.child.whenEntry(
        (entry) => entry.kind === "tool" && helperHere(entry.subagent?.helper) === t.two,
      );
      const s = yield* secondOf(h, t.two);
      expect(textOf(s.work)).toBe("Run them.");
      const task = (yield* s.child.session.transcript()).find((entry) => entry.kind === "matter");
      expect(task?.kind === "matter" && task.writer).toEqual({
        kind: "helper",
        description: "Review",
      });
      yield* t.child.finish(t.c1, t.t1.turn);
      yield* s.c.emit({ kind: "text", turn: s.work.turn, message: "m1", delta: "All pass." });
      yield* s.child.finish(s.c, s.work.turn);
      const woke = yield* t.child.whenEntry(
        (entry) => entry.kind === "matter" && entry.id.startsWith(`helper:${t.two}:`),
      );
      expect(woke.kind === "matter" && woke.text).toBe('OpenCode subagent "Tests" answered');
      expect(
        (yield* h.parent.session.transcript()).some((entry) =>
          entry.id.startsWith(`helper:${t.two}:`),
        ),
      ).toBe(false);
    }),
);

it.effect.each([
  {
    term: "what it asked",
    first: { ...review, access: "own" },
    second: { ...tests, access: "read" },
    narrow: false,
    kept: "read",
  },
  {
    term: "the tree's bound at its start",
    first: { ...review, access: "own" },
    second: tests,
    narrow: true,
    kept: "asks",
  },
  {
    term: "its starter's mode at its start",
    first: { ...review, access: "asks" },
    second: tests,
    narrow: false,
    kept: "asks",
  },
])("a helper's helper keeps the narrowest at its start: $term", ({ first, second, narrow, kept }) =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "own" });
    const one = (yield* call(h, "sa1", first)).id;
    const child = h.child(one);
    const c1 = yield* child.opened;
    const t1 = yield* Queue.take(c1.prompts);
    // The person narrows the tree to Asks while the first helper's turn runs.
    if (narrow) {
      yield* h.parent.session.setMode("default");
      yield* h.parent.whenView((view) => view.mode?.current === "default");
    }
    const started = yield* startIn(child, c1, t1.turn, "sb1", second);
    expect(started.failed).toBe(false);
    expect(h.made.get(started.id)?.record.access).toBe(kept);
  }),
);

it.effect(
  "a helper's helper asking for more than its starter runs in is refused, naming the bound",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const t = yield* tree(h, { ...review, access: "asks" }, { ...tests, access: "own" });
      expect(t.started).toMatchObject({
        failed: true,
        text: expect.stringContaining("SUBAGENT_ACCESS_REFUSED"),
      });
      expect(h.made.size).toBe(1);
    }),
);

it.effect(
  "the tree's mode narrowed afterwards holds a second-level helper's next prompt as it holds a first-level one's",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const t = yield* tree(h);
      const s = yield* secondOf(h, t.two);
      expect(s.c.start.mode).toBe("full-access");
      yield* s.child.finish(s.c, s.work.turn);
      // The person narrows the tree to Plan; the first helper sends more.
      yield* h.parent.session.setMode("plan");
      yield* h.parent.whenView((view) => view.mode?.current === "plan");
      const sent = yield* t.child.session.subagent({
        tool: "send",
        input: { subagent: t.two, message: "Again." },
      });
      expect(sent.failed).toBe(false);
      const next = yield* Queue.take(s.c.prompts);
      expect(textOf(next)).toBe("Again.");
      expect((yield* s.child.session.view).mode?.current).toBe("plan");
    }),
);

it.effect("a helper's question is its starter's to answer, never the tree's agent's", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    const s = yield* secondOf(h, t.two);
    yield* Effect.forkScoped(s.c.host.ask(question));
    const asked = yield* s.child.whenView((view) => view.questions.length === 1);
    const id = asked.questions[0]?.id ?? "";
    const answers = { question: id, answers: { target: "linux" } };
    const refused = yield* h.parent.session.subagent({ tool: "answer", input: answers });
    expect(JSON.parse(refused.text).code).toBe("SUBAGENT_QUESTION_GONE");
    const answered = yield* t.child.session.subagent({ tool: "answer", input: answers });
    expect(answered).toEqual({ text: "Answered the subagent's question.", failed: false });
  }),
);

it.effect("a ninth and a twentieth helper start: no cap", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    for (let i = 0; i < 20; i++) {
      const started = yield* call(h, `sa${i}`, review);
      expect(started.id, `start ${i + 1}`).toMatch(/^[0-9a-f]{32}$/);
      yield* Queue.take((yield* h.child(started.id).opened).prompts);
    }
    expect(h.made.size).toBe(20);
  }),
);

it.effect("after a restart, a second-level helper's end still reaches its starter", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    yield* secondOf(h, t.two);
    // Matter quits while both work.
    yield* h.closeChild(t.two, true);
    yield* h.closeChild(t.one, true);
    yield* h.helpers.resume({ kind: "matter" }, yield* h.parent.session.transcript());
    const two = yield* h.whenOpen(t.two);
    const c = yield* two.opened;
    const carried = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: carried.turn, message: "m2", delta: "All pass." });
    yield* two.finish(c, carried.turn);
    const one = yield* h.whenOpen(t.one);
    yield* one.whenEntry(
      (entry) => entry.kind === "matter" && entry.id.startsWith(`helper:${t.two}:`),
    );
  }),
);

it.effect(
  "a wait answers with the end's words; the end comes as no message, and reads as its row where it came",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const turn = yield* rootTurn(h, "Wait for it");
      const waiting = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: {} }),
      );
      yield* settle;
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Looks fine." });
      yield* child.finish(c, work.turn);
      const answer = yield* Fiber.join(waiting);
      expect(answer.failed).toBe(false);
      expect(answer.text).toMatch(/^Codex subagent "Review" answered\n\n<result>\n/);
      expect(answer.text).toContain("Looks fine.");
      yield* h.parent.finish(turn.c, turn.p.turn);
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      yield* settle;
      // Kept as never sent, so it is told once; the person reads how it ended
      // where it came, as the agent read it in the wait's answer.
      expect(
        h.parent
          .of("matter")
          .filter((entry) => entry.report === row("sa1"))
          .map((entry) => entry.delivery.state),
      ).toEqual(["carried"]);
      expect(
        publicEntries(yield* h.parent.session.transcript()).filter(
          (entry) => entry.kind === "message" && entry.report === row("sa1"),
        ),
      ).toMatchObject([
        { delivery: { state: "accepted" }, ended: { state: "done", line: "Looks fine." } },
      ]);
      expect(Option.isNone(yield* Queue.poll(turn.c.prompts))).toBe(true);
    }),
);

it.effect("a wait answers with a question its helper asks it", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const c = yield* h.child(id).opened;
    yield* Queue.take(c.prompts);
    yield* rootTurn(h, "Wait for it");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: { subagents: [id] } }),
    );
    yield* settle;
    yield* Effect.forkScoped(c.host.ask(question));
    const answer = yield* Fiber.join(waiting);
    expect(answer.text).toMatch(/^Your subagent "Review" has a question/);
    expect(answer.text).toContain("1 still at work: wait again with matter_subagent_wait.");
    // Kept as never sent, so it is told once.
    const kept = yield* h.parent.whenEntry((entry) => entry.id.startsWith("helper-question:"));
    expect(kept.kind === "matter" && kept.delivery.state).toBe("carried");
  }),
);

it.effect("a wait whose time is up names each still at work", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* rootTurn(h, "Wait a second");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: { seconds: 1 } }),
    );
    yield* settle;
    yield* TestClock.adjust("2 seconds");
    const answer = yield* Fiber.join(waiting);
    expect(answer.text.split("\n\n")).toEqual([
      "No answer within 1 s.",
      expect.stringMatching(/^"Review" on Codex .*: working for \d+s: Thinking\.$/),
      "1 still at work: wait again with matter_subagent_wait.",
    ]);
  }),
);

test("headOf includes elapsed work time only for confirmed working runs, and never while waiting or remote", () => {
  const start = 1_700_000_000_000;
  const base = {
    helper: "h1",
    description: "Audit",
    runs: { engine: "claude" as const, model: "Opus", access: "Read" },
    startedAt: start,
  };
  expect(
    headOf(
      '"Audit"',
      { ...base, state: "running", summary: "Running tests" },
      [],
      start,
      start + 80 * 60_000,
    ),
  ).toBe('"Audit" on Claude (Opus, Read): working for 1h 20m: Running tests.');
  expect(headOf('"Audit"', { ...base, state: "running" }, [], start, start + 47_000)).toBe(
    '"Audit" on Claude (Opus, Read): working for 47s.',
  );
  // Waiting for an approval on another computer: says waiting for the person with no timer.
  expect(
    headOf(
      '"Audit" (on Mac)',
      { ...base, state: "running", asks: "approval" },
      [],
      undefined,
      start + 80 * 60_000,
    ),
  ).toBe('"Audit" (on Mac) on Claude (Opus, Read): waiting for the person: pending approval.');
  // Working on another computer (no local workingSince): shows no timer.
  expect(
    headOf(
      '"Audit" (on Mac)',
      { ...base, state: "running", summary: "Working" },
      [],
      undefined,
      start + 80 * 60_000,
    ),
  ).toBe('"Audit" (on Mac) on Claude (Opus, Read): working: Working.');
  // Waiting on its own subagents: no timer.
  expect(
    headOf(
      '"Audit"',
      { ...base, state: "running", waits: true, summary: "Waiting" },
      [],
      start,
      start + 80 * 60_000,
    ),
  ).toBe('"Audit" on Claude (Opus, Read): working: Waiting.');
  expect(
    headOf(
      '"Audit"',
      { ...base, state: "running", unheard: "unreachable", summary: "Working" },
      [],
      start,
      start + 80 * 60_000,
    ),
  ).toBe('"Audit" on Claude (Opus, Read): working: Working.');
  expect(headOf('"Audit"', { ...base, state: "done" }, [], start, start + 80 * 60_000)).toBe(
    '"Audit" on Claude (Opus, Read): done.',
  );
});

test("queued or sending turns before the engine confirms start accrue no working time", () => {
  const start = 1_700_000_000_000;
  const view = sessionShown(null, "codex");
  if (!view) throw new Error("No view");
  const priorFailed: Entry[] = [
    { kind: "start", id: "s1", at: start, turn: "t1", engine: "codex" },
    {
      kind: "turn",
      id: "t1",
      at: start + 5_000,
      engine: "codex",
      outcome: "failed",
      reason: "limit",
    },
  ];
  const queued = {
    kind: "matter" as const,
    id: "m1",
    at: start + 3_600_000,
    text: "Try again.",
    delivery: { state: "queued" as const, position: [0] },
  };
  // Queued turn not started by engine yet: no active turn start and no timer in read.
  expect(activeTurnStartedAt({ running: false }, priorFailed)).toBeUndefined();
  const queuedRead = readingOf(
    { helper: "h1", description: "Review", resumed: false },
    { ...view, running: false, queued: [queued] },
    priorFailed,
    undefined,
    start + 3_600_000 + 30_000,
  );
  expect(queuedRead?.text.split("\n\n")[0]).not.toContain("working for ");
  // Sending state (view.running true) before engine writes the new turn's start: still no timer.
  expect(activeTurnStartedAt({ running: true }, priorFailed)).toBeUndefined();
  const sendingRead = readingOf(
    { helper: "h1", description: "Review", resumed: false },
    { ...view, running: true, queued: [] },
    priorFailed,
    undefined,
    start + 3_600_000 + 30_000,
  );
  expect(sendingRead?.text.split("\n\n")[0]).not.toContain("working for ");
  // Once the engine confirms the resumed turn started, both read and activeTurnStartedAt use it.
  const resumed: Entry[] = [
    ...priorFailed,
    { kind: "start", id: "s2", at: start + 3_600_000, turn: "t2", engine: "codex" },
  ];
  expect(activeTurnStartedAt({ running: true }, resumed)).toBe(start + 3_600_000);
  const runningRead = readingOf(
    { helper: "h1", description: "Review", resumed: false },
    { ...view, running: true, queued: [] },
    resumed,
    undefined,
    start + 3_600_000 + 17_000,
  );
  expect(runningRead?.text.split("\n\n")[0]).toContain("working for 17s:");
});

it.effect(
  "matter_subagent_read list and named read agree on the resumed run's time after a failure and an hour's gap",
  () =>
    Effect.gen(function* () {
      const start = 1_700_000_000_000;
      let clock = start;
      const spy = vi.spyOn(Date, "now").mockImplementation(() => clock);
      try {
        const h = yield* helperHarness();
        const id = (yield* call(h, "sa1", review)).id;
        const child = h.child(id);
        const c = yield* child.opened;
        const first = yield* Queue.take(c.prompts);
        yield* settle;
        clock = start + 80 * 60_000;
        const listedBefore = yield* h.parent.session.subagent({ tool: "read", input: {} });
        expect(listedBefore.text.split("\n")[0]).toMatch(
          /^"Review" on Codex .*: working for 1h 20m: Thinking\.$/,
        );
        const readBefore = yield* h.parent.session.subagent({
          tool: "read",
          input: { subagent: "Review" },
        });
        expect(readBefore.text.split("\n\n")[0]).toMatch(
          /^"Review" on Codex .*: working for 1h 20m: Thinking\.$/,
        );
        // First run fails, then an hour passes, then it is resumed and runs 17s.
        yield* c.emit({
          kind: "turn-ended",
          turn: first.turn,
          end: { outcome: "failed", cause: "usageLimit" },
        });
        yield* child.whenView((view) => !view.running);
        clock += 60 * 60_000;
        yield* h.parent.session.subagent({
          tool: "send",
          input: { subagent: "Review", message: "Continue." },
        });
        const second = yield* Queue.take(c.prompts);
        yield* child.whenEntry((entry) => entry.kind === "start" && entry.turn === second.turn);
        clock += 17_000;
        const listedAfter = yield* h.parent.session.subagent({ tool: "read", input: {} });
        const readAfter = yield* h.parent.session.subagent({
          tool: "read",
          input: { subagent: "Review" },
        });
        expect(listedAfter.text.split("\n")[0]).toMatch(
          /^"Review" on Codex .*: working for 17s: Thinking\.$/,
        );
        expect(readAfter.text.split("\n\n")[0]).toMatch(
          /^"Review" on Codex .*: working for 17s: Thinking\.$/,
        );
      } finally {
        spy.mockRestore();
      }
    }),
);

it.effect("a wait with none at work answers at once", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* child.finish(c, work.turn);
    yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
    const answer = yield* h.parent.session.subagent({ tool: "wait", input: {} });
    expect(answer).toEqual({
      text: "None of them is at work: read what one said with matter_subagent_read.",
      failed: false,
    });
  }),
);

it.effect("a wait the person's Stop cut off leaves the end to come as a message", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* rootTurn(h, "Wait for it");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: {} }),
    );
    yield* settle;
    yield* h.parent.session.stop();
    yield* h.parent.whenView((view) => !view.running);
    yield* child.finish(c, work.turn);
    yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
    expect(waiting.pollUnsafe()).toBeUndefined();
    yield* Fiber.interrupt(waiting);
  }),
);

test("a removal takes every level: a helper's helper lives in its tree's folder", async () => {
  const home = await tempFolder("helper-tree");
  const parent = {
    kind: "quark",
    installation: "inst",
    key: "thread",
    record: "r".repeat(32),
  } as const;
  const first = { kind: "helper", parent, helper: "a".repeat(32) } as const;
  const second = { kind: "helper", parent, helper: "b".repeat(32) } as const;
  await inHome(home, saveHelper(home, first, { call: "c1", description: "Review" }));
  await inHome(
    home,
    saveHelper(home, second, { call: "c2", description: "Tests", startedBy: first.helper }),
  );
  expect(await inHome(home, loadHelper(home, second))).toMatchObject({ startedBy: first.helper });
  await inHome(home, deleteAgent(home, "inst", "thread"));
  expect(existsSync(helperFiles(home, first).folder)).toBe(false);
  expect(existsSync(helperFiles(home, second).folder)).toBe(false);
});

it.effect(
  "a helper whose own helper works reads at work: its row, its tree's status and a wait; its own turn's end is told once",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      const s = yield* secondOf(h, t.two);
      // Its own turn ends saying nothing while its helper works: told nothing,
      // and it stays at work.
      yield* t.child.finish(t.c1, t.t1.turn);
      const pc = h.connected.current;
      if (!pc) throw new Error("No parent connection");
      yield* t.child.whenView((view) => view.helpersWorking === true && !view.running);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "running",
      );
      expect((yield* h.parent.session.view).helpersWorking).toBe(true);
      const waiting = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: { seconds: 1 } }),
      );
      yield* settle;
      yield* TestClock.adjust("2 seconds");
      expect((yield* Fiber.join(waiting)).text).toContain(
        "1 still at work: wait again with matter_subagent_wait.",
      );
      // Its helper's end wakes it; that turn's end is told, and it settles.
      yield* s.child.finish(s.c, s.work.turn);
      const woke = yield* Queue.take(t.c1.prompts);
      yield* t.child.finish(t.c1, woke.turn);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.state === "done",
      );
      yield* h.parent.whenView((view) => !view.helpersWorking);
      const told = (yield* h.parent.session.transcript()).filter(
        (entry) => entry.kind === "matter" && entry.report === row("sa1"),
      );
      expect(told.map((entry) => entry.kind === "matter" && entry.text)).toEqual([
        'Codex subagent "Review" ended without a final reply',
      ]);
    }),
);

it.effect("an end a wait told stays told after its helper is opened again", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    const turn = yield* rootTurn(h, "Wait for it");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: {} }),
    );
    yield* settle;
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Unique reply." });
    yield* child.finish(c, work.turn);
    expect((yield* Fiber.join(waiting)).text).toContain("Unique reply.");
    yield* h.parent.finish(turn.c, turn.p.turn);
    // What it told lived in memory: gone as it closes. Opened again, it reads every turn anew.
    yield* h.closeChild(id, false);
    yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
    yield* h.whenOpen(id);
    yield* settle;
    expect(
      h.parent
        .of("matter")
        .filter((entry) => entry.report === row("sa1"))
        .map((entry) => entry.delivery.state),
    ).toEqual(["carried"]);
    expect(Option.isNone(yield* Queue.poll(turn.c.prompts))).toBe(true);
  }),
);

it.effect("every wait for a helper is answered by its end, which is told once", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* rootTurn(h, "Wait for it, twice");
    const waits = yield* Effect.forEach([{}, { subagents: [id] }], (input) =>
      Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input })),
    );
    yield* settle;
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Both hear it." });
    yield* child.finish(c, work.turn);
    for (const waiting of waits)
      expect((yield* Fiber.join(waiting)).text).toMatch(/^Codex subagent "Review" answered/);
    yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
    expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toHaveLength(1);
  }),
);

it.effect.each([0, 1])(
  "a wait whose time is up as its helper ends tells the end once, by its answer or a message (%s)",
  (order) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      yield* rootTurn(h, "Wait a second");
      const waiting = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: { seconds: 1 } }),
      );
      yield* settle;
      const end = child.finish(c, work.turn);
      const time = TestClock.adjust("1 second");
      yield* Effect.all(order ? [end, time] : [time, end], { concurrency: "unbounded" });
      const answer = yield* Fiber.join(waiting);
      yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
      const kept = h.parent.of("matter").filter((entry) => entry.report === row("sa1"));
      const byWait = answer.text.startsWith('Codex subagent "Review" ended without a final reply');
      expect(kept).toHaveLength(1);
      // Told by the wait: kept as never sent. Not: the message went.
      expect(kept[0]?.delivery.state === "carried").toBe(byWait);
    }),
);

it.effect("a tree that closes answers its waits as stopped", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* rootTurn(h, "Wait for it");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: {} }),
    );
    yield* settle;
    yield* h.helpers.endWaits({ kind: "matter" }, "Code was turned off");
    expect(yield* Fiber.join(waiting)).toEqual({
      text: "Stopped waiting: Code was turned off.",
      failed: false,
    });
  }),
);

it.effect("a turn in Matter's wait for its helpers stands waiting, and working once it ends", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* rootTurn(h, "Wait for it");
    const standing = Effect.map(h.parent.session.view, (view) =>
      agentStandingOf(publicState(view, false)),
    );
    expect(yield* standing).toBe("working");
    const waiting = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: {} }),
    );
    yield* settle;
    expect(yield* standing).toBe("waiting");
    yield* h.helpers.endWaits({ kind: "matter" }, "Code was turned off");
    yield* Fiber.join(waiting);
    expect(yield* standing).toBe("working");
  }),
);

it.effect.each(["cancelled", "failed", "completed"] as const)(
  "a helper wait belongs to the turn that ended %s, not the turn its report starts",
  (outcome) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const turn = yield* rootTurn(h, "Wait for it");
      // The cross-process tool request remains pending after its turn stops.
      const waiting = yield* Effect.forkScoped(
        h.parent.session.subagent({ tool: "wait", input: {} }),
      );
      yield* h.parent.whenView((view) => view.blocked === true);
      if (outcome === "cancelled") yield* h.parent.session.stop();
      else yield* turn.c.emit({ kind: "turn-ended", turn: turn.p.turn, end: { outcome } });
      yield* h.parent.whenEntry((entry) => entry.kind === "turn" && entry.id === turn.p.turn);
      yield* child.finish(c, work.turn);
      yield* Queue.take(turn.c.prompts);
      const view = yield* h.parent.whenView((view) => view.running && !view.helpersWorking);
      expect(waiting.pollUnsafe()).toBeUndefined();
      expect(view.blocked).toBeUndefined();
      expect(agentStandingOf(publicState(view, false))).toBe("working");
    }),
);

it.effect.each([
  { engine: "OpenCode", title: "matter_matter_subagent_wait" },
  { engine: "Pi", title: "mcp__matter_0f3a9c__matter_subagent_wait" },
])("a helper's line names Matter's tool by its title on $engine", ({ title }) =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const c = yield* h.child(id).opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "tool",
      turn: work.turn,
      call: "w1",
      report: {
        title,
        status: "in_progress",
        mcp: { server: MATTER_SERVER, tool: MATTER_TOOLS.subagentWait },
      },
    });
    const drawn = yield* h.parent.whenEntry(
      (entry) =>
        entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.summary !== undefined,
    );
    expect(drawn.kind === "tool" && drawn.subagent?.summary).toBe("Wait for subagents");
  }),
);

it.effect(
  "a helper's line says Thinking once its engine took the task, a command it runs as one line, and Thinking again after",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const c = yield* h.child(id).opened;
      const work = yield* Queue.take(c.prompts);
      const says = (summary: string) =>
        h.parent.whenEntry(
          (entry) =>
            entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.summary === summary,
        );
      yield* says("Thinking");
      const script = 'for f in /tmp/look8/*; do\n  wc -l < "$f"\ndone';
      const step = { title: script, toolKind: "execute" as const, input: script };
      yield* c.emit({
        kind: "tool",
        turn: work.turn,
        call: "b1",
        report: { ...step, status: "in_progress" },
      });
      yield* says("Running for f in /tmp/look8/*; do …");
      yield* c.emit({
        kind: "tool",
        turn: work.turn,
        call: "b1",
        report: { ...step, status: "completed" },
      });
      yield* says("Thinking");
    }),
);

it.effect("a helper's line keeps a step still in hand when a newer one has ended beside it", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const c = yield* h.child(id).opened;
    const work = yield* Queue.take(c.prompts);
    const says = (summary: string) =>
      h.parent.whenEntry(
        (entry) =>
          entry.kind === "tool" && entry.id === row("sa1") && entry.subagent?.summary === summary,
      );
    const build = { title: "pnpm build", toolKind: "execute" as const, input: "pnpm build" };
    const read = { title: "Read notes.md", toolKind: "read" as const };
    yield* c.emit({
      kind: "tool",
      turn: work.turn,
      call: "b1",
      report: { ...build, status: "in_progress" },
    });
    yield* c.emit({
      kind: "tool",
      turn: work.turn,
      call: "b2",
      report: { ...read, status: "in_progress" },
    });
    yield* says("Read notes.md");
    yield* c.emit({
      kind: "tool",
      turn: work.turn,
      call: "b2",
      report: { ...read, status: "completed" },
    });
    yield* says("Running pnpm build");
  }),
);

it.effect(
  "a second-level helper's ask waits over the tree's box on the row of the helper above it",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      const s = yield* secondOf(h, t.two);
      yield* Effect.forkScoped(s.c.host.ask(question));
      const view = yield* h.parent.whenView(
        (now) => now.helpers?.some((asks) => asks.helper === t.two) === true,
      );
      const asks = view.helpers?.find((each) => each.helper === t.two);
      // Its own name, its own conversation, and the tree's row it is under.
      expect(asks).toMatchObject({ name: "Tests", call: row("sa1") });
      expect(asks?.address).toEqual({ kind: "helper", parent: { kind: "matter" }, helper: t.two });
    }),
);
