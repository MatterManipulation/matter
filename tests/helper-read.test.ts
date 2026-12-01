import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { publicEntry } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { AgentStamp } from "../src/sdk/agent-stamp.ts";
import { call, helperHarness } from "./helper-harness.ts";
import { approval } from "./session-scenarios.ts";

const review = { engine: "codex", description: "Review", prompt: "Review it." };

type H = Effect.Success<ReturnType<typeof helperHarness>>;
const read = (h: H, subagent: string, before?: string) =>
  h.parent.session.subagent({
    tool: "read",
    input: { subagent, ...(before === undefined ? {} : { before }) },
  });

it.effect("a read says what its row says: thinking after its step, waiting on its card, done", () =>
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
    expect(working.text).toContain('"Review" on Codex');
    expect(working.text).not.toContain(id);
    // Its step ended: it thinks, as its conversation's working line says.
    expect(working.text).toMatch(/working for \d+s: Thinking/);
    expect(working.text).toContain("**Your message:** Review it.");
    expect(working.text).toContain("- Read README.md (completed)");
    // What a call output is never read.
    expect(working.text).not.toContain("secret file text");
    yield* Effect.forkScoped(c.host.approve(approval("a1")));
    yield* child.whenView((view) => view.approvals.length === 1);
    expect((yield* read(h, id)).text).toContain("waiting for the person: Remove files");
    const card = (yield* child.session.view).approvals[0];
    if (!card) throw new Error("No card");
    yield* child.session.answer(card.id, "yes");
    yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "All good." });
    yield* child.finish(c, work.turn);
    yield* child.whenView((view) => !view.running);
    const done = yield* read(h, id);
    expect(done.text).toContain(": done.");
    expect(done.text.split("\n\n").slice(-2)).toEqual([
      "**It:** All good.",
      'Message it with matter_subagent_send with subagent "Review" and your message.',
    ]);
  }),
);

it.effect("a read that fails or stops says so, with why", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: work.turn,
      end: { outcome: "failed", cause: "overloaded" },
    });
    yield* child.whenView((view) => !view.running);
    expect((yield* read(h, id)).text).toMatch(/: failed: .+\./);
    yield* call(h, "sa2", { ...review, prompt: "Again.", subagent: id });
    const again = yield* Queue.take(c.prompts);
    yield* child.session.stop();
    yield* child.whenEntry((entry) => entry.kind === "turn" && entry.id === again.turn);
    expect((yield* read(h, id)).text).toContain(": stopped.");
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

it.effect("a read of an ID that isn't the caller's own helper finds nothing", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const id = (yield* call(h, "sa1", review)).id;
    const other = h.helpers.forStarter(
      { kind: "quark", installation: "other", key: "k", record: "r" },
      "claude",
    );
    expect(yield* other.read({ subagent: id })).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_UNKNOWN"),
    });
    expect(yield* read(h, "f".repeat(32))).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_UNKNOWN"),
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

it.effect("a helper that ends with a plan reads it, as its answer", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "own" });
    const id = (yield* call(h, "sa1", { ...review, access: "read" })).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "proposal", turn: work.turn, id: "plan", text: "1. Read\n2. Report" });
    yield* child.whenEntry((entry) => entry.kind === "proposal");
    yield* child.finish(c, work.turn);
    yield* child.whenView((view) => !view.running);
    const done = (yield* read(h, id)).text;
    expect(done).toContain(": done.");
    expect(done).toContain("1. Read\n2. Report");
  }),
);

it("a helper's task names Lead for its root agent and the subagent's own name for a starting subagent", () => {
  const task = (writer: AgentStamp | { kind: "helper"; description: string }) =>
    publicEntry({
      kind: "matter",
      id: "m1",
      at: 1,
      text: "Review it.",
      writer,
      delivery: { state: "accepted", turn: "t1" },
    } as Entry);
  expect(task({ kind: "matter" })).toMatchObject({
    from: { kind: "agent", name: "Lead" },
  });
  expect(task({ kind: "quark", quark: "Code", name: "List repository files" })).toMatchObject({
    from: { kind: "agent", name: "Lead" },
  });
  expect(task({ kind: "helper", description: "Delegate" })).toMatchObject({
    from: { kind: "agent", name: "Delegate" },
  });
});
