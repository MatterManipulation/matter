import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { Steer } from "../src/agent/drivers/engine.ts";
import type { Told } from "../src/agent/helpers.ts";
import { publicState, settledOf } from "../src/agent/public-agent.ts";
import { agentStatusOf } from "../src/sdk/agent-state.ts";
import { call, helperHarness, row } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";
import { gate } from "./session-scenarios.ts";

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

it.effect.each([
  { limit: "refusal" as const, told: 'Codex subagent "Review" failed', state: "failed" },
  { limit: "length" as const, told: 'Codex subagent "Review" answered', state: "done" },
])("a helper whose reply ends at its $limit limit tells its agent so", ({ limit, told, state }) =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Half of it" });
    yield* c.emit({
      kind: "turn-ended",
      turn: work.turn,
      end: { outcome: "completed", limit },
    });
    const said = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.report === row("sa1"),
    );
    expect(said).toMatchObject({ text: told });
    expect(said.kind === "matter" && said.data).toContain(
      limit === "refusal" ? "Codex declined to answer" : "The reply reached its length limit",
    );
    yield* h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === state,
    );
  }),
);

it.effect("a helper its Read only blocked says so to its starter and on its row, as failed", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: work.turn,
      end: { outcome: "completed", declined: "ls -la" },
    });
    const reason =
      'Read only declined "ls -la", so Codex stopped without a reply: another mode lets it run commands';
    const ended = yield* child.whenEntry((entry) => entry.kind === "turn");
    expect(ended).toMatchObject({
      reason,
    });
    const said = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.report === row("sa1"),
    );
    expect(said).toMatchObject({
      text: 'Codex subagent "Review" was blocked by Read only',
      data: reason,
      ended: { state: "failed", line: reason },
    });
    yield* h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") &&
        entry.kind === "tool" &&
        entry.subagent?.state === "failed" &&
        entry.subagent.summary === reason,
    );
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

it.effect("a helper at its usage limit tells its agent it can start another on another model", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: work.turn,
      end: { outcome: "failed", cause: "usageLimit" },
    });
    const said = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.report === row("sa1"),
    );
    expect(said.kind === "matter" && said.data).toContain(
      "Start another on another model or engine with matter_subagent_start.",
    );
  }),
);

it.effect("a parent reads as working while its helper works, and settles once it ends", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    // The parent's own turn has ended; its helper works on.
    const working = yield* h.parent.whenView(
      (view) => view.helpersWorking === true && !view.running,
    );
    const entries = yield* h.parent.session.transcript();
    const state = publicState(working, settledOf(working, entries));
    expect(state.settled).toBe(false);
    expect(agentStatusOf(state).running).toBe(true);
    yield* child.finish(c, work.turn);
    // Its end is told: the parent's own turn takes it up from here.
    const done = yield* h.parent.whenView((view) => view.helpersWorking === undefined);
    expect(publicState(done, false)).not.toHaveProperty("helpersWorking");
  }),
);

it.effect(
  "a helper started with no model runs on the person's last pick for its engine, as its start says",
  () =>
    Effect.gen(function* () {
      const held = [
        {
          id: "model",
          name: "Model",
          current: "big",
          default: "free",
          values: [
            { value: "free", name: "Iceman Free" },
            { value: "big", name: "Big" },
            { value: "qwen", name: "Qwen local" },
          ],
        },
      ];
      const h = yield* helperHarness({ held, preferred: { model: "qwen" } });
      const started = yield* call(h, "sa1", review);
      expect(started.text).toContain("Qwen local");
      const c = yield* h.child(started.id).opened;
      expect(c.start.choices).toEqual({ model: "qwen" });
      // With no pick, it says its engine's own default, which it runs on.
      const plain = yield* helperHarness({ held });
      const fresh = yield* call(plain, "sa1", review);
      expect(fresh.text).toContain("Iceman Free");
      expect(fresh.text).not.toContain("Big");
    }),
);

it.effect("a start that names no model says whose it took; a named one reads as it is", () =>
  Effect.gen(function* () {
    const held = [
      {
        id: "model",
        name: "Model",
        current: "free",
        default: "free",
        values: [
          { value: "free", name: "Iceman Free" },
          { value: "qwen", name: "Qwen local" },
        ],
      },
    ];
    const started = (
      preferred: Readonly<Record<string, string>> | undefined,
      choices?: Readonly<Record<string, string>>,
    ) =>
      Effect.gen(function* () {
        const h = yield* helperHarness({ held, ...(preferred ? { preferred } : {}) });
        const { text } = yield* call(h, "sa1", { ...review, ...(choices ? { choices } : {}) });
        return /started \((.*?)\)\./.exec(text)?.[1];
      });
    const access = "Works on its own";
    expect(yield* started({ model: "qwen" })).toBe(
      `Qwen local, ${access}; the model is the person's last: none was named`,
    );
    const engines = `Iceman Free, ${access}; the model is Codex's default: none was named`;
    expect(yield* started(undefined)).toBe(engines);
    // Their last pick was its default.
    expect(yield* started({ model: "default" })).toBe(engines);
    expect(yield* started({ model: "qwen" }, { model: "free" })).toBe(`Iceman Free, ${access}`);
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

it.effect(
  "each end a helper's starter is told says how it ended for the person, with its row's line",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const told = (turn: string) =>
        h.parent.whenEntry((entry) => entry.id === `helper:${id}:${turn}`);
      // Answered: the first line of its answer, as plain words.
      const first = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "text",
        turn: first.turn,
        message: "m1",
        delta: "**All** green.\n\nEvery suite passed.",
      });
      yield* child.finish(c, first.turn);
      expect(yield* told(first.turn)).toMatchObject({
        report: row("sa1"),
        ended: { state: "done", line: "All green." },
      });
      // Failed: the failure's reason.
      yield* call(h, "sa2", { ...review, prompt: "And its tests.", subagent: id });
      const second = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "turn-ended", turn: second.turn, end: { outcome: "failed" } });
      const failed = yield* told(second.turn);
      const reason = (yield* child.session.transcript()).findLast((entry) => entry.kind === "turn");
      expect(reason?.kind === "turn" && reason.reason).toBeTruthy();
      expect(failed).toMatchObject({
        ended: { state: "failed", line: reason?.kind === "turn" ? reason.reason : "" },
      });
      // Stopped by the person: no line.
      yield* call(h, "sa3", { ...review, prompt: "Once more.", subagent: id });
      yield* Queue.take(c.prompts);
      yield* h.parent.session.stopSubagent(row("sa1"));
      const stopped = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.text.startsWith("The person stopped"),
      );
      expect(stopped.kind === "matter" && stopped.ended).toEqual({ state: "stopped" });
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
