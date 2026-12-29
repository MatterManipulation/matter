// A helper starts helpers of its own: a flat tree, today's rules carried one
// level down, no cap, and a wait.
import { existsSync } from "node:fs";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect, test, vi } from "vitest";
import type { Steer, SteerOutcome } from "../src/agent/drivers/engine.ts";
import { activeTurnStartedAt, headOf, readingOf } from "../src/agent/helper-rows.ts";
import { publicEntries, publicState } from "../src/agent/public-agent.ts";
import { sessionShown } from "../src/agent/view.ts";
import { helperFiles, loadHelper, saveHelper } from "../src/home/helpers.ts";
import { deleteAgent } from "../src/home/quark-agents.ts";
import type { Entry, MessageDraft } from "../src/home/transcript.ts";
import { helperHere } from "../src/sdk/agent-entries.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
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
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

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

const read = (h: H, subagent: string, before?: string) =>
  h.parent.session.subagent({
    tool: "read",
    input: { subagent, ...(before === undefined ? {} : { before }) },
  });

it.effect("a helper read never leaks raw tool output or the helper's ID", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "tool",
      turn: work.turn,
      call: "t1",
      report: { title: "Read README.md", status: "completed", output: "secret file text" },
    });
    yield* child.whenEntry((entry) => entry.kind === "tool");
    const working = yield* read(h, id);
    expect(working.failed).toBe(false);
    expect(working.text).not.toContain(id);
    expect(working.text).toContain("- Read README.md (completed)");
    expect(working.text).not.toContain("secret file text");
  }),
);

it.effect(
  "a long conversation is read a page at a time, newest last, with one cursor for earlier ones",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      for (let i = 0; i < 40; i++)
        yield* c.emit({
          kind: "tool",
          turn: work.turn,
          call: `t${i}`,
          report: { title: `Step ${i}`, status: "completed" },
        });
      yield* child.whenEntry((entry) => entry.kind === "tool" && entry.title === "Step 39");
      const latest = (yield* read(h, id)).text;
      expect(latest).toContain("- Step 39 (completed)");
      expect(latest).not.toContain("- Step 9 (completed)");
      const cursor = /before "([^"]+)"/.exec(latest)?.[1] ?? "";
      const earlier = (yield* read(h, id, cursor)).text;
      expect(earlier).toContain("**Your message:** Review it.");
      expect(earlier).toContain("- Step 9 (completed)");
      expect(earlier).not.toContain("- Step 39 (completed)");
      expect(earlier).not.toContain("Earlier lines");
      expect(yield* read(h, id, "no-such-line")).toMatchObject({
        failed: true,
        text: expect.stringContaining("SUBAGENT_INPUT"),
      });
    }),
);

it.effect(
  "a read stays within what an agent can afford: a long entry comes in pieces, what is earlier behind the cursor",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      for (let i = 0; i < 30; i++)
        yield* c.emit({
          kind: "text",
          turn: work.turn,
          message: `m${i}`,
          delta: `Reply ${i}: ${"long ".repeat(40_000)}`,
        });
      yield* child.finish(c, work.turn);
      yield* child.whenView((view) => !view.running);
      const latest = (yield* read(h, id)).text;
      expect(Buffer.byteLength(latest, "utf8")).toBeLessThanOrEqual(13_000);
      expect(latest).not.toContain("Reply 29");
      const cursor = /before "([^"]+)"/.exec(latest)?.[1];
      expect(cursor).toBeDefined();
      const earlier = (yield* read(h, id, cursor)).text;
      expect(Buffer.byteLength(earlier, "utf8")).toBeLessThanOrEqual(13_000);
      expect(earlier).not.toBe(latest);
    }),
);

type Report = Extract<MessageDraft, { kind: "matter" }>;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
/** `size` bytes of words, none of them the same, some of more than one byte. */
const words = (size: number) => {
  let text = "";
  for (let n = 0; bytes(text) < size; n++) text += `€€€€€€€€${n} `;
  while (bytes(text) > size) text = [...text].slice(0, -1).join("");
  return text + "x".repeat(size - bytes(text));
};
const started = Effect.fn(function* (options: Parameters<typeof helperHarness>[0] = {}) {
  const h = yield* helperHarness(options);
  const id = (yield* call(h, "sa1", review)).id;
  const child = h.child(id);
  const c = yield* child.opened;
  const work = yield* Queue.take(c.prompts);
  const answers = (turn: string, text: string) =>
    Effect.andThen(
      c.emit({ kind: "text", turn, message: `m-${turn}`, delta: text }),
      child.finish(c, turn),
    );
  return { h, id, child, c, work, answers };
});
const waits = Effect.fn(function* (h: H) {
  yield* h.parent.session.send({ text: "Wait for it" });
  const p = yield* Queue.take((h.connected.current ?? (yield* h.parent.opened)).prompts);
  const waiting = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
  yield* settle;
  return { waiting, turn: p.turn };
});
const told = (h: H, id: string, turn: string) =>
  h.parent.whenEntry((entry) => entry.id === `helper:${id}:${turn}`);
const reports = (h: H) =>
  h.parent
    .of("matter")
    .filter((entry) => entry.report === row("sa1"))
    .map((entry) => entry.delivery.state);

it.effect("a wait dropped mid-call leaves its helper's report to come as a message, once", () =>
  Effect.gen(function* () {
    const { h, id, work, answers } = yield* started();
    const { waiting } = yield* waits(h);
    yield* Fiber.interrupt(waiting);
    yield* answers(work.turn, "All green.");
    const message = yield* told(h, id, work.turn);
    expect(message.kind === "matter" && message.data).toContain("All green.");
    yield* settle;
    expect(reports(h)).toHaveLength(1);
    expect(reports(h)).not.toContain("carried");
  }),
);

it.effect("a wait dropped as its report is kept for it leaves the report to a message", () =>
  Effect.gen(function* () {
    const { h, work, answers } = yield* started();
    const { waiting } = yield* waits(h);
    const keeping = yield* Deferred.make<void>();
    const go = Promise.withResolvers<void>();
    h.parent.disk.beforeAppend = async (text) => {
      if (!text.includes('"carried"')) return;
      Deferred.doneUnsafe(keeping, Effect.void);
      await go.promise;
    };
    yield* Effect.forkScoped(answers(work.turn, "All green."));
    yield* Deferred.await(keeping);
    yield* Fiber.interrupt(waiting);
    go.resolve();
    const message = yield* h.parent.whenEntry(
      (entry) =>
        entry.kind === "matter" &&
        entry.report === row("sa1") &&
        entry.delivery.state !== "carried",
    );
    expect(message.kind === "matter" && message.data).toContain("All green.");
    // Its row shows where it was told once.
    expect(
      h.parent.of("matter").filter((entry) => entry.report === row("sa1") && entry.ended),
    ).toHaveLength(1);
  }),
);

const LINE = /^"Review" on Codex \(.+\): done\.\n\n€+0 .+\n\nRead it with matter_subagent_read\.$/s;

it.effect.each(["message", "wait", "computer"] as const)(
  "a report of 16,000 bytes arrives whole, one more byte as its line: by %s",
  (by) =>
    Effect.gen(function* () {
      for (const size of [16_000, 16_001]) {
        const far: Report[] = [];
        const { h, id, work, answers } = yield* started(
          by === "computer" ? { told: (message) => Effect.sync(() => void far.push(message)) } : {},
        );
        const report = words(size);
        const waited = by === "wait" ? yield* waits(h) : undefined;
        yield* answers(work.turn, report);
        yield* settle;
        const said = waited
          ? (yield* Fiber.join(waited.waiting)).text
          : yield* Effect.gen(function* () {
              const message = by === "computer" ? far[0] : yield* told(h, id, work.turn);
              if (message?.kind !== "matter") throw new Error("Not told");
              return `${message.text}\n\n${message.data}`;
            });
        expect(said).toMatch(/^Codex subagent "Review" answered\n/);
        if (size === 16_000) expect(said).toContain(report);
        else {
          expect(said).not.toContain(report);
          expect(bytes(said)).toBeLessThan(4_000);
          if (by !== "wait") expect(said.slice(said.indexOf("\n\n") + 2)).toMatch(LINE);
          else expect(said).toContain("Read it with matter_subagent_read.");
        }
      }
    }),
);

it.effect("a 40 KB report reads whole, byte for byte, through its pages", () =>
  Effect.gen(function* () {
    const { h, id, child, work, answers } = yield* started();
    const report = words(40_960);
    yield* answers(work.turn, report);
    yield* child.whenView((view) => !view.running);
    const pages: string[] = [];
    let before: string | undefined;
    do {
      const { text } = yield* read(h, id, before);
      expect(bytes(text)).toBeLessThanOrEqual(13_000);
      const cursor = /^Earlier lines: read again with before "([^"]+)"\.$/m.exec(text);
      // Between its head, or its cursor, and how to message it.
      const from = text.indexOf("\n\n", cursor ? text.indexOf(cursor[0]) : 0) + 2;
      pages.unshift(text.slice(from, text.lastIndexOf("\n\nMessage it with ")));
      before = cursor?.[1];
    } while (before !== undefined && pages.length < 10);
    const whole = pages.join("");
    expect(pages.length).toBeGreaterThan(3);
    expect(whole).toBe(`**Your message:** Review it.\n\n**It:** ${report}`);
  }),
);

type Session = H["parent"];
const joined: SteerOutcome = { kind: "joined" };

const steering = Effect.fn(function* (holds: boolean) {
  const order: string[] = [];
  const takes = yield* Deferred.make<SteerOutcome>();
  const script = {
    session: () =>
      Effect.succeed({
        steer: (input: Steer) =>
          Effect.gen(function* () {
            order.push("sent");
            yield* settle;
            order.push("has it");
            if (!holds) return { kind: "joined" as const };
            if (input.held) yield* input.held;
            const outcome = yield* Deferred.await(takes);
            order.push("taken");
            return outcome;
          }),
      }),
  };
  return { order, takes, script };
});

const waitsIn = Effect.fn(function* (on: Session, order: string[], inputs: object[] = [{}]) {
  const waits = yield* Effect.forEach(inputs, (input) =>
    Effect.forkScoped(
      Effect.tap(on.session.subagent({ tool: "wait", input }), () =>
        Effect.sync(() => void order.push("answer")),
      ),
    ),
  );
  yield* settle;
  for (const each of waits) expect(each.pollUnsafe()).toBeUndefined();
  return waits;
});
const writes = (on: Session, text = "Skip the docs.") =>
  Effect.andThen(on.session.send({ text }), Effect.repeat(settle, { times: 3 }));
const SAYS =
  /^The person wrote to you\.\n\n"Review" on Codex .*: working for \d+s: .*\n\n1 still at work/;

it.effect.each(["holds it for the next step", "takes it at once"] as const)(
  "a message of the person's ends the wait once, after the engine that %s has it",
  (how) =>
    Effect.gen(function* () {
      const { order, takes, script } = yield* steering(how === "holds it for the next step");
      const h = yield* helperHarness({ parentScript: script });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const turn = yield* rootTurn(h, "Wait for it");
      const [wait] = yield* waitsIn(h.parent, order);
      yield* writes(h.parent);
      expect(wait?.pollUnsafe()).toBeDefined();
      if (wait) expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
      expect(order).toEqual(["sent", "has it", "answer"]);
      // The agent then reads it, in the same turn.
      yield* Deferred.succeed(takes, joined);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "user" &&
          entry.text === "Skip the docs." &&
          entry.delivery.state === "accepted" &&
          entry.delivery.turn === turn.p.turn,
      );
      // Its helper works on, and its report comes as a message.
      expect((yield* child.session.view).running).toBe(true);
      yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "All green." });
      yield* child.finish(c, work.turn);
      const toldEntry = yield* h.parent.whenEntry(
        (entry) => entry.id === `helper:${id}:${work.turn}`,
      );
      expect(toldEntry.kind === "matter" && toldEntry.delivery.state).not.toBe("carried");
      expect(toldEntry.kind === "matter" && toldEntry.data).toContain("All green.");
    }),
);

it.effect("both waits of a conversation are answered", () =>
  Effect.gen(function* () {
    const { order, script } = yield* steering(true);
    const h = yield* helperHarness({ parentScript: script });
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* rootTurn(h, "Wait for it");
    const waitsList = yield* waitsIn(h.parent, order, [{}, { subagents: [id] }]);
    yield* writes(h.parent);
    for (const wait of waitsList) expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
  }),
);

it.effect("a wait begun with the person's message unread is answered at once", () =>
  Effect.gen(function* () {
    const { script } = yield* steering(true);
    const h = yield* helperHarness({ parentScript: script });
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* rootTurn(h, "Wait for it");
    yield* writes(h.parent);
    const wait = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
    yield* settle;
    expect(wait.pollUnsafe()).toBeDefined();
    expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
  }),
);

it.effect.each(["a command", "one its engine can't take", "Matter's own"] as const)(
  "what waits for the turn's end, or isn't the person's, ends no wait: %s",
  (what) =>
    Effect.gen(function* () {
      const { order, script } = yield* steering(what !== "one its engine can't take");
      const refuses = {
        session: () =>
          Effect.succeed({ steer: () => Effect.succeed({ kind: "not-taken" as const }) }),
      };
      const h = yield* helperHarness({
        parentScript: what === "one its engine can't take" ? refuses : script,
      });
      const id = (yield* call(h, "sa1", review)).id;
      yield* Queue.take((yield* h.child(id).opened).prompts);
      yield* rootTurn(h, "Wait for it");
      const [wait] = yield* waitsIn(h.parent, order);
      if (what === "Matter's own")
        yield* Effect.andThen(
          h.parent.session.fromMatter({ kind: "matter", id: "m1", text: "Task t-1 finished." }),
          Effect.repeat(settle, { times: 3 }),
        );
      else yield* writes(h.parent, what === "a command" ? "/compact" : "Skip the docs.");
      expect(wait?.pollUnsafe()).toBeUndefined();
      if (wait) yield* Fiber.interrupt(wait);
    }),
);

it.effect(
  "a message to a lead leaves its subagent's own wait, and one to the subagent ends that",
  () =>
    Effect.gen(function* () {
      const { order, script } = yield* steering(true);
      const h = yield* helperHarness({ parentScript: script, childScript: script });
      const id = (yield* call(h, "sa1", { ...review, engine: "claude" })).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const below = yield* startIn(child, c, work.turn, "sb1", review);
      yield* Queue.take((yield* h.child(below.id).opened).prompts);
      yield* rootTurn(h, "Wait for it");
      const [inner] = yield* waitsIn(child, order);
      yield* writes(h.parent);
      expect(inner?.pollUnsafe()).toBeUndefined();
      yield* writes(child);
      expect(inner?.pollUnsafe()).toBeDefined();
      if (inner) expect((yield* Fiber.join(inner)).text).toMatch(SAYS);
    }),
);

it.effect("a wait reads each finished subagent's journal once, however many it names", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const names = ["One", "Two", "Three", "Four"];
    const ids: string[] = [];
    for (const [at, description] of names.entries()) {
      const { id } = yield* call(h, `sa${at}`, { ...review, description });
      const child = h.child(id);
      const c = yield* child.opened;
      yield* child.finish(c, (yield* Queue.take(c.prompts)).turn);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row(`sa${at}`) && entry.kind === "tool" && entry.subagent?.state === "done",
      );
      yield* settle;
      yield* h.closeChild(id, false);
      ids.push(id);
    }
    h.journalsRead.length = 0;
    const answer = yield* h.parent.session.subagent({
      tool: "wait",
      input: { subagents: names.slice(0, 3) },
    });
    expect(answer.text).toMatch(/^None of them is at work/);
    expect(h.journalsRead.toSorted()).toEqual(ids.toSorted());
  }),
);
