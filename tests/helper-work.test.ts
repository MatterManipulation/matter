import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect } from "vitest";
import {
  NO_TURN as AGY_NO_TURN,
  begin as agyBegin,
  ended as agyEnded,
  step as agyStep,
} from "../src/agent/drivers/antigravity-turns.ts";
import type { Steer } from "../src/agent/drivers/engine.ts";
import {
  NO_TURN as PI_NO_TURN,
  ended as piEnded,
  step as piStep,
} from "../src/agent/drivers/pi-turns.ts";
import type { Told } from "../src/agent/helpers.ts";
import { publicState } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/home/transcript.ts";
import { agentStatusOf } from "../src/sdk/agent-state.ts";
import { call, helperHarness, row, startIn } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";
import { approval, gate } from "./session-scenarios.ts";

const review = { engine: "codex", description: "Review", prompt: "Review it." };

it.effect.each(["agent", "person"] as const)(
  "work from the %s never enters a helper's turn wider than its bound now: it waits for its next turn",
  (from) =>
    Effect.gen(function* () {
      const steered: Steer[] = [];
      const h = yield* helperHarness({
        access: "own",
        childScript: {
          session: () =>
            Effect.succeed({
              steer: (input: Steer) =>
                Effect.sync(() => {
                  steered.push(input);
                  return { kind: "joined" as const };
                }),
            }),
        },
      });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const first = yield* Queue.take(c.prompts);
      expect(c.start.mode).toBe("agent-full-access");
      // The person narrows the parent to Asks while the helper's wide turn runs.
      yield* h.parent.session.setMode("default");
      yield* h.parent.whenView((view) => view.mode?.current === "default");
      if (from === "agent")
        yield* call(h, "sa2", { ...review, prompt: "And its tests.", subagent: id });
      else yield* child.session.send({ text: "And its tests." });
      yield* child.whenView((view) => view.queued.length === 1);
      expect(steered).toEqual([]);
      // Its next turn takes it, within the bound.
      yield* child.finish(c, first.turn);
      const next = yield* Queue.take(c.prompts);
      expect(textOf(next)).toBe("And its tests.");
      expect((yield* child.session.view).mode?.current).toBe("read-only");
    }),
);

it.effect("a steer whose picture is read while its parent narrows waits for the next turn", () =>
  Effect.gen(function* () {
    const steered: Steer[] = [];
    const reading = yield* gate;
    const h = yield* helperHarness({
      access: "own",
      childScript: {
        session: () =>
          Effect.succeed({
            steer: (input: Steer) =>
              Effect.sync(() => {
                steered.push(input);
                return { kind: "joined" as const };
              }),
          }),
      },
      childDeps: {
        attach: (attachments) =>
          reading.hold.pipe(
            Effect.as(attachments.map((each) => ({ kind: "text" as const, text: each.name }))),
          ),
      },
    });
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const first = yield* Queue.take(c.prompts);
    // The person sends a picture while the helper's wide turn runs.
    yield* Effect.forkScoped(
      child.session.send({
        text: "Look at this.",
        attachments: [
          {
            id: "7c6b1d1e-0000-4000-8000-000000000005",
            name: "shot.png",
            kind: "image",
            type: "image/png",
            size: 1,
          },
        ],
      }),
    );
    yield* reading.entered;
    // Its parent narrows while the picture is read.
    yield* h.parent.session.setMode("default");
    yield* h.parent.whenView((view) => view.mode?.current === "default");
    yield* reading.release;
    yield* child.whenView((view) => view.queued.length === 1);
    expect(steered).toEqual([]);
    yield* child.finish(c, first.turn);
    yield* Queue.take(c.prompts);
    expect((yield* child.session.view).mode?.current).toBe("read-only");
  }),
);

it.effect.each(["agent", "person"] as const)(
  "the %s's Stop while a helper's engine opens stops it: its task never runs",
  (who) =>
    Effect.gen(function* () {
      const opening = yield* gate;
      const h = yield* helperHarness({
        childScript: { session: () => opening.hold.pipe(Effect.as({})) },
      });
      const id = (yield* call(h, "sa1", review)).id;
      const child = yield* h.whenOpen(id);
      yield* opening.entered;
      yield* child.whenView((view) => view.queued.length === 1);
      if (who === "agent")
        expect(
          yield* h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id }),
        ).toMatchObject({ failed: false });
      else yield* h.parent.session.stopSubagent(row("sa1"));
      yield* child.whenView((view) => view.queued.length === 0);
      yield* opening.release;
      const c = yield* child.opened;
      yield* child.whenView((view) => view.connection.state === "ready");
      expect(Option.isNone(yield* Queue.poll(c.prompts))).toBe(true);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      // The person's stop is told to its agent; its agent's own isn't.
      if (who === "person")
        yield* h.parent.whenEntry(
          (entry) =>
            entry.kind === "matter" && entry.text === 'The person stopped the subagent "Review"',
        );
    }),
);

it.effect("a starter on another computer is told its agent's Stop as an end, stopped", () =>
  Effect.gen(function* () {
    const told: { id: string; what: Told }[] = [];
    const opening = yield* gate;
    const h = yield* helperHarness({
      childScript: { session: () => opening.hold.pipe(Effect.as({})) },
      told: (message, what) => Effect.sync(() => void told.push({ id: message.id, what })),
    });
    const id = (yield* call(h, "sa1", review)).id;
    const child = yield* h.whenOpen(id);
    yield* opening.entered;
    yield* child.whenView((view) => view.queued.length === 1);
    yield* h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id });
    yield* child.whenView((view) => view.queued.length === 0);
    yield* opening.release;
    yield* h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "stopped",
    );
    yield* Effect.yieldNow;
    expect(told.map((each) => each.what)).toEqual([
      expect.objectContaining({ kind: "ended", state: "stopped" }),
    ]);
  }),
);

it.effect.each(["agent", "person"] as const)(
  "the %s's one Stop of a running turn and the work queued behind it is told once, as its own",
  (who) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      // Narrowed, more work waits behind the running turn.
      yield* h.parent.session.setMode("default");
      yield* h.parent.whenView((view) => view.mode?.current === "default");
      yield* call(h, "sa2", { ...review, prompt: "And its tests.", subagent: id });
      yield* child.whenView((view) => view.queued.length === 1);
      if (who === "agent")
        yield* h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id });
      else yield* h.parent.session.stopSubagent(row("sa1"));
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      // Read once more after the stop has settled in its lane.
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      yield* child.whenView((view) => view.queued.length === 0 && !view.running);
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      const stops = () =>
        h.parent.of("matter").filter((entry) => entry.text.startsWith("The person stopped"));
      if (who === "person") {
        yield* h.parent.whenEntry(
          (entry) => entry.kind === "matter" && entry.text.startsWith("The person stopped"),
        );
        expect(stops()).toHaveLength(1);
      } else expect(stops()).toEqual([]);
    }),
);

it.effect(
  "Send now in a helper is not a stop: its parent hears nothing until the turn it starts ends",
  () =>
    Effect.gen(function* () {
      const stopped = yield* Deferred.make<void>();
      const h = yield* helperHarness({
        access: "own",
        childScript: {
          interrupted: Deferred.succeed(stopped, undefined).pipe(Effect.asVoid),
          session: () =>
            Effect.succeed({
              // It holds the message until the turn it runs is stopped.
              steer: (p: Steer) =>
                Effect.gen(function* () {
                  if (p.held) yield* p.held;
                  yield* Deferred.await(stopped);
                  return { kind: "joined" as const };
                }),
            }),
        },
      });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      yield* child.session.send({ id: "steered", text: "Look at the tests too." });
      yield* child.whenView((view) => view.sendNow?.includes("steered") === true);
      yield* child.session.sendNow(["steered"]);
      const next = yield* Queue.take(c.prompts);
      expect(textOf(next)).toBe("Look at the tests too.");
      yield* c.emit({ kind: "text", turn: next.turn, message: "m1", delta: "Both looked at." });
      yield* child.finish(c, next.turn);
      yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      yield* child.whenView((view) => !view.running);
      const told = h.parent.of("matter").filter((entry) => entry.report === row("sa1"));
      expect(told.map((entry) => entry.text)).toEqual(['Codex subagent "Review" answered']);
    }),
);

it.effect("a helper's scheduled run is its starter's work: its end is told to its starter", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const first = yield* Queue.take(c.prompts);
    yield* child.finish(c, first.turn);
    yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
    yield* child.session.scheduled({
      text: "Check the build again.",
      schedule: { id: "s1", occurrence: "s1:1" },
    });
    const run = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: run.turn, message: "m2", delta: "Still green." });
    yield* child.finish(c, run.turn);
    const told = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.id === `helper:${id}:${run.turn}`,
    );
    expect(told.kind === "matter" && told.data).toContain("Still green.");
  }),
);

it.effect("a lead whose own tools are lost is at work still while its subagent is", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({
      access: "own",
      parentScript: {
        session: () => Effect.succeed({ matterTools: { read: Effect.succeed("lost" as const) } }),
      },
    });
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const first = yield* Queue.take(c.prompts);
    const working = yield* h.parent.whenView((view) => view.helpersWorking === true);
    expect(working.activity?.state).toBe("waiting");
    const parent = h.connected.current;
    if (!parent) throw new Error("The lead never connected");
    yield* parent.emit({ kind: "matter-tools" });
    const lost = yield* h.parent.whenView((view) => view.toolsLost === true);
    expect(agentStatusOf(publicState(lost, false)).standing).toBe("failed");
    expect(lost.activity).toEqual(working.activity);
    // Its subagent ended, and its own turn with the answer: nothing works.
    yield* child.finish(c, first.turn);
    const heard = yield* Queue.take(parent.prompts);
    expect((yield* h.parent.session.view).activity?.state).toBe("working");
    yield* h.parent.finish(parent, heard.turn);
    const ended = yield* h.parent.whenView((view) => !view.running);
    expect(ended.activity).toBeUndefined();
  }),
);

const claudeReview = { engine: "claude", description: "Review", prompt: "Review it." };
type Harness = Effect.Success<ReturnType<typeof helperHarness>>;
type Connection = Effect.Success<ReturnType<Harness["child"]>["opened"]>;

/** Runs what is forked until nothing is left to do: news is read in forks. */
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

/** A helper that answered its task, a run of its still going. */
const answered = Effect.fn(function* (options: Parameters<typeof helperHarness>[0] = {}) {
  const h = yield* helperHarness(options);
  const id = (yield* call(h, "sa1", claudeReview)).id;
  const child = h.child(id);
  const c = yield* child.opened;
  const task = yield* Queue.take(c.prompts);
  yield* c.emit({ kind: "background", running: true });
  yield* c.emit({ kind: "text", turn: task.turn, message: "m1", delta: "The build runs." });
  yield* child.finish(c, task.turn);
  yield* settle;
  return { h, id, child, c, task: task.turn };
});

/** A turn the engine begins itself, saying `words` where it says anything. */
const ownTurn = Effect.fn(function* (c: Connection, turn: string, words?: string) {
  yield* c.emit({ kind: "background", running: false });
  yield* c.emit({ kind: "turn-started", turn });
  if (words) yield* c.emit({ kind: "text", turn, message: `m-${turn}`, delta: words });
  yield* c.emit({ kind: "turn-ended", turn, end: { outcome: "completed" } });
  yield* settle;
});

/** What the starter's journal holds of the helper's ends, by turn. */
const reports = (h: Harness, id: string) =>
  Effect.map(h.parent.session.transcript(), (entries) =>
    entries.flatMap((entry) =>
      entry.kind === "matter" && entry.id.startsWith(`helper:${id}:`)
        ? [entry.id.slice(`helper:${id}:`.length)]
        : [],
    ),
  );
type Row = NonNullable<Extract<Entry, { kind: "tool" }>["subagent"]>;
/** The helper's row in its starter, once it is drawn as `reads` says. */
const whenRow = (h: Harness, reads: (row: Row) => boolean) =>
  h.parent.whenEntry(
    (entry) =>
      entry.id === row("sa1") &&
      entry.kind === "tool" &&
      entry.subagent !== undefined &&
      reads(entry.subagent),
  );
/** It waits, on its run or on its helpers, as its starter's own state says. */
const waiting =
  (summary: string) =>
  ({ state, waits, summary: said }: Row) =>
    state === "running" && waits === true && said === summary;
const done = ({ state, waits }: Row) => state === "done" && waits === undefined;

it.effect("a helper's own turn after its answer reaches its starter, once, as a report", () =>
  Effect.gen(function* () {
    const { h, id, c, task } = yield* answered();
    expect(yield* reports(h, id)).toEqual([task]);
    yield* ownTurn(c, "own-1", "The build is green.");
    expect(yield* reports(h, id)).toEqual([task, "own-1"]);
    const told = (yield* h.parent.session.transcript()).find(
      (entry) => entry.id === `helper:${id}:own-1`,
    );
    expect(told).toMatchObject({
      report: row("sa1"),
      ended: { state: "done", line: "The build is green." },
    });
    expect(told?.kind === "matter" && told.data).toContain("The build is green.");
    // One of its own carries on from that one too.
    yield* ownTurn(c, "own-2", "Deployed.");
    expect(yield* reports(h, id)).toEqual([task, "own-1", "own-2"]);
  }),
);

it.effect("its engine's own subagent outliving its turn keeps its row waiting", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", claudeReview)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const task = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "tool",
      turn: task.turn,
      call: "native",
      report: { title: "Look around", status: "completed" },
    });
    yield* c.emit({ kind: "subagent", call: "native", state: "running", description: "Look" });
    yield* child.finish(c, task.turn);
    yield* whenRow(h, waiting("Waiting"));
    yield* c.emit({ kind: "subagent", call: "native", state: "done" });
    yield* whenRow(h, done);
  }),
);

it.effect("its own turn after the person's message in it reaches no one", () =>
  Effect.gen(function* () {
    const { h, id, child, c, task } = yield* answered();
    yield* child.session.send({ text: "And lint it." });
    const mine = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: mine.turn, message: "m2", delta: "Linting." });
    yield* child.finish(c, mine.turn);
    yield* ownTurn(c, "own-1", "Lint is clean.");
    // Its run over, its starter's update is closed: nothing more runs.
    expect(yield* reports(h, id)).toEqual([task, `${task}:closed`]);
    // Its starter's next message makes the work its starter's again.
    yield* call(h, "sa2", { ...claudeReview, prompt: "Now the docs.", subagent: id });
    const next = yield* Queue.take(c.prompts);
    yield* child.finish(c, next.turn);
    yield* ownTurn(c, "own-2", "Docs built.");
    expect(yield* reports(h, id)).toEqual([task, `${task}:closed`, next.turn, "own-2"]);
  }),
);

it.effect("its own turn that failed is told, as a lead reads its own", () =>
  Effect.gen(function* () {
    const { h, id, c, task } = yield* answered();
    yield* c.emit({ kind: "turn-started", turn: "own-1" });
    yield* c.emit({ kind: "turn-ended", turn: "own-1", end: { outcome: "failed" } });
    yield* settle;
    expect(yield* reports(h, id)).toEqual([task, "own-1"]);
  }),
);

it.effect("a stop while only a run of its goes on ends nothing and hides no later stop", () =>
  Effect.gen(function* () {
    const { h, id, child, c, task } = yield* answered();
    yield* whenRow(h, waiting("The build runs."));
    const stopped = yield* h.helpers
      .forStarter({ kind: "matter" }, "claude")
      .stop({ subagent: id });
    expect(stopped.failed).toBe(true);
    expect(stopped.text).toContain("SUBAGENT_NOT_WORKING");
    expect(stopped.text).toContain("no turn to stop, and what it started goes on");
    expect(stopped.text).not.toContain("isn't working");
    // The person's × there says so too, never a stop that stays under way.
    const pressed = yield* Effect.flip(h.parent.session.stopSubagent(row("sa1")));
    expect(pressed).toMatchObject({
      _tag: "SUBAGENT_NOT_STOPPABLE",
      message: expect.stringContaining("no turn to stop, and what it started goes on"),
    });
    // The person stops its own turn: its starter hears it.
    yield* c.emit({ kind: "turn-started", turn: "own-1" });
    yield* settle;
    yield* child.session.stop();
    yield* c.emit({ kind: "turn-ended", turn: "own-1", end: { outcome: "cancelled" } });
    yield* settle;
    expect(yield* reports(h, id)).toEqual([task, "own-1"]);
    expect(
      (yield* h.parent.session.transcript()).find((entry) => entry.id === `helper:${id}:own-1`),
    ).toMatchObject({ text: 'The person stopped the subagent "Review"' });
  }),
);

it.effect("a stop while a run of its goes on and a card of its waits arms nothing either", () =>
  Effect.gen(function* () {
    const { h, id, child, c, task } = yield* answered({ access: "asks" });
    yield* Effect.forkScoped(c.host.approve(approval("a1")));
    yield* child.whenView((view) => view.approvals.length === 1);
    yield* settle;
    const stopped = yield* h.helpers
      .forStarter({ kind: "matter" }, "claude")
      .stop({ subagent: id });
    expect(stopped).toMatchObject({ failed: true });
    yield* c.emit({ kind: "turn-started", turn: "own-1" });
    yield* settle;
    yield* child.session.stop();
    yield* c.emit({ kind: "turn-ended", turn: "own-1", end: { outcome: "cancelled" } });
    yield* settle;
    expect(yield* reports(h, id)).toEqual([task, "own-1"]);
  }),
);

/** Its starter waits for it, its run going on. */
const waitedFor = Effect.fn(function* (h: Harness) {
  yield* h.parent.session.send({ text: "Wait for it" });
  yield* settle;
  const waiting = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
  yield* settle;
  expect(waiting.pollUnsafe()).toBeUndefined();
  return waiting;
});

it.effect.each(["ends", "own turn", "dies"] as const)(
  "a wait is answered once its helper's run is over with nothing to tell, by its update's close: it %s",
  (how) =>
    Effect.gen(function* () {
      const { h, c } = yield* answered();
      const waiting = yield* waitedFor(h);
      if (how === "ends") yield* c.emit({ kind: "background", running: false });
      else if (how === "own turn") yield* ownTurn(c, "own-1");
      else yield* c.end("Claude Code exited with code 1");
      yield* settle;
      expect(waiting.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(waiting)).text).toMatch(
        /^Claude subagent "Review" has nothing more running and told you nothing more\n/,
      );
    }),
);

it.effect("a wait hears an update closed while another it waits for works", () =>
  Effect.gen(function* () {
    const { h, c } = yield* answered();
    const other = (yield* call(h, "sa2", { ...claudeReview, description: "Tests" })).id;
    yield* Queue.take((yield* h.child(other).opened).prompts);
    const waiting = yield* waitedFor(h);
    yield* c.emit({ kind: "background", running: false });
    const { text } = yield* Fiber.join(waiting);
    expect(text).toMatch(/^Claude subagent "Review" has nothing more running/);
    expect(text).toContain("1 still at work: wait again with matter_subagent_wait.");
    yield* h.child(other).session.stop();
  }),
);

it.effect("work given to a helper that waits on a run is stopped as any", () =>
  Effect.gen(function* () {
    const { h, id, child, c, task } = yield* answered();
    yield* call(h, "sa2", { ...claudeReview, prompt: "Now the docs.", subagent: id });
    const next = yield* Queue.take(c.prompts);
    yield* settle;
    const stop = h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id });
    expect(yield* stop).toMatchObject({ failed: false });
    yield* c.emit({ kind: "turn-ended", turn: next.turn, end: { outcome: "cancelled" } });
    yield* child.whenView((view) => !view.running);
    yield* settle;
    // Its starter's own stop: told nothing.
    expect(yield* reports(h, id)).toEqual([task]);
  }),
);

it.effect(
  "its own helper's end, after a turn that said nothing while it worked, starts a turn its starter hears",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", claudeReview)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const task = yield* Queue.take(c.prompts);
      const below = yield* startIn(child, c, task.turn, "sb1", {
        engine: "codex",
        description: "Below",
        prompt: "Look.",
      });
      yield* child.finish(c, task.turn);
      const lower = h.child(below.id);
      const l = yield* lower.opened;
      const work = yield* Queue.take(l.prompts);
      yield* whenRow(h, waiting("Subagents working"));
      yield* lower.finish(l, work.turn);
      const report = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: report.turn, message: "m2", delta: "All looked at." });
      yield* child.finish(c, report.turn);
      yield* h.parent.whenEntry((entry) => entry.id === `helper:${id}:${report.turn}`);
      yield* settle;
      // Its task's turn said nothing while what it started worked: told nothing.
      expect(yield* reports(h, id)).toEqual([report.turn]);
      yield* whenRow(h, done);
    }),
);

it.effect("a starter on another computer hears the same, and that nothing is left to tell", () =>
  Effect.gen(function* () {
    const told: { id: string; what: Told }[] = [];
    let settled = 0;
    const { id, c, task } = yield* answered({
      told: (message, what) => Effect.sync(() => void told.push({ id: message.id, what })),
      settled: Effect.sync(() => void settled++),
    });
    expect(told.map((each) => each.id)).toEqual([`helper:${id}:${task}`]);
    // Its run goes on: it hasn't settled.
    expect(settled).toBe(0);
    yield* ownTurn(c, "own-1");
    // Said nothing: told nothing, and it has settled.
    expect(told).toHaveLength(1);
    expect(settled).toBeGreaterThan(0);
    yield* ownTurn(c, "own-2", "The build is green.");
    expect(told.at(-1)).toMatchObject({
      id: `helper:${id}:own-2`,
      what: { kind: "ended", state: "done" },
    });
  }),
);

it.effect.each([
  {
    name: "Antigravity",
    wake: (words: string) => {
      const s = agyStep(
        AGY_NO_TURN,
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } },
        "/work",
      );
      return [
        ...s.events,
        ...agyStep(s.turns, { sessionUpdate: "usage_update", used: 1, size: 10 }, "/work").events,
      ];
    },
  },
  {
    name: "Pi",
    wake: (words: string) => {
      const s1 = piStep(PI_NO_TURN, { type: "agent_start" }, "/work");
      const s2 = piStep(
        s1.turns,
        { type: "message_start", message: { role: "assistant" } },
        "/work",
      );
      const s3 = piStep(
        s2.turns,
        { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: words } },
        "/work",
      );
      const s4 = piEnded(s3.turns, { outcome: "completed" });
      return [...s1.events, ...s2.events, ...s3.events, ...s4.events];
    },
  },
])(
  "$name engine-owned turns across a reconnect mint unique turn IDs and both reach the starter",
  ({ wake }) =>
    Effect.gen(function* () {
      const firstWake = wake("First result");
      const secondWake = wake("Second result");
      const firstId = firstWake.find((event) => event.kind === "turn-started")?.turn;
      const secondId = secondWake.find((event) => event.kind === "turn-started")?.turn;
      expect(firstId).toBeTruthy();
      expect(secondId).toBeTruthy();
      expect(firstId).not.toBe(secondId);

      const { h, id, c } = yield* answered();
      yield* Effect.forEach(firstWake, c.emit);
      yield* settle;
      yield* h.closeChild(id, false);
      yield* call(h, "sa2", { ...claudeReview, prompt: "Second task.", subagent: id });
      const child2 = yield* h.whenOpen(id);
      const reconnected = yield* child2.opened;
      const next = yield* Queue.take(reconnected.prompts);
      yield* reconnected.emit({
        kind: "text",
        turn: next.turn,
        message: "m2",
        delta: "Working again.",
      });
      yield* child2.finish(reconnected, next.turn);
      yield* settle;
      yield* Effect.forEach(secondWake, reconnected.emit);
      yield* settle;

      const entries = yield* h.parent.session.transcript();
      const firstReport = entries.find((entry) => entry.id === `helper:${id}:${firstId}`);
      const secondReport = entries.find((entry) => entry.id === `helper:${id}:${secondId}`);
      expect(firstReport?.kind === "matter" && firstReport.data).toContain("First result");
      expect(secondReport?.kind === "matter" && secondReport.data).toContain("Second result");
    }),
);

it.effect("a late Antigravity thought frame after a finished turn leaves a helper row Done", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", claudeReview)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Done." });
    yield* child.finish(c, work.turn);
    yield* whenRow(h, done);

    const idleAfterEnd = agyEnded(agyBegin(AGY_NO_TURN, work.turn).turns, {
      outcome: "completed",
    }).turns;
    const late = agyStep(
      idleAfterEnd,
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "late frame" } },
      "/work",
    );
    yield* Effect.forEach(late.events, c.emit);
    yield* settle;
    const rowEntry = (yield* h.parent.session.transcript()).findLast(
      (entry) => entry.kind === "tool" && entry.id === row("sa1"),
    );
    expect(rowEntry?.kind === "tool" && rowEntry.subagent).toMatchObject({ state: "done" });
  }),
);

it.effect.each([
  { by: "wait" as const, turn1: "update" as const },
  { by: "wait" as const, turn1: "silent" as const },
  { by: "message" as const, turn1: "update" as const },
  { by: "message" as const, turn1: "silent" as const },
])(
  "a helper's answer after its quark task reaches its starter once ($by, $turn1 first turn)",
  ({ by, turn1 }) =>
    Effect.gen(function* () {
      const taskRunning = yield* SubscriptionRef.make(false);
      const h = yield* helperHarness({
        childDeps: {
          tasksWorking: {
            current: SubscriptionRef.get(taskRunning),
            changes: SubscriptionRef.changes(taskRunning),
          },
        },
      });
      const id = (yield* call(h, "sa1", claudeReview)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const first = yield* Queue.take(c.prompts);

      // The helper starts a quark task and finishes its first turn while the task still runs.
      yield* SubscriptionRef.set(taskRunning, true);
      yield* settle;
      if (turn1 === "update")
        yield* c.emit({ kind: "text", turn: first.turn, message: "m1", delta: "Started deploy." });
      yield* child.finish(c, first.turn);
      yield* whenRow(h, waiting(turn1 === "update" ? "Started deploy." : "Waiting"));
      yield* settle;

      // While the task runs, the starter is never told the helper finished.
      const beforeEntries = (yield* h.parent.session.transcript()).filter(
        (entry) => entry.kind === "matter" && entry.report === row("sa1"),
      );
      if (turn1 === "silent") expect(beforeEntries).toEqual([]);
      else
        expect(beforeEntries).toMatchObject([
          { ended: { state: "done", line: "Started deploy.", waits: true } },
        ]);

      const waitFiber = by === "wait" ? yield* waitedFor(h) : undefined;

      // The task ends: its report arrives before tasksWorking clears, starting the follow-up turn.
      yield* child.session.fromMatter({
        kind: "matter",
        id: "task:t-42",
        text: "Deploy: deploy_run finished.",
        quark: { id: "deploy", title: "Deploy" },
        task: {
          id: "t-42",
          owner: { id: "deploy", title: "Deploy" },
          tool: "deploy_run",
          status: "done",
        },
      });
      yield* SubscriptionRef.set(taskRunning, false);
      const second = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "text",
        turn: second.turn,
        message: "m2",
        delta: "Deployed build 42.",
      });
      yield* child.finish(c, second.turn);
      yield* whenRow(h, done);
      yield* settle;

      if (waitFiber) {
        expect(waitFiber.pollUnsafe()).toBeDefined();
        const result = yield* Fiber.join(waitFiber);
        expect(result.text).toContain("Deployed build 42.");
        expect(result.text).not.toContain("told you nothing more");
      }

      const afterReports = (yield* h.parent.session.transcript()).filter(
        (entry): entry is Extract<Entry, { kind: "matter" }> =>
          entry.kind === "matter" && entry.report === row("sa1"),
      );
      expect(afterReports.map((entry) => entry.id)).toEqual(
        turn1 === "update"
          ? [`helper:${id}:${first.turn}`, `helper:${id}:${second.turn}`]
          : [`helper:${id}:${second.turn}`],
      );
      const final = afterReports.at(-1);
      expect(final).toMatchObject({
        text: 'Claude subagent "Review" answered',
        ended: { state: "done", line: "Deployed build 42." },
      });
      expect(final?.data).toContain("Deployed build 42.");
      expect(final?.ended?.waits).toBeUndefined();
      expect(afterReports.some((entry) => entry.text.includes("told you nothing more"))).toBe(
        false,
      );
    }),
);
