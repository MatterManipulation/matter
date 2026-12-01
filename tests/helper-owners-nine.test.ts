// Helpers: every agent of a tree reads and sends to any helper in it; a
// helper steps down as T3 Code's does; and the person's pick of a helper's
// mode wins.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect, vi } from "vitest";
import { ModeRefused } from "../src/agent/drivers/engine.ts";
import { helperHere } from "../src/sdk/agent-entries.ts";
import type { HelperConversation } from "../src/sdk/conversations.ts";
import { call, helperHarness, startIn } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";

type H = Effect.Success<ReturnType<typeof helperHarness>>;

const review = { engine: "codex", description: "Review", prompt: "Review it." };
const tests = { engine: "opencode", description: "Tests", prompt: "Run them." };
const address = (helper: string): HelperConversation => ({
  kind: "helper",
  parent: { kind: "matter" },
  helper,
});
const codeOf = (result: { text: string }) => JSON.parse(result.text).code;

/** The tree's agent starts a Codex helper, which starts an OpenCode one in
 * its first turn, still running; the second's first turn, running. */
const tree = Effect.fn(function* (h: H) {
  const one = (yield* call(h, "sa1", review)).id;
  const child = h.child(one);
  const c1 = yield* child.opened;
  const t1 = yield* Queue.take(c1.prompts);
  const two = (yield* startIn(child, c1, t1.turn, "sb1", tests)).id;
  const second = h.child(two);
  const c2 = yield* second.opened;
  const work = yield* Queue.take(c2.prompts);
  return { one, child, c1, t1, two, second, c2, work };
});

/** The person narrows the tree to `mode`, once its session is open: its
 * agent starts a helper first. */
const narrowTo = Effect.fn(function* (h: H, mode: string) {
  yield* call(h, "sa0", review);
  yield* h.parent.session.setMode(mode);
  yield* h.parent.whenView((view) => view.mode?.current === mode);
});

// 1. "Read and send for all" ---------------------------------------------

it.effect(
  "the tree's agent reads and sends to a helper a helper started, named as its writer; the end goes to the starter",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      const root = h.parent.session;
      const read = yield* root.subagent({ tool: "read", input: { subagent: t.two } });
      expect(read.failed).toBe(false);
      expect(read.text).toContain("Tests");
      yield* t.second.finish(t.c2, t.work.turn);
      const sent = yield* root.subagent({
        tool: "send",
        input: { subagent: t.two, message: "More." },
      });
      expect(sent.failed).toBe(false);
      const next = yield* Queue.take(t.c2.prompts);
      expect(textOf(next)).toBe("More.");
      const given = (yield* t.second.session.transcript()).filter(
        (entry) => entry.kind === "matter" && entry.text === "More.",
      );
      expect(given.map((entry) => entry.kind === "matter" && entry.writer)).toEqual([
        { kind: "matter" },
      ]);
      // Its end is its starter's to hear, whoever gave it the work.
      yield* t.child.finish(t.c1, t.t1.turn);
      yield* t.c2.emit({ kind: "text", turn: next.turn, message: "m2", delta: "Done." });
      yield* t.second.finish(t.c2, next.turn);
      yield* t.child.whenEntry(
        (entry) => entry.kind === "matter" && entry.id.startsWith(`helper:${t.two}:`),
      );
      expect(
        (yield* root.transcript()).some((entry) => entry.id.startsWith(`helper:${t.two}:`)),
      ).toBe(false);
    }),
);

it.effect("a helper reads and sends to its sibling, but stops only its own", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    const sibling = (yield* call(h, "sa2", tests)).id;
    const theirs = h.child(sibling);
    const cs = yield* theirs.opened;
    const work = yield* Queue.take(cs.prompts);
    const by = t.child.session;
    const read = yield* by.subagent({ tool: "read", input: { subagent: sibling } });
    expect(read.failed).toBe(false);
    const sent = yield* by.subagent({
      tool: "send",
      input: { subagent: sibling, message: "Also this." },
    });
    expect(sent.failed).toBe(false);
    const stopped = yield* by.subagent({ tool: "stop", input: { subagent: sibling } });
    expect(stopped.failed).toBe(true);
    expect(codeOf(stopped)).toBe("SUBAGENT_NOT_YOURS");
    expect((yield* theirs.session.view).running).toBe(true);
    yield* theirs.finish(cs, work.turn);
  }),
);

it.effect("the tree's own agent stops a helper a helper started", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    const stopped = yield* h.parent.session.subagent({
      tool: "stop",
      input: { subagent: t.two },
    });
    expect(stopped).toEqual({ text: 'Subagent "Tests" stopped.', failed: false });
  }),
);

it.effect("answer and wait stay the starter's: another's helper is unknown to them", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    const root = h.parent.session;
    const waited = yield* root.subagent({ tool: "wait", input: { subagents: [t.two] } });
    expect(codeOf(waited)).toBe("SUBAGENT_UNKNOWN");
    const unknown = "c".repeat(32);
    for (const tool of ["read", "send", "stop"] as const) {
      const input = tool === "send" ? { subagent: unknown, message: "Hi." } : { subagent: unknown };
      const none = yield* root.subagent({ tool, input });
      expect(none.failed, tool).toBe(true);
    }
  }),
);

// 2. "As T3: step down" ---------------------------------------------------

it.effect("a start naming no engine is refused as its input", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const started = yield* call(h, "sa1", { engine: "cursor", description: "D", prompt: "P" });
    expect(codeOf(started)).toBe("SUBAGENT_INPUT");
    expect(started.text).toContain("Matter has no engine cursor");
  }),
);

it.effect.each([
  { tree: "own", engine: "pi", ran: "own" },
  { tree: "default", engine: "pi", ran: "asks" },
  { tree: "plan", engine: "pi", ran: "read-only" },
] as const)(
  "an inherited access steps down within the bound: $engine under $tree runs $ran",
  ({ tree, engine, ran }) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      if (tree !== "own") yield* narrowTo(h, tree);
      const started = yield* call(h, "sa1", { engine, description: "Look", prompt: "Look." });
      expect(started.failed).toBe(false);
      const one = h.made.get(started.id);
      expect(one?.start.mode).toBe(ran);
    }),
);

// 3. "Exactly as T3: your pick wins" --------------------------------------

it.effect(
  "the person's mode on a helper is its mode, broader than its tree's, kept across its turns until they change it",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "asks" });
      const one = (yield* call(h, "sa1", review)).id;
      const child = h.child(one);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      expect(c.start.mode).toBe("read-only");
      yield* child.finish(c, work.turn);
      yield* h.helpers.chosenMode(address(one), "agent-full-access");
      expect(h.made.get(one)?.record.chosenMode).toBe("agent-full-access");
      expect((yield* child.session.view).mode?.current).toBe("agent-full-access");
      expect(yield* h.helpers.bound(address(one))).toBe("agent-full-access");
      // Its next turn starts in it, though its tree stays at Asks.
      yield* h.parent.session.subagent({ tool: "send", input: { subagent: one, message: "Go." } });
      yield* Queue.take(c.prompts);
      expect((yield* child.session.view).mode?.current).toBe("agent-full-access");
      // The person narrows it again: that is its mode now.
      yield* h.helpers.chosenMode(address(one), "plan");
      expect(h.made.get(one)?.record.chosenMode).toBe("plan");
      expect(yield* h.helpers.bound(address(one))).toBe("plan");
    }),
);

it.effect(
  "the person's narrower pick stands when its engine can't take it this moment: the next turn starts in it",
  () =>
    Effect.gen(function* () {
      // The helper's engine refuses the first change of mode asked of it.
      let refuses = true;
      const h = yield* helperHarness({
        access: "own",
        childScript: {
          session: () =>
            Effect.succeed({
              setMode: () =>
                refuses ? Effect.fail(new ModeRefused({ message: "Not now" })) : Effect.void,
            }),
        },
      });
      const one = (yield* call(h, "sa1", review)).id;
      const child = h.child(one);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      yield* child.finish(c, work.turn);
      expect(yield* h.helpers.bound(address(one))).toBe("agent-full-access");
      yield* Effect.flip(h.helpers.chosenMode(address(one), "read-only"));
      // Kept though it couldn't be applied: never back to the broader one.
      expect(h.made.get(one)?.record.chosenMode).toBe("read-only");
      expect(yield* h.helpers.bound(address(one))).toBe("read-only");
      refuses = false;
    }),
);

it.effect("a mode a helper's engine doesn't offer is no pick: nothing is kept", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    const one = (yield* call(h, "sa1", review)).id;
    const child = h.child(one);
    const c = yield* child.opened;
    yield* child.finish(c, (yield* Queue.take(c.prompts)).turn);
    yield* Effect.flip(h.helpers.chosenMode(address(one), "no-such-mode"));
    expect(h.made.get(one)?.record.chosenMode).toBeUndefined();
  }),
);

it.effect("a helper whose mode the person raised starts helpers within its tree's bound", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    const one = (yield* call(h, "sa1", review)).id;
    const child = h.child(one);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    yield* h.helpers.chosenMode(address(one), "agent-full-access");
    const asked = yield* startIn(child, c, work.turn, "sb1", { ...tests, access: "own" });
    expect(codeOf(asked)).toBe("SUBAGENT_ACCESS_REFUSED");
    const started = yield* startIn(child, c, work.turn, "sb2", tests);
    expect(h.made.get(started.id)?.start.mode).toBe("supervised");
  }),
);

it.effect("no agent sets a helper's mode: a start, a send and a tool call leave it unchosen", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "asks" });
    const root = h.parent.session;
    // A start can't carry it.
    const start = yield* call(h, "sa0", { ...review, chosenMode: "agent-full-access" });
    expect(codeOf(start)).toBe("SUBAGENT_INPUT");
    const one = (yield* call(h, "sa1", tests)).id;
    const child = h.child(one);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    // A send can't carry it.
    const send = yield* root.subagent({
      tool: "send",
      input: { subagent: one, message: "Work on your own.", mode: "full-access" },
    });
    expect(codeOf(send)).toBe("SUBAGENT_INPUT");
    // The helper's own engine moves its mode by a tool of its own: its next
    // turn starts within its bound again.
    yield* c.emit({ kind: "mode", mode: "full-access" });
    yield* child.finish(c, work.turn);
    yield* root.subagent({ tool: "send", input: { subagent: one, message: "Next." } });
    yield* child.whenView((view) => view.mode?.current === "supervised");
    expect(h.made.get(one)?.record.chosenMode).toBeUndefined();
  }),
);

// 4. A helper reaches another of its tree by its name (the ninth look) -------

it.effect(
  "a helper reads and sends to another of its tree by its name, and a read naming none lists the tree, it marked",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      const by = t.second.session;
      const read = yield* by.subagent({ tool: "read", input: { subagent: "Review" } });
      expect(read.failed).toBe(false);
      expect(read.text).toMatch(/^"Review" on Codex /);
      const listed = yield* by.subagent({ tool: "read", input: {} });
      expect(listed.text.split("\n")).toEqual([
        expect.stringMatching(/^"Review" on Codex .*: working/),
        expect.stringMatching(/^"Tests" \(you\) on OpenCode .*: working/),
        "Message one with matter_subagent_send: subagent is its name, or its ID where one is shown.",
      ]);
      const sent = yield* by.subagent({
        tool: "send",
        input: { subagent: "Review", message: "Tests hi." },
      });
      // Its reply is its starter's: the sender isn't told it comes to it.
      expect(sent).toEqual({
        text: 'Sent to "Review": its reply goes to the agent that started it.',
        failed: false,
      });
      // Nothing an agent reads of them gives it an ID to print.
      for (const text of [read.text, listed.text, sent.text]) {
        expect(text).not.toContain(t.one);
        expect(text).not.toContain(t.two);
      }
    }),
);

it.effect("a name nobody of the tree has is answered with who is there", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const t = yield* tree(h);
    const unknown = yield* t.second.session.subagent({
      tool: "read",
      input: { subagent: "Delegate" },
    });
    expect(codeOf(unknown)).toBe("SUBAGENT_UNKNOWN");
    expect(JSON.parse(unknown.text).guidance).toBe(
      'Here: "Review" (running), "Tests" (you, running).',
    );
  }),
);

it.effect("a name two helpers share is refused naming both by ID, which reaches each", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = (yield* call(h, "sa1", { ...review, description: "Note" })).id;
    const b = (yield* call(h, "sa2", { ...tests, description: "Note" })).id;
    const root = h.parent.session;
    const shared = yield* root.subagent({
      tool: "send",
      input: { subagent: "Note", message: "Hi." },
    });
    expect(codeOf(shared)).toBe("SUBAGENT_NAME_SHARED");
    expect(JSON.parse(shared.text).guidance).toBe(
      `Name the one you mean by its ID: ${a} (running), ${b} (running).`,
    );
    const listed = (yield* root.subagent({ tool: "read", input: {} })).text;
    expect(listed).toContain(`"Note" (ID ${a}) on Codex`);
    expect(listed).toContain(`"Note" (ID ${b}) on OpenCode`);
    expect(yield* root.subagent({ tool: "read", input: { subagent: b } })).toMatchObject({
      failed: false,
      text: expect.stringMatching(/^"Note" on OpenCode/),
    });
  }),
);

it.effect("the start's answer names its helper, with no ID to print", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const started = yield* call(h, "sa1", review);
    expect(started.text).toMatch(/^Subagent "Review" on Codex started \(/);
    expect(started.text).not.toContain(started.id);
  }),
);

// 5. A helper's mode at a glance, and what its starter hears (the ninth look)

it.effect(
  "a helper's row says the mode its narrowed tree sets it to at once, and its next turn runs in it",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "asks" });
      const one = (yield* call(h, "sa1", { ...review, engine: "claude" })).id;
      const child = h.child(one);
      const c = yield* child.opened;
      const first = yield* Queue.take(c.prompts);
      yield* child.finish(c, first.turn);
      const rowSays = (access: string) =>
        h.parent.whenEntry(
          (entry) =>
            entry.kind === "tool" &&
            entry.subagent !== undefined &&
            helperHere(entry.subagent.helper) === one &&
            entry.subagent.state === "done" &&
            entry.subagent.runs?.access === access,
        );
      yield* rowSays("Asks before each change");
      // The person narrows the tree; the helper takes no turn meanwhile.
      yield* h.parent.session.setMode("plan");
      yield* rowSays("Plan");
      yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "Review", message: "Next." },
      });
      yield* Queue.take(c.prompts);
      expect((yield* child.session.view).mode?.current).toBe("plan");
    }),
);

it.effect(
  "its starter hears, with a helper's end, that the person wrote to it and set its mode, once, and never their words",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "asks" });
      const one = (yield* call(h, "sa1", { ...review, engine: "claude" })).id;
      const child = h.child(one);
      const c = yield* child.opened;
      const told = (turn: string) =>
        h.parent
          .whenEntry((entry) => entry.kind === "matter" && entry.id === `helper:${one}:${turn}`)
          .pipe(Effect.map((entry) => (entry.kind === "matter" ? (entry.data ?? "") : "")));
      const work = Effect.fn(function* (message: string) {
        yield* h.parent.session.subagent({
          tool: "send",
          input: { subagent: "Review", message },
        });
        const turn = (yield* Queue.take(c.prompts)).turn;
        yield* child.finish(c, turn);
        return yield* told(turn);
      });
      const first = yield* Queue.take(c.prompts);
      yield* child.finish(c, first.turn);
      expect(yield* told(first.turn)).not.toContain("The person");
      // In its view, the person writes to it and picks its mode.
      yield* child.session.send({ text: "The person's own words." });
      const theirs = yield* Queue.take(c.prompts);
      yield* child.finish(c, theirs.turn);
      yield* h.helpers.chosenMode(address(one), "bypassPermissions");
      const next = yield* work("Go on.");
      expect(next.split("\n\n").slice(0, 2)).toEqual([
        "The person wrote to it in its view.",
        "The person set its mode to Works on its own.",
      ]);
      expect(next).not.toContain("The person's own words.");
      // Said once: the end after says neither.
      expect(yield* work("And more.")).not.toContain("The person");
    }),
);

it.effect("a helper's row times its current work, and once ended its latest turn alone", () =>
  Effect.gen(function* () {
    // Its journal stamps entries with the wall clock.
    const now = 1_000_000;
    vi.useFakeTimers({ toFake: ["Date"], now });
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    const h = yield* helperHarness();
    const one = (yield* call(h, "sa1", review)).id;
    const child = h.child(one);
    const c = yield* child.opened;
    const first = yield* Queue.take(c.prompts);
    vi.setSystemTime(now + 48_000);
    yield* child.finish(c, first.turn);
    // Ten minutes with no work, then a short turn.
    vi.setSystemTime(now + 648_000);
    yield* h.parent.session.subagent({
      tool: "send",
      input: { subagent: "Review", message: "More." },
    });
    const next = yield* Queue.take(c.prompts);
    yield* h.parent.whenEntry(
      (entry) =>
        entry.kind === "tool" &&
        entry.subagent?.state === "running" &&
        entry.subagent.startedAt === now + 648_000,
    );
    vi.setSystemTime(now + 650_000);
    yield* child.finish(c, next.turn);
    const ended = (yield* child.session.transcript()).findLast((entry) => entry.kind === "turn");
    const row = yield* h.parent.whenEntry(
      (entry) =>
        entry.kind === "tool" &&
        entry.subagent !== undefined &&
        helperHere(entry.subagent.helper) === one &&
        entry.subagent.state === "done" &&
        entry.subagent.endedAt === ended?.at,
    );
    const { startedAt = 0, endedAt = 0 } = (row.kind === "tool" && row.subagent) || {};
    expect(endedAt - startedAt).toBe(2_000);
  }),
);

// 6. The re-read of the ninth look's fixes ---------------------------------

it.effect(
  "naming and listing helpers opens none of them: only the one an operation names is held",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const t = yield* tree(h);
      yield* t.second.finish(t.c2, t.work.turn);
      yield* t.child.whenEntry(
        (entry) =>
          entry.kind === "tool" &&
          entry.subagent !== undefined &&
          helperHere(entry.subagent.helper) === t.two &&
          entry.subagent.state === "done",
      );
      yield* t.child.finish(t.c1, t.t1.turn);
      // Its helper's end, told to it, is a turn of its own.
      const told = yield* Queue.take(t.c1.prompts);
      yield* t.child.finish(t.c1, told.turn);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "tool" &&
          entry.subagent !== undefined &&
          helperHere(entry.subagent.helper) === t.one &&
          entry.subagent.state === "done",
      );
      // Both closed, as finished helpers are after a restart.
      yield* h.closeChild(t.two, false);
      yield* h.closeChild(t.one, false);
      const opened = (id: string) => h.made.get(id)?.harness !== undefined;
      const listed = (yield* h.parent.session.subagent({ tool: "read", input: {} })).text;
      expect(listed.split("\n").slice(0, 2)).toEqual([
        expect.stringMatching(/^"Review" on Codex .*: done\.$/),
        expect.stringMatching(/^"Tests" on OpenCode .*: done\.$/),
      ]);
      expect([opened(t.one), opened(t.two)]).toEqual([false, false]);
      const unknown = yield* h.parent.session.subagent({
        tool: "read",
        input: { subagent: "Nobody" },
      });
      expect(JSON.parse(unknown.text).guidance).toBe('Here: "Review" (done), "Tests" (done).');
      expect([opened(t.one), opened(t.two)]).toEqual([false, false]);
      yield* h.parent.session.subagent({ tool: "read", input: { subagent: "Tests" } });
      expect([opened(t.one), opened(t.two)]).toEqual([false, true]);
    }),
);

it.effect(
  "a running turn's mode stays on its row until its end, the narrowed one said as waiting for it, on an engine that takes a mode between turns",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const one = (yield* call(h, "sa1", review)).id;
      const child = h.child(one);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const rowSays = (access: string, next: string | undefined) =>
        h.parent.whenEntry(
          (entry) =>
            entry.kind === "tool" &&
            entry.subagent !== undefined &&
            helperHere(entry.subagent.helper) === one &&
            entry.subagent.runs?.access === access &&
            entry.subagent.runs.next === next,
        );
      yield* rowSays("Works on its own", undefined);
      yield* h.parent.session.setMode("plan");
      yield* rowSays("Works on its own", "Plan");
      expect((yield* child.session.view).mode?.current).toBe("agent-full-access");
      yield* child.finish(c, work.turn);
      yield* rowSays("Plan", undefined);
    }),
);

it.effect("an exact ID reaches its helper, even where another's name is that ID", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = (yield* call(h, "sa1", review)).id;
    const b = (yield* call(h, "sa2", { ...tests, description: a })).id;
    const sent = yield* h.parent.session.subagent({
      tool: "send",
      input: { subagent: a, message: "Hi." },
    });
    expect(sent.text).toMatch(/^Sent to "Review"/);
    // The name reaches the other only where no ID is it: by its own ID here.
    const other = yield* h.parent.session.subagent({
      tool: "send",
      input: { subagent: b, message: "Hi." },
    });
    expect(other.text).toMatch(new RegExp(`^Sent to "${a}"`));
  }),
);
