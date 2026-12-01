// X's half of agent links: a helper started on another computer, its row
// first, the follow that brings back how it goes, and what reaches it by
// its row's address. The other computer is a fake (`fake-computer.ts`).
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import type { HelperOrigin } from "../src/contract/computer-agents.ts";
import { HomeFileUnreadable } from "../src/home/file.ts";
import { fakeComputer } from "./fake-computer.ts";
import { call, helperHarness, row } from "./helper-harness.ts";

const MAC = {
  id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
};
const BUILD = { engine: "codex", description: "Build", prompt: "Fix the build." };

/** Lets forked work reach where it waits. */
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

type H = Effect.Success<ReturnType<typeof helperHarness>>;

/** The row of the call `id` in the parent's journal, as written now. */
const rowOf = (h: H, id: string) =>
  Effect.map(h.parent.session.transcript(), (entries) => {
    const entry = entries.find((each) => each.id === row(id));
    return entry?.kind === "tool" ? entry.subagent : undefined;
  });

/** A start on the Mac, and this computer's ID for the helper there. */
const startOnMac = Effect.fn(function* (h: H, mac: ReturnType<typeof fakeComputer>, id = "sa1") {
  const answer = yield* call(h, id, BUILD, MAC);
  const started = mac.tools.filter((each) => each.origin !== undefined).at(-1);
  const helper = (started?.origin as { helper: string } | undefined)?.helper ?? "";
  return { answer, helper };
});

/** A turn of the parent's own, for a wait to run in. */
const parentTurn = Effect.fn(function* (h: H, text: string) {
  yield* h.parent.session.send({ text });
  const c = h.connected.current ?? (yield* h.parent.opened);
  h.connected.current = c;
  return { c, p: yield* Queue.take(c.prompts) };
});

it.effect(
  "an agent that runs nothing its folder brings starts no subagent on another computer, which would run one in a folder of its choosing, and still starts one here",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask }, untrustedFolder: true });
      const there = yield* call(h, "sa1", BUILD, MAC);
      expect(there.failed).toBe(true);
      expect(JSON.parse(there.text)).toMatchObject({ code: "SUBAGENT_INPUT" });
      expect(there.text).toContain("This agent's subagents work on this computer only");
      expect(mac.tools).toEqual([]);
      expect((yield* call(h, "sa2", BUILD)).failed).toBe(false);
    }),
);

it.effect(
  "its row and the index name it before the other computer is asked, and the ask carries the row's origin without on or folder",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const seen: { row?: unknown; indexed?: readonly string[] } = {};
      mac.onStart = () =>
        Effect.gen(function* () {
          seen.row = (yield* rowOf(h, "sa1"))?.helper;
          seen.indexed = h.index.current.map((each) => each.helper);
        });
      const { answer, helper } = yield* startOnMac(h, mac);
      expect(answer.failed).toBe(false);
      expect(seen.row).toEqual({ helper, on: MAC });
      expect(seen.indexed).toEqual([helper]);
      const [start] = mac.tools;
      expect(start?.input).toEqual(BUILD);
      expect(start?.origin).toMatchObject({
        conversation: { kind: "matter" },
        call: row("sa1"),
        helper,
      });
    }),
);

it.effect(
  "a follow written while its start is asked names it, and the gone that answers it then changes nothing",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      let named = false;
      // That computer answers a follow while the start is still on its way.
      mac.onStart = (helper) =>
        Effect.gen(function* () {
          for (let tries = 0; tries < 500 && !named; tries++) {
            named = mac.follows.some((each) => each.helpers.some((one) => one.helper === helper));
            yield* Effect.yieldNow;
          }
        });
      const { answer, helper } = yield* startOnMac(h, mac);
      expect(named).toBe(true);
      expect(answer.failed).toBe(false);
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([helper]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", runs: { engine: "codex" } });
      expect(mac.tools.filter((each) => each.origin !== undefined)).toHaveLength(1);
    }),
);

it.effect(
  "a start whose answer was lost is asked again under the same ID, and makes one helper there",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      mac.loseAnswers(1);
      const { answer, helper } = yield* startOnMac(h, mac);
      expect(answer.failed).toBe(false);
      const starts = mac.tools.filter((each) => each.origin !== undefined);
      expect(starts.map((each) => (each.origin as { helper: string }).helper)).toEqual([
        helper,
        helper,
      ]);
      expect(mac.helpers.size).toBe(1);
    }),
);

it.effect(
  "its end is told once, across a restart before it was taken; settled, it leaves the index, so nothing names it and that computer closes it",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      const kept = h.index.current;
      yield* settle;
      yield* mac.end(helper);
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "tool" && entry.subagent?.state === "done",
      );
      yield* settle;
      // It rests: followed no more, counted as working there no more, and
      // the follow that names none closes it there.
      expect(h.index.current).toEqual([]);
      expect(h.index.counts?.get(MAC.id)).toBeUndefined();
      expect(yield* h.helpers.computerAct(MAC.id, "count")).toBe(0);
      expect(mac.helpers.get(helper)?.closed).toBe(true);
      // Matter started again before it kept that it let it go: named again,
      // its end comes again, and is told no twice.
      h.index.current = kept;
      yield* h.helpers.beginElsewhere();
      yield* settle;
      const told = h.parent
        .of("matter")
        .filter((entry) => entry.id.startsWith(`elsewhere:${helper}:`));
      expect(told.map((entry) => entry.text)).toEqual(['Codex subagent "Build" answered']);
      // Its row reads as a subagent's here does: the answer's first line.
      expect(told.map((entry) => entry.ended)).toEqual([{ state: "done", line: "All green." }]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done", summary: "All green" });
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "an end that computer tells with no line is told here as its state, its row with no line",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* mac.end(helper, undefined, null);
      const told = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.id.startsWith(`elsewhere:${helper}:`),
      );
      expect(told.kind === "matter" && told.ended).toEqual({ state: "done" });
    }),
);

it.effect(
  "a helper that rests, let go there, refuses a message in that computer's words, and rests as it was",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* mac.end(helper);
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "tool" && entry.subagent?.state === "done",
      );
      yield* settle;
      const sent = yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "Build", message: "And the tests." },
      });
      expect(sent.failed).toBe(true);
      expect(sent.text).toContain("closed here");
      expect(mac.tools.at(-1)).toMatchObject({ tool: "matter_subagent_send", helper });
      yield* settle;
      expect(h.index.current).toEqual([]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
    }),
);

it.effect("two waits are answered by one follow, and only one follow is under way at a time", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    const { helper } = yield* startOnMac(h, mac);
    yield* parentTurn(h, "Wait for it");
    const all = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
    const named = yield* Effect.forkScoped(
      h.parent.session.subagent({ tool: "wait", input: { subagents: ["Build"] } }),
    );
    yield* settle;
    expect(all.pollUnsafe()).toBeUndefined();
    const before = mac.follows.length;
    yield* mac.end(helper);
    const answers = [yield* Fiber.join(all), yield* Fiber.join(named)];
    for (const answer of answers) expect(answer.text).toMatch(/^Codex subagent "Build" answered/);
    // The end came in the one follow under way as it ended.
    expect(mac.follows.length - before).toBeLessThanOrEqual(1);
    expect(mac.mostAtOnce).toBe(1);
  }),
);

it.effect(
  "a stop while the other computer is away is kept, says so on the row, and goes with the next follow",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      mac.away = "unreachable";
      const stopped = yield* h.parent.session.subagent({
        tool: "stop",
        input: { subagent: "Build" },
      });
      expect(stopped.failed).toBe(false);
      expect(stopped.text).toMatch(/^Mac didn't take the stop now/);
      yield* settle;
      expect(h.index.current.map((each) => each.stop)).toEqual([true]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", unheard: "stop" });
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      expect(
        mac.follows.some((each) => each.helpers.some((one) => one.helper === helper && one.stop)),
      ).toBe(true);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "stopped" });
    }),
);

it.effect("its tree's narrower mode goes with the next follow", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ access: "own", elsewhere: { ask: mac.ask } });
    const { helper } = yield* startOnMac(h, mac);
    yield* settle;
    const boundOf = () =>
      mac.follows.at(-1)?.helpers.find((each) => each.helper === helper)?.bound.access;
    expect(boundOf()).toBe("own");
    yield* h.parent.session.setMode("plan");
    yield* settle;
    expect(boundOf()).toBe("read");
  }),
);

it.effect("removing the computer stops its helpers there first, and their rows say so", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    yield* startOnMac(h, mac);
    yield* settle;
    expect(h.index.counts?.get(MAC.id)).toBe(1);
    expect(yield* h.helpers.computerAct(MAC.id, "count")).toBe(1);
    expect(yield* h.helpers.computerAct(MAC.id, "stop")).toBe(1);
    expect(mac.follows.at(-1)).toEqual({ helpers: [], waitMs: 0 });
    expect(yield* rowOf(h, "sa1")).toMatchObject({
      state: "stopped",
      summary: "Stopped: Mac was removed here.",
    });
    expect(h.index.current).toEqual([]);
  }),
);

it.effect(
  "a start refused there ends its row in the refusal's words, one line, never its envelope",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      mac.refuseStarts = {
        code: "SUBAGENT_ACCESS_REFUSED",
        message: "A helper can't run with own access: its starter's bound is decides.",
      };
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* startOnMac(h, mac);
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        state: "failed",
        summary: "A helper can't run with own access: its starter's bound is decides.",
      });
    }),
);

it.effect("a computer that no longer lets this one in ends its rows, told once", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    const { helper } = yield* startOnMac(h, mac);
    yield* settle;
    mac.away = "unpaired";
    yield* h.helpers.computerAct(MAC.id, "on");
    // It was ended there, not failed: stopped, saying why.
    yield* h.parent.whenEntry(
      (entry) => entry.kind === "tool" && entry.subagent?.state === "stopped",
    );
    expect(yield* rowOf(h, "sa1")).toMatchObject({
      state: "stopped",
      summary: "Mac no longer lets this computer in.",
    });
    const told = h.parent
      .of("matter")
      .filter((entry) => entry.id === `elsewhere:${helper}:unpaired`);
    // Named by its computer, as a `gone` is: the record keeps no row's words.
    expect(told.map((entry) => entry.text)).toEqual(["The subagent on Mac stopped"]);
  }),
);

it.effect(
  "turned off here, its rows say so and nothing is asked; turned on, it is followed again",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* h.helpers.computerAct(MAC.id, "off");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", unheard: "off" });
      const asked = mac.follows.length;
      yield* mac.end(helper);
      yield* settle;
      expect(mac.follows.length).toBe(asked);
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "tool" && entry.subagent?.state === "done",
      );
    }),
);

it.effect("an end that comes after two quiet answers reaches its row and its agent", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    const { helper } = yield* startOnMac(h, mac);
    yield* settle;
    // That computer held each follow its whole wait, and nothing changed.
    yield* TestClock.adjust("50 seconds");
    yield* settle;
    yield* TestClock.adjust("50 seconds");
    yield* settle;
    expect(mac.quiet).toBeGreaterThanOrEqual(2);
    yield* mac.end(helper);
    yield* h.parent.whenEntry((entry) => entry.kind === "tool" && entry.subagent?.state === "done");
    expect(
      h.parent.of("matter").filter((entry) => entry.id.startsWith(`elsewhere:${helper}:`)),
    ).toHaveLength(1);
  }),
);

/** Starts on the Mac that the parent's agent calls together, in one turn. */
const startsTogether = Effect.fn(function* (h: H, ids: readonly string[]) {
  const { c, p } = yield* parentTurn(h, "Work in parallel");
  for (const id of ids)
    yield* c.emit({
      kind: "tool",
      turn: p.turn,
      call: id,
      report: { title: id, status: "in_progress" },
    });
  for (const id of ids)
    yield* h.parent.whenEntry((entry) => entry.kind === "tool" && entry.id === row(id));
  return yield* Effect.all(
    ids.map((id) =>
      h.parent.session.subagent({
        tool: "start",
        input: { ...BUILD, description: id },
        call: { engine: "claude", call: id },
        on: MAC,
      }),
    ),
    { concurrency: "unbounded" },
  );
});

it.effect(
  "starts made together are each kept and named, each asked to start once, and none is closed there",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const ids = ["sa1", "sa2", "sa3", "sa4"];
      const answers = yield* startsTogether(h, ids);
      expect(answers.map((each) => each.failed)).toEqual([false, false, false, false]);
      yield* settle;
      expect(h.index.current).toHaveLength(4);
      const asked = mac.tools.flatMap((each) =>
        each.origin ? [(each.origin as { helper: string }).helper] : [],
      );
      expect(new Set(asked).size).toBe(4);
      expect(asked).toHaveLength(4);
      expect([...mac.helpers.values()].map((each) => each.closed)).toEqual([
        false,
        false,
        false,
        false,
      ]);
    }),
);

it.effect("a follow between its naming and its row hears gone, and asks no second start", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    // Its row's write waits until a follow named it and heard back.
    let held = false;
    h.parent.disk.beforeAppend = async (text) => {
      if (held || !text.includes(`"on":{"id":"${MAC.id}"`)) return;
      held = true;
      for (let tries = 0; tries < 500; tries++) {
        if (mac.follows.some((each) => each.helpers.length > 0)) break;
        await new Promise((done) => setTimeout(done, 1));
      }
      await new Promise((done) => setTimeout(done, 20));
    };
    const { answer } = yield* startOnMac(h, mac);
    expect(answer.failed).toBe(false);
    expect(held).toBe(true);
    yield* settle;
    expect(mac.tools.filter((each) => each.origin !== undefined)).toHaveLength(1);
  }),
);

it.effect("while its index can't be read, nothing is followed: a Turn on sends no follow", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({
      elsewhere: {
        ask: mac.ask,
        load: Effect.fail(
          new HomeFileUnreadable({ report: "EACCES: permission denied", cause: undefined }),
        ),
      },
    });
    yield* h.helpers.computerAct(MAC.id, "on");
    yield* settle;
    expect(mac.follows).toEqual([]);
    const refused = yield* call(h, "sa1", BUILD, MAC);
    expect(refused.text).toContain("SUBAGENTS_ELSEWHERE_UNREADABLE");
    expect(mac.tools).toEqual([]);
  }),
);

it.effect("removing a computer with nothing named there asks it nothing", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    expect(yield* h.helpers.computerAct(MAC.id, "stop")).toBe(0);
    expect(mac.follows).toEqual([]);
  }),
);

it.effect(
  "removing a computer that doesn't answer waits a few seconds, and its rows end as removed here, not stopped",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      mac.away = "held";
      const removing = yield* Effect.forkScoped(h.helpers.computerAct(MAC.id, "stop"));
      yield* settle;
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(removing)).toBe(1);
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        state: "failed",
        summary: "Removed here while Mac didn't answer: it may go on there.",
      });
      const told = h.parent
        .of("matter")
        .filter((entry) => entry.id === `elsewhere:${helper}:removed`);
      expect(told.map((entry) => entry.text)).toEqual(["The subagent on Mac is followed no more"]);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "its tree's conversation closing here stops its helpers there, as it closes those here; Matter's quit stops none",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* h.helpers.treeClosed({ kind: "matter" }, true);
      yield* settle;
      expect(h.index.current.map((each) => each.stop)).toEqual([undefined]);
      yield* h.helpers.treeClosed({ kind: "matter" }, false);
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      expect(
        mac.follows.some((each) => each.helpers.some((one) => one.helper === helper && one.stop)),
      ).toBe(true);
    }),
);

it.effect(
  "a question there keeps its way until an answer is taken: one refused is answered again",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* mac.question(helper, "q1");
      yield* h.parent.whenEntry(
        (entry) => entry.id.startsWith(`elsewhere:${helper}:`) && entry.kind === "matter",
      );
      // Another agent of the tree, a helper here, finds no such question of its own.
      const local = yield* call(h, "sa2", {
        engine: "codex",
        description: "Local",
        prompt: "Look.",
      });
      const other = yield* h.child(local.id).session.subagent({
        tool: "answer",
        input: { question: "q1", answers: { branch: "main" } },
      });
      expect(other.text).toContain("SUBAGENT_QUESTION_GONE");
      expect(mac.tools.filter((each) => each.tool === "matter_subagent_answer")).toHaveLength(0);
      mac.refuseAnswers(1);
      const answer = (answers: Record<string, unknown>) =>
        h.parent.session.subagent({ tool: "answer", input: { question: "q1", answers } });
      const refused = yield* answer({ wrong: true });
      expect(refused.failed).toBe(true);
      expect(refused.text).toContain("INVALID_INPUT");
      const taken = yield* answer({ branch: "main" });
      expect(taken.failed).toBe(false);
      expect(mac.tools.filter((each) => each.tool === "matter_subagent_answer")).toHaveLength(2);
      // Taken, it is gone.
      expect((yield* answer({ branch: "main" })).text).toContain("SUBAGENT_QUESTION_GONE");
    }),
);

it.effect(
  "a computer that answers each follow at once with nothing is asked at most twice a second",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* startOnMac(h, mac);
      yield* settle;
      mac.quietAtOnce = true;
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      const from = mac.follows.length;
      yield* settle;
      yield* settle;
      expect(mac.follows.length - from).toBeLessThanOrEqual(1);
      for (let second = 0; second < 5; second++) {
        const before = mac.follows.length;
        yield* TestClock.adjust("1 second");
        yield* settle;
        expect(mac.follows.length - before).toBeLessThanOrEqual(2);
      }
    }),
);

it.effect(
  "a removal waits for a start admitted before it, refuses one after, and closes what started there",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      // The Mac holds the start while the person removes it here.
      const go = yield* Deferred.make<void>();
      const reached = yield* Deferred.make<void>();
      mac.onStart = () => Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(go));
      const starting = yield* Effect.forkScoped(call(h, "sa1", BUILD, MAC));
      yield* Deferred.await(reached);
      const removing = yield* Effect.forkScoped(h.helpers.computerAct(MAC.id, "stop"));
      yield* settle;
      expect(removing.pollUnsafe()).toBeUndefined();
      // Meanwhile nothing new goes there.
      const refused = yield* h.parent.session.subagent({
        tool: "start",
        input: { ...BUILD, description: "Another" },
        on: MAC,
      });
      expect(refused.text).toContain("COMPUTER_LEAVING");
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(starting);
      expect(yield* Fiber.join(removing)).toBe(1);
      // What started there is closed by the follow naming none, after it.
      expect([...mac.helpers.values()].map((each) => each.closed)).toEqual([true]);
      expect(mac.follows.at(-1)).toEqual({ helpers: [], waitMs: 0 });
      expect(h.index.current).toEqual([]);
      // Its helpers stopped, the computer isn't forgotten here yet: still
      // nothing new goes there, until Remove is over.
      const still = yield* h.parent.session.subagent({
        tool: "start",
        input: { ...BUILD, description: "After the stop" },
        on: MAC,
      });
      expect(still.text).toContain("COMPUTER_LEAVING");
      yield* h.helpers.computerAct(MAC.id, "removed");
      const after = yield* h.parent.session.subagent({
        tool: "start",
        input: { ...BUILD, description: "After Remove" },
        on: MAC,
      });
      expect(after.text).not.toContain("COMPUTER_LEAVING");
    }),
);

it.effect(
  "a start whose first ask went unanswered is kept and named when the second never reaches, and the follow says it started",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      // It started there; its answer was lost; then the Mac went away.
      mac.loseAnswers(1);
      mac.onStart = () =>
        Effect.sync(() => {
          mac.away = "unreachable";
        });
      const { answer, helper } = yield* startOnMac(h, mac);
      expect(answer.failed).toBe(false);
      expect(answer.text).toContain("didn't answer");
      // Its outcome unknown, the agent reads it before starting another.
      expect(answer.text).toContain("matter_subagent_read");
      expect(h.index.current.map((each) => each.helper)).toEqual([helper]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", unheard: "unanswered" });
      // Back, the follow names it, so nothing closes it there, and says it started.
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      expect(mac.helpers.get(helper)?.closed).toBe(false);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", runs: { engine: "codex" } });
    }),
);

it.effect("a start asked again at once carries its starter's access as it is then", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ access: "own", elsewhere: { ask: mac.ask } });
    mac.loseAnswers(1);
    // Narrowed while the first ask is there.
    mac.onStart = () => {
      mac.onStart = undefined;
      return Effect.orDie(h.parent.session.setMode("plan"));
    };
    yield* startOnMac(h, mac);
    const bounds = mac.tools.map((each) => (each.origin as HelperOrigin).bound);
    expect(bounds.map((each) => each.access)).toEqual(["own", "read"]);
    expect(bounds[1]?.at).toBeGreaterThan(bounds[0]?.at ?? 0);
  }),
);

it.effect(
  "a start unanswered twice that never reached is asked again, as it was, once that computer says in the same run it has none",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      mac.away = "silent";
      yield* startOnMac(h, mac);
      const [kept] = h.index.current;
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      expect(mac.tools.map((each) => each.input)).toEqual([BUILD]);
      expect([...mac.helpers.keys()]).toEqual([kept?.helper]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", runs: { engine: "codex" } });
    }),
);

it.effect(
  "a start Matter's quit cut short isn't asked again: its prompt was never kept, its row ends as not started, and its agent is told once",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      mac.away = "silent";
      yield* startOnMac(h, mac);
      const [kept] = h.index.current;
      expect(JSON.stringify(h.index.current)).not.toContain(BUILD.prompt);
      // Matter starts again; that computer, back, has no such helper.
      yield* h.restart();
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      expect(mac.tools).toEqual([]);
      expect(mac.helpers.size).toBe(0);
      const why = "Matter quit before its start on Mac was answered, and it didn't start.";
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "failed", summary: why });
      const told = h.parent
        .of("matter")
        .filter((entry) => entry.id.startsWith(`elsewhere:${kept?.helper}:`));
      expect(told.map((entry) => [entry.text, entry.data])).toEqual([
        ["The subagent on Mac didn't start", why],
      ]);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "a start Matter's quit cut short that did reach is followed, and once that computer no longer keeps it, it isn't called never started",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      mac.loseAnswers(1);
      mac.onStart = () =>
        Effect.sync(() => {
          mac.away = "unreachable";
        });
      const { helper } = yield* startOnMac(h, mac);
      yield* h.restart();
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", runs: { engine: "codex" } });
      yield* mac.forget(helper);
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        state: "failed",
        summary: "Mac no longer keeps it.",
      });
    }),
);

it.effect(
  "a start stopped before it was answered is never started again: gone there, it ends stopped",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      // Its start never got an answer; then its tree closed here.
      mac.away = "silent";
      const { answer } = yield* startOnMac(h, mac);
      expect(answer.text).toContain("didn't answer");
      yield* h.helpers.treeClosed({ kind: "matter" }, false);
      expect(h.index.current.map((each) => each.stop)).toEqual([true]);
      // Back, it says it has no such helper.
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "tool" && entry.subagent?.state === "stopped",
      );
      expect(mac.tools.filter((each) => each.origin !== undefined)).toEqual([]);
      expect(mac.helpers.size).toBe(0);
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        summary: "Stopped before it started on Mac.",
      });
      yield* settle;
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "a row says, in a field of its own, that its computer isn't reachable while it isn't followed, or is off here, and loses it at the first answer after, a quiet one too",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* startOnMac(h, mac);
      yield* settle;
      // Away: the next follow finds no one there.
      mac.away = "unreachable";
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", unheard: "unreachable" });
      // Back, a quiet answer after its wait: the line goes.
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      yield* TestClock.adjust("50 seconds");
      yield* settle;
      expect((yield* rowOf(h, "sa1"))?.unheard).toBeUndefined();
      // Off here, then on again: the first quiet answer takes "Off here" away.
      yield* h.helpers.computerAct(MAC.id, "off");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "off" });
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      yield* TestClock.adjust("50 seconds");
      yield* settle;
      expect((yield* rowOf(h, "sa1"))?.unheard).toBeUndefined();
    }),
);

it.effect("a narrower mode carried by a follow that was cancelled isn't taken as sent", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ access: "own", elsewhere: { ask: mac.ask } });
    yield* startOnMac(h, mac);
    yield* settle;
    // The Mac holds every follow from now; the tree narrows, and its follow is cancelled.
    mac.away = "held";
    yield* h.parent.session.setMode("plan");
    yield* settle;
    yield* h.helpers.computerAct(MAC.id, "on");
    yield* settle;
    // Then the Mac can't be reached: the row says the narrower access is still to go.
    mac.away = "unreachable";
    yield* h.helpers.computerAct(MAC.id, "on");
    yield* settle;
    expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "narrower" });
  }),
);

it.effect(
  "restarted with an away note on a row, the first answer from that computer clears it from the row, and what waits there shows",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      mac.away = "unreachable";
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "unreachable" });
      // Matter starts again; that computer is back, its card waiting.
      mac.away = undefined;
      yield* mac.asks(helper, 1);
      yield* h.helpers.beginElsewhere();
      // Past the backoff the failures before left.
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      const now = yield* rowOf(h, "sa1");
      expect(now?.unheard).toBeUndefined();
      expect(now).toMatchObject({ state: "running", asks: "approval" });
    }),
);

it.effect("a start whose answer was lost, heard again, loses its note on the row", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    mac.loseAnswers(1);
    mac.onStart = () =>
      Effect.sync(() => {
        mac.away = "unreachable";
      });
    yield* startOnMac(h, mac);
    expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "unanswered" });
    yield* h.helpers.beginElsewhere();
    mac.away = undefined;
    yield* TestClock.adjust("10 seconds");
    yield* settle;
    expect((yield* rowOf(h, "sa1"))?.unheard).toBeUndefined();
  }),
);

it.effect(
  "a computer turned off, removed and added again is a new line here: a start goes there",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* h.helpers.computerAct(MAC.id, "off");
      expect(yield* h.helpers.computerAct(MAC.id, "stop")).toBe(0);
      yield* h.helpers.computerAct(MAC.id, "removed");
      // Added again (the same computer, paired anew): nothing of the line before holds.
      const { answer } = yield* startOnMac(h, mac);
      expect(answer.text).not.toContain("COMPUTER_LEAVING");
      expect(answer.failed).toBe(false);
    }),
);

it.effect(
  "away and back, the first follow that answers clears its computer's note on the row, and its wait shows again",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* mac.asks(helper, 1);
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ asks: "approval" });
      mac.away = "unreachable";
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "unreachable" });
      const before = mac.follows.length;
      mac.away = undefined;
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      // The first follow after it was back answered.
      expect(mac.follows.length).toBeGreaterThan(before);
      const now = yield* rowOf(h, "sa1");
      expect(now?.unheard).toBeUndefined();
      expect(now).toMatchObject({ asks: "approval" });
    }),
);

it.effect(
  "named again for a message, a helper isn't let go on what a follow sent before the message was answered says",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      yield* mac.end(helper);
      yield* settle;
      expect(h.index.current).toEqual([]);
      // That computer keeps it, let go: the message opens it again there.
      const there = mac.helpers.get(helper);
      if (there) there.closed = false;
      // The follow that names it again is in flight across the message, and
      // answers what it held before it.
      mac.answerNextAsItArrived();
      const sent = yield* h.parent.session.subagent({
        tool: "send",
        input: { subagent: "Build", message: "And the tests." },
      });
      expect(sent.failed).toBe(false);
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([helper]);
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running" });
    }),
);

it.effect(
  "a helper that computer no longer keeps, told while its starter's journal can't keep it, stays followed until the telling is kept, then goes",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      const { helper } = yield* startOnMac(h, mac);
      yield* settle;
      // The starter's journal can't be written while the Mac lets it go.
      h.parent.disk.refusing = true;
      yield* mac.forget(helper);
      yield* settle;
      yield* TestClock.adjust("2 seconds");
      yield* settle;
      expect(h.index.current.map((each) => each.helper)).toEqual([helper]);
      // Try again: what waited is kept, it is told once, and it goes.
      h.parent.disk.refusing = false;
      yield* h.parent.session.retryWrites();
      for (let i = 0; i < 8; i++) {
        yield* TestClock.adjust("2 seconds");
        yield* settle;
      }
      expect(yield* rowOf(h, "sa1")).toMatchObject({
        state: "failed",
        summary: "Mac no longer keeps it.",
      });
      const told = h.parent.of("matter").filter((entry) => entry.id === `elsewhere:${helper}:gone`);
      expect(told.map((entry) => entry.text)).toEqual(["The subagent on Mac failed"]);
      expect(told.map((entry) => entry.ended)).toEqual([
        { state: "failed", line: "Mac no longer keeps it." },
      ]);
      expect(h.index.current).toEqual([]);
    }),
);

it.effect(
  "turned off and on again while it backs off from failures there, it is followed again at once, its rows no longer saying Off here",
  () =>
    Effect.gen(function* () {
      const mac = fakeComputer(MAC.id);
      const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
      yield* startOnMac(h, mac);
      yield* settle;
      // Away for a while: its follower backs off further after each failure.
      mac.away = "unreachable";
      yield* h.helpers.computerAct(MAC.id, "on");
      for (let times = 0; times < 6; times++) {
        yield* TestClock.adjust("40 seconds");
        yield* settle;
      }
      expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "running", unheard: "unreachable" });
      // Turned off, back there, turned on: asked now, not after its backoff.
      yield* h.helpers.computerAct(MAC.id, "off");
      yield* settle;
      expect(yield* rowOf(h, "sa1")).toMatchObject({ unheard: "off" });
      mac.away = undefined;
      const asked = mac.follows.length;
      yield* h.helpers.computerAct(MAC.id, "on");
      yield* settle;
      expect(mac.follows.length).toBeGreaterThan(asked);
      expect((yield* rowOf(h, "sa1"))?.unheard).toBeUndefined();
    }),
);

it.effect("an update from there that nothing closed is closed once it settles there, once", () =>
  Effect.gen(function* () {
    const mac = fakeComputer(MAC.id);
    const h = yield* helperHarness({ elsewhere: { ask: mac.ask } });
    const { helper } = yield* startOnMac(h, mac);
    yield* settle;
    yield* mac.update(helper, "Still checking.");
    yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.ended?.waits === true);
    yield* mac.rests(helper);
    const closed = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.id.endsWith(":closed"),
    );
    expect(closed).toMatchObject({
      text: 'Codex subagent "Build" has nothing more running and told you nothing more',
      ended: { state: "done", line: "Nothing more running" },
    });
    expect(yield* rowOf(h, "sa1")).toMatchObject({ state: "done" });
    yield* settle;
    const told = h.parent.of("matter").filter((entry) => entry.report === row("sa1"));
    expect(told.map((entry) => entry.ended)).toEqual([
      { state: "done", waits: true, line: "Still checking." },
      { state: "done", line: "Nothing more running" },
    ]);
  }),
);
