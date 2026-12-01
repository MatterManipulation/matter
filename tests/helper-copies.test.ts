// A subagent in a worktree of its own: planned by its tree's quark as it
// starts, made ready before each of its messages.
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { HelpersDeps } from "../src/agent/helpers.ts";
import type { Entry } from "../src/home/transcript.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { QuarkConversation } from "../src/sdk/conversations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { call, helperHarness, row, startIn } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";
import { gate } from "./session-scenarios.ts";

const tree: QuarkConversation = {
  kind: "quark",
  installation: "11111111-1111-4111-8111-111111111111",
  key: "chat",
  record: "b".repeat(32),
};
const review = { engine: "codex", description: "Review", prompt: "Review it." };
const apart = { ...review, isolation: "worktree" };
const planned = {
  copy: "copy-1",
  folder: "/copies/one",
  label: "code/review",
  told: "Take it: git merge code/review",
};
const copy = { id: "copy-1", folder: "/copies/one", label: "code/review" };
const refusal = matterFailureOf({ code: "BRANCH_GONE", message: "Its branch is gone." });

type Plan = HelpersDeps["plan"];

/** A quark that plans `planned`, and opens a copy as `open` says. */
const worktrees = (
  options: {
    plan?: ReturnType<Plan>;
    open?: (copy: string) => Effect.Effect<string, typeof refusal>;
  } = {},
) => {
  const plans: Parameters<Plan>[] = [];
  const opened: string[] = [];
  return {
    plans,
    opened,
    plan: ((of, ask) =>
      Effect.suspend(() => {
        plans.push([of, ask]);
        return options.plan ?? Effect.succeed(planned);
      })) satisfies Plan,
    open: (id: string) =>
      Effect.suspend(() => {
        opened.push(id);
        return options.open?.(id) ?? Effect.succeed("Commit before you end.");
      }),
  };
};
const codeOf = (answer: { text: string }) => JSON.parse(answer.text).code;

it.effect.each([undefined, "shared"] as const)(
  "a subagent started with isolation %s works in its starter's folder, and no quark is asked",
  (isolation) =>
    Effect.gen(function* () {
      const copies = worktrees();
      const h = yield* helperHarness({ tree, copies });
      const started = yield* call(h, "sa1", { ...review, ...(isolation ? { isolation } : {}) });
      expect(started.failed).toBe(false);
      expect(h.made.get(started.id)?.record).not.toHaveProperty("copy");
      const c = yield* h.child(started.id).opened;
      expect(textOf(yield* Queue.take(c.prompts))).toBe("Review it.");
      expect(copies.plans).toEqual([]);
      expect(copies.opened).toEqual([]);
    }),
);

it.effect("a subagent started with a worktree keeps its copy, and its starter is told of it", () =>
  Effect.gen(function* () {
    const copies = worktrees();
    const h = yield* helperHarness({ tree, copies });
    const started = yield* call(h, "sa1", apart);
    expect(started.text).toContain("Take it: git merge code/review");
    expect(copies.plans).toEqual([[tree, { helper: started.id, name: "Review" }]]);
    expect(h.made.get(started.id)?.record.copy).toEqual(copy);
    expect(yield* h.parent.whenEntry((entry) => entry.id === row("sa1"))).toMatchObject({
      subagent: { runs: { copy: "code/review" } },
    });
  }),
);

it.effect("a start refused today is refused before its quark is asked", () =>
  Effect.gen(function* () {
    const copies = worktrees();
    const h = yield* helperHarness({ tree, copies, access: "asks" });
    const refused = yield* call(h, "sa1", { ...apart, access: "own" });
    expect(codeOf(refused)).toBe("SUBAGENT_ACCESS_REFUSED");
    expect(copies.plans).toEqual([]);
  }),
);

it.effect("a start whose worktree can't be planned starts nothing, in the quark's own words", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ tree, copies: worktrees({ plan: Effect.fail(refusal) }) });
    const refused = yield* call(h, "sa1", apart);
    expect(refused.failed).toBe(true);
    expect(codeOf(refused)).toBe("BRANCH_GONE");
    expect(h.made.size).toBe(0);
    expect(refused.id).toBe("");
  }),
);

it.effect(
  "a start cut off after its worktree was planned leaves no subagent, and another starts",
  () =>
    Effect.gen(function* () {
      const copies = worktrees();
      const h = yield* helperHarness({ tree, copies });
      // Its starter's journal has no such row: the start ends right after the plan.
      const cut = yield* h.helpers
        .forStarter(tree, "claude")
        .start({ input: apart, record: Effect.succeed("gone") });
      expect(codeOf(cut)).toBe("SUBAGENT_UNKNOWN");
      expect(copies.plans).toHaveLength(1);
      expect(h.made.size).toBe(0);
      const started = yield* call(h, "sa1", apart);
      expect(started.failed).toBe(false);
      expect(copies.plans[1]?.[1].helper).not.toBe(copies.plans[0]?.[1].helper);
    }),
);

it.effect("no quark makes Matter's own agent's subagents worktrees", () =>
  Effect.gen(function* () {
    const copies = worktrees();
    const h = yield* helperHarness({ copies });
    const refused = yield* call(h, "sa1", apart);
    expect(codeOf(refused)).toBe("SUBAGENT_NO_WORKTREE");
    expect(h.made.size).toBe(0);
    expect(copies.plans).toEqual([]);
  }),
);

it.effect("a worktree on another computer is refused, and that computer is asked nothing", () =>
  Effect.gen(function* () {
    const copies = worktrees();
    const asked: string[] = [];
    const h = yield* helperHarness({
      tree,
      copies,
      elsewhere: {
        ask: (_computer, ask) => {
          if (ask.kind === "tool") asked.push(ask.call.tool);
          return Effect.fail(refusal);
        },
      },
    });
    const on = { id: "c1", name: "Mac", device: "d1" };
    const refused = yield* call(h, "sa1", apart, on);
    expect(codeOf(refused)).toBe("SUBAGENT_INPUT");
    expect(asked).toEqual([]);
    // Its one isolation there is shared.
    yield* call(h, "sa2", { ...review, isolation: "shared" }, on);
    expect(asked).toEqual([MATTER_TOOLS.subagentStart]);
    expect(copies.plans).toEqual([]);
  }),
);

it.effect("a subagent's subagent shares its worktree, and one of its own starts from it", () =>
  Effect.gen(function* () {
    const copies = worktrees();
    const h = yield* helperHarness({ tree, copies });
    const one = (yield* call(h, "sa1", apart)).id;
    const child = h.child(one);
    const c = yield* child.opened;
    const turn = (yield* Queue.take(c.prompts)).turn;
    const tests = { engine: "opencode", description: "Tests", prompt: "Run them." };
    const shared = yield* startIn(child, c, turn, "sb1", { ...tests, isolation: "shared" });
    expect(h.made.get(shared.id)?.record.copy).toEqual(copy);
    expect(copies.plans).toHaveLength(1);
    // The one it shares with made it: its own start from the same copy.
    const second = h.child(shared.id);
    const c2 = yield* second.opened;
    const turn2 = (yield* Queue.take(c2.prompts)).turn;
    expect(copies.opened).toEqual(["copy-1", "copy-1"]);
    const own = yield* startIn(second, c2, turn2, "sc1", apart);
    expect(copies.plans[1]).toEqual([tree, { helper: own.id, starter: "copy-1", name: "Review" }]);
  }),
);

it.effect("its message waits for its worktree, its row says so, and it is told of it once", () =>
  Effect.gen(function* () {
    const made = yield* gate;
    let told = "Commit before you end.";
    const copies = worktrees({
      open: () => made.hold.pipe(Effect.andThen(Effect.sync(() => told))),
    });
    const h = yield* helperHarness({ tree, copies });
    const id = (yield* call(h, "sa1", apart)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    yield* made.entered;
    yield* h.parent.whenEntry(
      (entry) =>
        entry.kind === "tool" &&
        entry.id === row("sa1") &&
        entry.subagent?.summary === "Making its worktree",
    );
    expect(yield* Queue.size(c.prompts)).toBe(0);
    yield* made.release;
    const first = yield* Queue.take(c.prompts);
    expect(textOf(first)).toContain("Commit before you end.");
    expect(textOf(first)).toContain("Review it.");
    yield* child.whenView((view) => !view.preparing);
    yield* child.finish(c, first.turn);
    // Each message asks again, and what it heard isn't said again.
    yield* child.session.send({ text: "And its tests." });
    const second = yield* Queue.take(c.prompts);
    expect(copies.opened).toEqual(["copy-1", "copy-1"]);
    expect(textOf(second)).toBe("And its tests.");
    yield* child.finish(c, second.turn);
    // Made again with another port, it is told.
    told = "PORT is 4101 now.";
    yield* child.session.send({ text: "Run it." });
    const third = yield* Queue.take(c.prompts);
    expect(textOf(third)).toContain("PORT is 4101 now.");
  }),
);

it.effect("Stop while its worktree is made ends the ask and never reaches its engine", () =>
  Effect.gen(function* () {
    const making = yield* gate;
    const ended = yield* Deferred.make<void>();
    const copies = worktrees({
      open: () =>
        copies.opened.length > 1
          ? Effect.succeed("Commit before you end.")
          : making.hold.pipe(
              Effect.as(""),
              Effect.onInterrupt(() => Deferred.succeed(ended, undefined)),
            ),
    });
    const h = yield* helperHarness({ tree, copies });
    const id = (yield* call(h, "sa1", apart)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    yield* making.entered;
    yield* child.session.stop();
    yield* Deferred.await(ended);
    yield* child.whenEntry(
      (entry) => entry.kind === "matter" && entry.delivery.state === "dropped",
    );
    yield* child.whenView((view) => !view.running && !view.preparing);
    // The same engine takes the next message.
    yield* child.session.send({ text: "Go on." });
    expect(textOf(yield* Queue.take(c.prompts))).toContain("Go on.");
    expect(yield* Queue.size(c.prompts)).toBe(0);
  }),
);

it.effect(
  "Stop once its worktree is ready, right before the prompt, still never reaches its engine",
  () =>
    Effect.gen(function* () {
      const reading = yield* gate;
      const copies = worktrees();
      const h = yield* helperHarness({
        tree,
        copies,
        access: "own",
        childDeps: {
          bound: () =>
            (copies.opened.length > 0 ? reading.hold : Effect.void).pipe(
              Effect.as("agent-full-access"),
            ),
        },
      });
      const child = h.child((yield* call(h, "sa1", apart)).id);
      const c = yield* child.opened;
      yield* reading.entered;
      yield* child.session.stop();
      yield* reading.release;
      yield* child.whenEntry(
        (entry) => entry.kind === "matter" && entry.delivery.state === "dropped",
      );
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }),
);

it.effect.each(["its engine", "Matter"] as const)(
  "a message cut off by %s's end while its worktree was made never reaches an engine, and its starter is told once",
  (ended) =>
    Effect.gen(function* () {
      const making = yield* gate;
      const copies = worktrees({ open: () => making.hold.pipe(Effect.as("Ready.")) });
      const h = yield* helperHarness({ tree, copies });
      const id = (yield* call(h, "sa1", apart)).id;
      const c = yield* h.child(id).opened;
      yield* making.entered;
      if (ended === "Matter") {
        yield* h.closeChild(id, true);
        yield* h.helpers.resume(tree, yield* h.parent.session.transcript());
      } else yield* c.end("Codex ended");
      const told = (entry: Entry) => entry.kind === "matter" && entry.report === row("sa1");
      expect(yield* h.parent.whenEntry(told)).toMatchObject({
        text: expect.stringMatching(/^Couldn.t confirm that the subagent ".+" took the work$/),
        ended: { state: "failed", line: "Couldn't confirm it took the work" },
      });
      expect((yield* h.child(id).session.transcript())[0]).toMatchObject({
        kind: "matter",
        delivery: { state: "unknown" },
      });
      yield* making.release;
      expect(yield* Queue.size(c.prompts)).toBe(0);
      // Read again, it says nothing more.
      yield* h.closeChild(id, true);
      yield* h.helpers.resume(tree, yield* h.parent.session.transcript());
      expect((yield* h.parent.session.transcript()).filter(told)).toHaveLength(1);
    }),
);

it.effect("a worktree that can't be made ready refuses the message and tells the starter", () =>
  Effect.gen(function* () {
    const copies = worktrees({ open: () => Effect.fail(refusal) });
    const h = yield* helperHarness({ tree, copies });
    const id = (yield* call(h, "sa1", apart)).id;
    const child = h.child(id);
    const c = yield* child.opened;
    const refused = yield* child.whenEntry(
      (entry) => entry.kind === "matter" && entry.delivery.state === "rejected",
    );
    expect(refused).toMatchObject({ delivery: { reason: "Its branch is gone." } });
    expect(yield* Queue.size(c.prompts)).toBe(0);
    expect(
      yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1")),
    ).toMatchObject({ data: "Its branch is gone.", ended: { state: "failed" } });
  }),
);
