import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { Entry } from "../src/home/transcript.ts";
import { call, helperHarness, row } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";
import { approval } from "./session-scenarios.ts";

const review = { engine: "codex", description: "Review", prompt: "Review it." };
const told = (entries: readonly Entry[], record: string) =>
  entries.filter((entry) => entry.kind === "matter" && entry.report === record);

it.effect("a helper whose engine needs sign-in tells its parent's agent its task can't start", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({
      childScript: { identity: Effect.succeed({ signedIn: false }) },
    });
    yield* call(h, "sa1", review);
    const said = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.report === row("sa1"),
    );
    expect(said).toMatchObject({
      text: 'Codex subagent "Review" failed',
      data: "Nobody is signed in to Codex",
    });
    yield* h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "failed",
    );
  }),
);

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

it.effect("a helper's end told before Matter quit is not told again once it is held anew", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Done." });
    yield* child.finish(c, work.turn);
    // Its parent's agent hears it, in a turn of its own.
    const pc = h.connected.current;
    if (!pc) throw new Error("No parent connection");
    const heard = yield* Queue.take(pc.prompts);
    expect(textOf(heard)).toContain('Codex subagent "Review" answered');
    yield* h.parent.finish(pc, heard.turn);
    // What it told lived in memory: gone with Matter's end.
    yield* h.closeChild(id, false);
    yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
    // Read anew, every turn it ran is read again; then the person writes to
    // it, and once its row says that turn's reply, the reading before is done.
    const again = yield* h.whenOpen(id);
    yield* again.session.send({ text: "And?" });
    const c2 = yield* again.opened;
    const p2 = yield* Queue.take(c2.prompts);
    yield* c2.emit({ kind: "text", turn: p2.turn, message: "m2", delta: "Second." });
    yield* again.finish(c2, p2.turn);
    yield* h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") &&
        entry.kind === "tool" &&
        (entry.output ?? "").includes("Second."),
    );
    expect(told(yield* h.parent.session.transcript(), row("sa1"))).toHaveLength(1);
    // And its agent heard it once.
    expect(Option.isNone(yield* Queue.poll(pc.prompts))).toBe(true);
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
  "who stopped a helper before Matter restarted is nobody's word; since, it is theirs",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const id = (yield* call(h, "sa1", review)).id;
      const before = h.child(id);
      yield* Queue.take((yield* before.opened).prompts);
      // Its starter's agent stops it, which tells that agent nothing.
      yield* h.helpers.forStarter({ kind: "matter" }, "claude").stop({ subagent: id });
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === row("sa1") && entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      expect(told(yield* h.parent.session.transcript(), row("sa1"))).toEqual([]);
      yield* h.closeChild(id, true);
      yield* h.restart();
      yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      const said = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.report === row("sa1"),
      );
      expect(said).toMatchObject({
        text: 'The subagent "Review" was stopped',
        ended: { state: "stopped" },
      });
      // Given more work, which the person stops.
      const again = yield* h.whenOpen(id);
      yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: id, message: "Once more." },
      });
      const c = yield* again.opened;
      const work = yield* Queue.take(c.prompts);
      yield* again.session.stop();
      yield* again.whenEntry((entry) => entry.kind === "turn" && entry.id === work.turn);
      yield* h.parent.whenEntry((entry) => entry.id === `helper:${id}:${work.turn}`);
      expect(
        told(yield* h.parent.session.transcript(), row("sa1")).map((entry) =>
          entry.kind === "matter" ? entry.text : undefined,
        ),
      ).toEqual(['The subagent "Review" was stopped', 'The person stopped the subagent "Review"']);
    }),
);
