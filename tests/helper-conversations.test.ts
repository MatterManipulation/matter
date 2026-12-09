import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { publicState } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/home/transcript.ts";
import { agentStatusOf } from "../src/sdk/agent-state.ts";
import { CONTINUE_TEXT } from "../src/sdk/cut-off.ts";
import { call, helperHarness, row } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";
import { approval, catalogue, gate } from "./session-scenarios.ts";

const harness = (access: "own" | "asks") => helperHarness({ access });

it.effect(
  "a helper never runs wider than its parent's bound: narrowed before its next turn's prompt",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("own");
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review it.",
      });
      expect(started.failed).toBe(false);
      const id = started.id;
      const child = h.child(id);
      const cc = yield* child.opened;
      // Its parent works on its own: so does it, on its own engine.
      expect(cc.start.mode).toBe("agent-full-access");
      const first = yield* Queue.take(cc.prompts);
      expect(textOf(first)).toBe("Review it.");
      yield* child.finish(cc, first.turn);
      // The person narrows the parent to Asks before each change.
      yield* h.parent.session.setMode("default");
      yield* h.parent.whenView((view) => view.mode?.current === "default");
      const more = yield* call(h, "sa2", {
        engine: "codex",
        description: "Review",
        prompt: "And its tests.",
        subagent: id,
      });
      expect(more.failed).toBe(false);
      const second = yield* Queue.take(cc.prompts);
      expect(textOf(second)).toBe("And its tests.");
      // Its engine took the narrower mode before the prompt went.
      expect((yield* child.session.view).mode?.current).toBe("read-only");
      // And what it asks now is the person's card.
      yield* Effect.forkScoped(cc.host.approve(approval("a1")));
      yield* child.whenView((view) => view.approvals.length === 1);
    }),
);

it.effect(
  "a helper cut off by Matter's quit carries on once its parent opens, and its parent hears its end once",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("own");
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review it.",
      });
      const id = started.id;
      const before = h.child(id);
      const cc = yield* before.opened;
      yield* Queue.take(cc.prompts);
      // Matter quits while it works.
      yield* h.closeChild(id, true);
      // Its parent opens again: its row says it still works.
      yield* h.helpers.resume({ kind: "matter" }, yield* h.parent.session.transcript());
      const child = yield* h.whenOpen(id);
      const again = yield* child.opened;
      const carry = yield* Queue.take(again.prompts);
      expect(textOf(carry)).toContain(CONTINUE_TEXT);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "running",
      );
      yield* again.emit({ kind: "text", turn: carry.turn, message: "m1", delta: "All good." });
      yield* child.finish(again, carry.turn);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "done",
      );
      const told = (entries: readonly Entry[]) =>
        entries.filter((entry) => entry.kind === "matter" && entry.report === row("sa1"));
      yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
      // Read again, it says nothing more.
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      const said = told(yield* h.parent.session.transcript());
      expect(said).toHaveLength(1);
      expect(said[0]).toMatchObject({ kind: "matter", text: 'Codex subagent "Review" answered' });
      expect(said[0]?.kind === "matter" && said[0].data).toContain("All good.");
    }),
);

it.effect(
  "a helper's card waits in its own conversation and over its parent's box, and goes from both once answered",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("asks");
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review it.",
      });
      const id = started.id;
      const child = h.child(id);
      const cc = yield* child.opened;
      yield* Queue.take(cc.prompts);
      yield* Effect.forkScoped(cc.host.approve(approval("a1")));
      const asked = yield* child.whenView((view) => view.approvals.length === 1);
      const shown = yield* h.parent.whenView((view) => view.helpers?.[0]?.approvals.length === 1);
      expect(shown.helpers?.[0]).toMatchObject({
        name: "Review",
        call: row("sa1"),
        address: { kind: "helper", helper: id },
      });
      // A quark's list counts it as waiting for the person.
      expect(agentStatusOf(publicState(shown, false)).waiting).toBe(1);
      // Answered from the parent's box: its card belongs to the helper.
      const card = asked.approvals[0];
      if (!card) throw new Error("No card");
      yield* child.session.answer(card.id, "yes");
      yield* child.whenView((view) => view.approvals.length === 0);
      const after = yield* h.parent.whenView((view) => view.helpers === undefined);
      expect(agentStatusOf(publicState(after, false)).waiting).toBe(0);
    }),
);

it.effect("an engine that isn't set up starts no helper", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ installed: false });
    const result = yield* call(h, "sa1", {
      engine: "codex",
      description: "Review",
      prompt: "Review.",
    });
    expect(result).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_ENGINE_UNAVAILABLE"),
    });
    expect(h.made.size).toBe(0);
  }),
);

it.effect("a wider access is refused naming the bound and starts nothing", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    const result = yield* call(h, "sa1", {
      engine: "codex",
      access: "own",
      description: "Review",
      prompt: "Review.",
    });
    expect(JSON.parse(result.text)).toMatchObject({
      code: "SUBAGENT_ACCESS_REFUSED",
      bound: "asks",
    });
    expect(h.made.size).toBe(0);
  }),
);

it.effect("a refused choice names what the engine offers and starts nothing", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({
      held: [
        {
          id: "model",
          name: "Model",
          current: "small",
          values: [{ value: "small", name: "Small" }],
        },
      ],
    });
    const result = yield* call(h, "sa1", {
      engine: "codex",
      choices: { model: "missing" },
      description: "Review",
      prompt: "Review.",
    });
    expect(result).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_CHOICE_REFUSED"),
    });
    expect(result.text).toContain("small");
    expect(h.made.size).toBe(0);
  }),
);

it.effect.each(["reconnect", "death", "switch", "stop"] as const)(
  "a helper outlives its parent's %s and its result still reaches the saved row",
  (end) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review.",
      });
      const child = h.child(started.id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      if (end === "reconnect") yield* h.parent.session.reconnect();
      else if (end === "death")
        yield* h.connected.current?.end("crashed") ?? Effect.die("No parent connection");
      else if (end === "switch") yield* h.parent.session.close("Engine changed");
      else yield* h.parent.session.stop();
      expect((yield* child.session.view).running).toBe(true);
      expect(h.parent.of("matter")).toEqual([]);
      yield* c.emit({ kind: "text", turn: work.turn, message: "reply", delta: "Checked." });
      yield* child.finish(c, work.turn);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "done",
      );
      expect(h.parent.transcript.get(row("sa1"))).toMatchObject({ subagent: { state: "done" } });
    }),
);

it.effect.each([true, false])(
  "a helper stopped by the agent (%s) or person reports only a person's stop",
  (agent) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review.",
      });
      const id = started.id;
      const child = h.child(id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      if (agent)
        expect(
          yield* h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id }),
        ).toMatchObject({
          failed: false,
        });
      else yield* h.parent.session.stopSubagent(row("sa1"));
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      // Read again after the stop's notifications have settled in the helper lane.
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      if (agent) expect(h.parent.of("matter")).toEqual([]);
      else
        expect(yield* h.parent.whenEntry((entry) => entry.kind === "matter")).toMatchObject({
          text: 'The person stopped the subagent "Review"',
        });
    }),
);

it.effect("another parent naming a helper's ID reaches nothing of it", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const started = yield* call(h, "sa1", {
      engine: "codex",
      description: "Review",
      prompt: "Review it.",
    });
    const id = started.id;
    const child = h.child(id);
    const c = yield* child.opened;
    yield* Queue.take(c.prompts);
    const other = h.helpers.forStarter(
      { kind: "quark", installation: "other", key: "k", record: "r" },
      "claude",
    );
    const more = yield* other.send({ subagent: id, message: "Leak it." });
    expect(more).toMatchObject({ failed: true, text: expect.stringContaining("SUBAGENT_UNKNOWN") });
    expect(yield* other.stop({ subagent: id })).toMatchObject({ failed: true });
    expect((yield* child.session.view).running).toBe(true);
    expect(Option.isNone(yield* Queue.poll(c.prompts))).toBe(true);
  }),
);

it.effect(
  "a message sent to a helper while it works is its next turn, and its row stays where it started",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const started = yield* call(h, "first", {
        engine: "codex",
        description: "Review",
        prompt: "First task.",
      });
      const id = started.id;
      const child = h.child(id);
      const c = yield* child.opened;
      const first = yield* Queue.take(c.prompts);
      expect(first.speaker).toBe("other");
      expect(c.start.folder).toBe("/work");
      expect(c.start).not.toHaveProperty("subagents");
      const more = yield* call(h, "more", {
        engine: "codex",
        subagent: id,
        description: "More",
        prompt: "Second task.",
      });
      expect(more.failed).toBe(false);
      expect(more.text).toBe('Sent to "Review": its report comes as a message from Matter.');
      yield* child.finish(c, first.turn);
      const next = yield* Queue.take(c.prompts);
      expect(textOf(next)).toContain("Second task.");
      yield* c.emit({ kind: "text", turn: next.turn, message: "reply", delta: "Checked both." });
      yield* child.finish(c, next.turn);
      yield* h.parent.whenEntry(
        (e) => e.id === row("first") && e.kind === "tool" && e.subagent?.state === "done",
      );
      expect(h.parent.transcript.get(row("more"))).not.toHaveProperty("subagent");
      const stopped = yield* h.helpers
        .forStarter({ kind: "matter" }, "claude")
        .stop({ subagent: id });
      expect(stopped).toMatchObject({
        failed: true,
        text: expect.stringContaining("SUBAGENT_NOT_WORKING"),
      });
    }),
);

it.effect("a bound narrowed while the helper readies refuses its prompt before sending it", () =>
  Effect.gen(function* () {
    const ready = yield* gate;
    let reads = 0;
    const h = yield* helperHarness({
      access: "own",
      childScript: { session: () => Effect.succeed({ relist: Effect.succeed(true) }) },
      childDeps: {
        toolsMoved: Effect.suspend(() =>
          ++reads === 1 ? Effect.succeed(0) : Effect.as(ready.hold, 1),
        ),
      },
    });
    const started = yield* call(h, "last-bound", {
      engine: "codex",
      description: "Review",
      prompt: "Never send this.",
    });
    const child = h.child(started.id);
    const c = yield* child.opened;
    yield* ready.entered;
    yield* h.parent.session.setMode("plan");
    yield* ready.release;
    const result = yield* Effect.raceFirst(
      h.parent
        .whenEntry((e) => e.kind === "matter" && e.report === row("last-bound"))
        .pipe(Effect.map((report) => ({ report }))),
      Queue.take(c.prompts).pipe(Effect.map((prompt) => ({ prompt }))),
    );
    expect(result).toMatchObject({ report: { data: expect.stringContaining("access narrowed") } });
    expect(yield* Queue.size(c.prompts)).toBe(0);
  }),
);
it.effect.each([false, true])(
  "choices apply before the prompt with model first, reversed input %s",
  (reversed) =>
    Effect.gen(function* () {
      let model = "opus";
      let effort = "high";
      const options = [
        ...catalogue.options,
        {
          id: "reasoning_effort",
          name: "Effort",
          current: "high",
          values: [
            { value: "high", name: "High" },
            { value: "xhigh", name: "Extra" },
          ],
        },
      ];
      const h = yield* helperHarness({
        childScript: {
          catalogue: { ...catalogue, options },
          session: (c) =>
            Effect.succeed({
              setOption: ({ id, value }) =>
                Effect.sync(() => {
                  if (id === "model") {
                    model = value;
                    effort = "high";
                  } else effort = value;
                }),
              catalogue: Effect.sync(() => ({
                ...catalogue,
                options: options.map((o) => ({ ...o, current: o.id === "model" ? model : effort })),
              })),
              prompt: (p) =>
                c.emit({ kind: "turn-started", turn: p.turn }).pipe(
                  Effect.andThen(
                    c.emit({
                      kind: "text",
                      turn: p.turn,
                      message: "config",
                      delta: `${model}/${effort}`,
                    }),
                  ),
                  Effect.andThen(
                    c.emit({ kind: "turn-ended", turn: p.turn, end: { outcome: "completed" } }),
                  ),
                ),
            }),
        },
      });
      yield* call(h, "choices", {
        engine: "codex",
        description: "Review",
        prompt: "Review.",
        choices: reversed
          ? { reasoning_effort: "xhigh", model: "sonnet" }
          : { model: "sonnet", reasoning_effort: "xhigh" },
      });
      const report = yield* h.parent.whenEntry(
        (e) => e.kind === "matter" && e.text.endsWith("answered"),
      );
      expect(report).toMatchObject({ data: expect.stringContaining("sonnet/xhigh") });
    }),
);

const review = { engine: "codex", description: "Review", prompt: "Review it." };
const told = (entries: readonly Entry[], record: string) =>
  entries.filter((entry) => entry.kind === "matter" && entry.report === record);

it.effect(
  "a parent on another engine shows its helper's card, waiting since before the switch",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "asks" });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      yield* Effect.forkScoped(c.host.approve(approval("a1")));
      yield* h.parent.whenView((view) => view.helpers?.[0]?.approvals.length === 1);
      yield* h.switchParent("codex");
      expect((yield* h.parent.session.view).helpers?.[0]?.approvals).toHaveLength(1);
      // And it is shown there as it changes.
      yield* Effect.forkScoped(c.host.approve(approval("a2")));
      yield* h.parent.whenView((view) => view.helpers?.[0]?.approvals.length === 2);
    }),
);

it.effect(
  "a helper whose files are gone ends Failed as its parent opens, and its parent hears so once",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      yield* Queue.take((yield* h.child(id).opened).prompts);
      yield* h.closeChild(id, true);
      h.made.delete(id);
      yield* h.helpers.resume({ kind: "matter" }, yield* h.parent.session.transcript());
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "failed",
      );
      const said = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.report === row("sa1"),
      );
      expect(said).toMatchObject({ text: 'The subagent "Review" failed' });
      expect(said.kind === "matter" && said.data).toContain("SUBAGENT_UNKNOWN");
      // Its row's Stop finds nothing to stop, and says nothing more.
      yield* h.parent.session.stopSubagent(row("sa1"));
      expect(told(yield* h.parent.session.transcript(), row("sa1"))).toHaveLength(1);
    }),
);

it.effect("a start whose engine names no call it wrote is drawn as a row of its own", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    yield* h.parent.session.send({ text: "Work" });
    const c = yield* h.parent.opened;
    yield* Queue.take(c.prompts);
    // OpenCode's and Pi's requests name no call.
    const result = yield* h.parent.session.subagent({ tool: "start", input: review });
    expect(result.failed).toBe(false);
    const drawn = yield* h.parent.whenEntry(
      (entry) => entry.kind === "tool" && entry.subagent?.helper !== undefined,
    );
    expect(drawn).toMatchObject({ title: "Start a subagent", subagent: { description: "Review" } });
  }),
);

it.effect("a start refused where the engine names no call draws no row", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    yield* h.parent.session.send({ text: "Work" });
    const c = yield* h.parent.opened;
    yield* Queue.take(c.prompts);
    const refused = yield* h.parent.session.subagent({
      tool: "start",
      input: { ...review, access: "own" },
    });
    expect(refused).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_ACCESS_REFUSED"),
    });
    expect(h.parent.of("tool")).toEqual([]);
  }),
);

it.effect(
  "resuming a parent returns the names of resuming helpers once, and continueHeld resumes helpers held under ask",
  () =>
    Effect.gen(function* () {
      let mode: "always" | "ask" = "ask";
      const h = yield* helperHarness({
        access: "own",
        childDeps: { continues: () => Effect.succeed(mode) },
      });
      const started = yield* call(h, "sa1", {
        engine: "codex",
        description: "Review",
        prompt: "Review it.",
      });
      const id = started.id;
      const before = h.child(id);
      const cc = yield* before.opened;
      yield* Queue.take(cc.prompts);
      yield* h.closeChild(id, true);
      // Under "ask", automatic resume holds the helper and returns no resuming names.
      const entries = yield* h.parent.session.transcript();
      const firstResume = yield* h.helpers.resume({ kind: "matter" }, entries);
      expect(firstResume).toEqual([]);
      const heldChild = yield* h.whenOpen(id);
      expect(yield* Queue.size(heldChild.engine.opened)).toBe(0);
      // Calling continueHeld (as when the person clicks Continue on the parent) resumes the helper.
      const continued = yield* h.helpers.continueHeld({ kind: "matter" }, entries);
      expect(continued).toEqual(["Review"]);
      const again = yield* heldChild.opened;
      const carry = yield* Queue.take(again.prompts);
      expect(textOf(carry)).toContain(CONTINUE_TEXT);
      // Automatic resume under "always" is idempotent per starter life: a second call
      // returns the same resuming names without re-resuming the helper.
      mode = "always";
      const h2 = yield* helperHarness({
        access: "own",
        childDeps: { continues: () => Effect.succeed(mode) },
      });
      const started2 = yield* call(h2, "sa2", {
        engine: "codex",
        description: "Audit",
        prompt: "Audit it.",
      });
      const cc2 = yield* h2.child(started2.id).opened;
      yield* Queue.take(cc2.prompts);
      yield* h2.closeChild(started2.id, true);
      const entries2 = yield* h2.parent.session.transcript();
      expect(yield* h2.helpers.resume({ kind: "matter" }, entries2)).toEqual(["Audit"]);
      expect(yield* h2.helpers.resume({ kind: "matter" }, entries2)).toEqual(["Audit"]);
    }),
);
