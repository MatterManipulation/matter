import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { EngineEnded, EngineRefused, type Prompt } from "../src/agent/drivers/engine.ts";
import { endingOf, startedWorks, turnsFor } from "../src/agent/helper-rows.ts";
import type { Entry, MessageDraft } from "../src/home/transcript.ts";
import type { FakeConnection } from "./fake-engine.ts";
import { call, helperHarness, row } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";

// A helper's report reaches its starter once, whole where it is short, and
// reads whole whatever its length.

const review = { engine: "codex", description: "Review", prompt: "Review it." };
type Harness = Effect.Success<ReturnType<typeof helperHarness>>;
type Report = Extract<MessageDraft, { kind: "matter" }>;

/** Lets a forked call reach where it waits. */
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });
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
/** A turn of the starter's, waiting for its helpers. */
const waits = Effect.fn(function* (h: Harness) {
  yield* h.parent.session.send({ text: "Wait for it" });
  const p = yield* Queue.take((h.connected.current ?? (yield* h.parent.opened)).prompts);
  const waiting = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
  yield* settle;
  return { waiting, turn: p.turn };
});
const told = (h: Harness, id: string, turn: string) =>
  h.parent.whenEntry((entry) => entry.id === `helper:${id}:${turn}`);
/** How each report stands in the starter's journal. */
const reports = (h: Harness) =>
  h.parent
    .of("matter")
    .filter((entry) => entry.report === row("sa1"))
    .map((entry) => entry.delivery.state);
const read = (h: Harness, subagent: string, before?: string) =>
  h.parent.session.subagent({
    tool: "read",
    input: { subagent, ...(before === undefined ? {} : { before }) },
  });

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

it.effect("a wait that gets its report is told no message after it", () =>
  Effect.gen(function* () {
    const { h, work, answers } = yield* started();
    const { waiting } = yield* waits(h);
    yield* answers(work.turn, "All green.");
    expect((yield* Fiber.join(waiting)).text).toContain("All green.");
    yield* settle;
    expect(reports(h)).toEqual(["carried"]);
  }),
);

it.effect("held anew after a restart, an old report is told no more and answers no new wait", () =>
  Effect.gen(function* () {
    const { h, id, work, answers } = yield* started();
    yield* answers(work.turn, "The old answer.");
    const old = yield* told(h, id, work.turn);
    const pc = h.connected.current;
    if (!pc) throw new Error("No parent connection");
    yield* h.parent.finish(pc, (yield* Queue.take(pc.prompts)).turn);
    yield* h.closeChild(id, false);
    // Its starter waits on another, as this one is opened again.
    const other = (yield* call(h, "sa2", { ...review, description: "Tests" })).id;
    const c = yield* h.child(other).opened;
    const next = yield* Queue.take(c.prompts);
    const { waiting } = yield* waits(h);
    yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
    yield* h.whenOpen(id);
    yield* settle;
    expect(waiting.pollUnsafe()).toBeUndefined();
    yield* c.emit({ kind: "text", turn: next.turn, message: "m2", delta: "The new answer." });
    yield* h.child(other).finish(c, next.turn);
    const { text } = yield* Fiber.join(waiting);
    expect(text).toContain("The new answer.");
    expect(text).not.toContain("The old answer.");
    expect(h.parent.of("matter").filter((entry) => entry.id === old.id)).toHaveLength(1);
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

it.effect("a helper at its usage limit says what a message to it does once it resets", () =>
  Effect.gen(function* () {
    const { h, id, c, work } = yield* started();
    yield* c.emit({
      kind: "turn-ended",
      turn: work.turn,
      end: { outcome: "failed", cause: "usageLimit" },
    });
    const said = yield* told(h, id, work.turn);
    expect(said.kind === "matter" && said.data).toContain(
      "After the limit resets, a message with matter_subagent_send goes on with all it knew.",
    );
  }),
);

it.effect.each([
  ["codex", "read", "no network;"],
  ["codex", "asks", "no network unless an approval allows it;"],
  ["codex", "decides", "no network unless an approval allows it;"],
  ["codex", "own", undefined],
  ["claude", "read", undefined],
] as const)(
  "a %s helper started with %s says what its sandbox keeps from it",
  ([engine, access, says]) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "own" });
      const { text } = yield* call(h, "sa1", { ...review, engine, access });
      if (says) expect(text).toContain(says);
      else expect(text).not.toContain("network");
    }),
);

// How each end reads: one outcome (`endingOf`) decides the starter's
// headline and the person's row, here and for a starter on another computer.

type Row = NonNullable<Extract<Entry, { kind: "tool" }>["subagent"]>;
/** The row, once it reads as `reads` says. */
const rowSays = (h: Harness, reads: (now: Row) => boolean) =>
  Effect.map(
    h.parent.whenEntry(
      (entry) =>
        entry.id === row("sa1") &&
        entry.kind === "tool" &&
        entry.subagent !== undefined &&
        reads(entry.subagent),
    ),
    (entry) => (entry.kind === "tool" ? entry.subagent : undefined),
  );
/** The helper's latest completed turn, as `endingOf` reads it now. */
const endingNow = Effect.fn(function* (child: Harness["parent"], work: string) {
  const entries = yield* child.session.transcript();
  const view = yield* child.session.view;
  const turn = entries.find((entry) => entry.kind === "turn" && entry.id === work);
  if (turn?.kind !== "turn" || turn.outcome !== "completed") return undefined;
  return endingOf(entries, turn, turnsFor(entries).get(work), {
    waits: startedWorks(view),
    asking: view.questions.length > 0,
    person: false,
  }).kind;
});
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

/** Each outcome: what the helper does in its task's turn, what that reads
 * as, what its starter hears first and in its data, and its row. */
const outcomes: readonly {
  name: string;
  does: (s: Effect.Success<ReturnType<typeof started>>) => Effect.Effect<void>;
  ending: string;
  text: string;
  data?: string;
  ended: Record<string, unknown>;
  row: (now: Row) => boolean;
}[] = [
  {
    name: "answered",
    does: ({ work, answers }) => answers(work.turn, "All green."),
    ending: "answered",
    text: 'Codex subagent "Review" answered',
    data: "All green.",
    ended: { state: "done", line: "All green." },
    row: (now) => now.state === "done",
  },
  {
    name: "no final reply, nothing said",
    does: ({ child, c, work }) => Effect.asVoid(child.finish(c, work.turn)),
    ending: "noReply",
    text: 'Codex subagent "Review" ended without a final reply',
    data: "It gave no final reply, and said nothing along the way.",
    ended: { state: "done", line: "No final reply" },
    row: (now) => now.state === "done" && now.summary === "No final reply",
  },
  {
    name: "no final reply, words only before its last step",
    does: ({ child, c, work }) =>
      Effect.gen(function* () {
        yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Looking at it." });
        yield* c.emit({
          kind: "tool",
          turn: work.turn,
          call: "t1",
          report: { title: "Read files", status: "completed" },
        });
        yield* child.finish(c, work.turn);
      }),
    ending: "noReply",
    text: 'Codex subagent "Review" ended without a final reply',
    data: "What it said along the way, before its last step:\n\nLooking at it.",
    ended: { state: "done", line: "No final reply" },
    row: (now) => now.state === "done" && now.summary === "No final reply",
  },
  {
    name: "an update while its work goes on",
    does: ({ c, work, answers }) =>
      Effect.andThen(
        c.emit({ kind: "background", running: true }),
        answers(work.turn, "Still checking."),
      ),
    ending: "update",
    text: 'Codex subagent "Review" sent an update; work it started is still running',
    data: "Still checking.",
    ended: { state: "done", waits: true, line: "Still checking." },
    row: (now) =>
      now.state === "running" && now.waits === true && now.summary === "Still checking.",
  },
  {
    name: "blocked by its mode",
    does: ({ c, work }) =>
      c.emit({
        kind: "turn-ended",
        turn: work.turn,
        end: { outcome: "completed", declined: "ls -la" },
      }),
    ending: "blocked",
    text: 'Codex subagent "Review" was blocked by Read only',
    data: 'Read only declined "ls -la"',
    ended: { state: "failed", line: expect.stringContaining('Read only declined "ls -la"') },
    row: (now) => now.state === "failed" && !!now.summary?.startsWith("Read only declined"),
  },
  {
    name: "failed, with what it said before",
    does: ({ c, work }) =>
      Effect.andThen(
        c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Half of it is done." }),
        c.emit({ kind: "turn-ended", turn: work.turn, end: { outcome: "failed" } }),
      ),
    ending: "failed",
    text: 'Codex subagent "Review" failed',
    data: "What it said before it failed, partial work:\n\nHalf of it is done.",
    ended: { state: "failed" },
    row: (now) => now.state === "failed",
  },
];

for (const by of ["message", "computer"] as const)
  for (const outcome of outcomes)
    it.effect(`${outcome.name}: one outcome says its headline and its row (by ${by})`, () =>
      Effect.gen(function* () {
        const far: Report[] = [];
        const s = yield* started(
          by === "computer" ? { told: (message) => Effect.sync(() => void far.push(message)) } : {},
        );
        yield* outcome.does(s);
        const now = yield* rowSays(s.h, outcome.row);
        expect(now).toBeDefined();
        if (outcome.ending !== "failed")
          expect(yield* endingNow(s.child, s.work.turn)).toBe(outcome.ending);
        yield* settle;
        const told =
          by === "computer"
            ? far.filter((message) => message.id.startsWith(`helper:${s.id}:`))
            : s.h.parent.of("matter").filter((entry) => entry.report === row("sa1"));
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ text: outcome.text, ended: outcome.ended });
        if (outcome.data) expect(told[0]?.data).toContain(outcome.data);
        // Nothing else is called an answer.
        if (outcome.ending !== "answered") expect(told[0]?.text).not.toContain("answered");
      }),
    );

it.effect.each(["message", "computer"] as const)(
  "an empty turn while its work goes on, and an empty scheduled wake, tell nothing (by %s)",
  (by) =>
    Effect.gen(function* () {
      const far: Report[] = [];
      const { h, id, child, c, work, answers } = yield* started(
        by === "computer" ? { told: (message) => Effect.sync(() => void far.push(message)) } : {},
      );
      const toldIds = () =>
        by === "computer"
          ? far.map((message) => message.id)
          : h.parent
              .of("matter")
              .flatMap((entry) => (entry.report === row("sa1") ? [entry.id] : []));
      yield* c.emit({ kind: "background", running: true });
      yield* child.finish(c, work.turn);
      yield* rowSays(h, (now) => now.state === "running" && now.waits === true);
      expect(yield* endingNow(child, work.turn)).toBe("quiet");
      yield* settle;
      expect(toldIds()).toEqual([]);
      // Its run ends with words in a turn its engine begins: that is told.
      yield* c.emit({ kind: "background", running: false });
      yield* c.emit({ kind: "turn-started", turn: "own-1" });
      yield* answers("own-1", "The run passed.");
      yield* rowSays(h, (now) => now.state === "done");
      yield* settle;
      expect(toldIds()).toEqual([`helper:${id}:own-1`]);
      // A schedule's run that says nothing tells nothing either.
      yield* child.session.scheduled({
        text: "Check again.",
        schedule: { id: "s1", occurrence: "s1:1" },
      });
      const run = yield* Queue.take(c.prompts);
      yield* child.finish(c, run.turn);
      expect(yield* endingNow(child, run.turn)).toBe("quiet");
      yield* settle;
      expect(toldIds()).toEqual([`helper:${id}:own-1`]);
    }),
);

it.effect(
  "a helper's asked turn, or one the person wrote in its view, that ends empty is told as no final reply, never as blocked",
  () =>
    Effect.gen(function* () {
      const { h, id, child, c, work } = yield* started();
      yield* child.finish(c, work.turn);
      expect(yield* told(h, id, work.turn)).toMatchObject({
        text: 'Codex subagent "Review" ended without a final reply',
      });
      // The person's own empty turn in it stores nothing a mode's refusal would.
      yield* child.session.send({ text: "anything else?" });
      const theirs = yield* Queue.take(c.prompts);
      yield* child.finish(c, theirs.turn);
      for (const turn of child.of("turn")) expect(turn).not.toHaveProperty("reason");
      yield* settle;
      expect(h.parent.of("matter").some((entry) => entry.text.includes("was blocked by"))).toBe(
        false,
      );
    }),
);

it.effect(
  "a turn whose work went on and ended saying nothing at all ends with no final reply",
  () =>
    Effect.gen(function* () {
      const { h, id, child, c, work } = yield* started();
      yield* c.emit({ kind: "background", running: true });
      yield* child.finish(c, work.turn);
      // As Claude Code says it: its run goes on until the turn its end wakes begins.
      yield* c.emit({ kind: "turn-started", turn: "own-1" });
      yield* c.emit({ kind: "background", running: false });
      yield* child.finish(c, "own-1");
      expect(yield* told(h, id, "own-1")).toMatchObject({
        text: 'Codex subagent "Review" ended without a final reply',
        ended: { state: "done", line: "No final reply" },
      });
      // Its row says the same of the turn that told it, and it is told once.
      yield* rowSays(h, (now) => now.state === "done" && now.summary === "No final reply");
      yield* settle;
      expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toHaveLength(1);
    }),
);

it.effect.each(["ends", "is held anew after Matter's end"] as const)(
  "a turn that said nothing while its work went on is told once that work %s with no turn after",
  (how) =>
    Effect.gen(function* () {
      const { h, id, child, c, work } = yield* started();
      yield* c.emit({ kind: "background", running: true });
      yield* child.finish(c, work.turn);
      yield* rowSays(h, (now) => now.state === "running" && now.waits === true);
      yield* settle;
      expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toEqual([]);
      if (how === "ends") yield* c.emit({ kind: "background", running: false });
      else {
        yield* h.closeChild(id, false);
        yield* h.helpers.heard({ kind: "helper", parent: { kind: "matter" }, helper: id });
      }
      expect(yield* told(h, id, work.turn)).toMatchObject({
        text: 'Codex subagent "Review" ended without a final reply',
        ended: { state: "done", line: "No final reply" },
      });
      yield* rowSays(h, (now) => now.state === "done" && now.summary === "No final reply");
    }),
);

it.effect.each(["with no turn after", "with a turn of its engine's that says nothing"] as const)(
  "an update nothing closed is closed once its helper has nothing left, %s",
  (how) =>
    Effect.gen(function* () {
      const { h, id, child, c, work, answers } = yield* started();
      yield* c.emit({ kind: "background", running: true });
      yield* answers(work.turn, "Still checking.");
      yield* told(h, id, work.turn);
      if (how === "with no turn after") yield* c.emit({ kind: "background", running: false });
      else {
        // As Claude Code says it: its run goes on until the turn its end wakes begins.
        yield* c.emit({ kind: "turn-started", turn: "own-1" });
        yield* c.emit({ kind: "background", running: false });
        yield* child.finish(c, "own-1");
        expect(yield* endingNow(child, "own-1")).toBe("quiet");
      }
      const closed = yield* h.parent.whenEntry(
        (entry) => entry.id === `helper:${id}:${work.turn}:closed`,
      );
      expect(closed).toMatchObject({
        text: 'Codex subagent "Review" has nothing more running and told you nothing more',
        ended: { state: "done", line: "Nothing more running" },
      });
      yield* rowSays(h, (now) => now.state === "done");
      // An empty wake after that closes nothing more.
      yield* child.session.scheduled({
        text: "Again.",
        schedule: { id: "s1", occurrence: "s1:1" },
      });
      yield* child.finish(c, (yield* Queue.take(c.prompts)).turn);
      yield* settle;
      expect(
        h.parent.of("matter").flatMap((entry) => (entry.report === row("sa1") ? [entry.id] : [])),
      ).toEqual([`helper:${id}:${work.turn}`, `helper:${id}:${work.turn}:closed`]);
    }),
);

it.effect("an answer and then a wake that says nothing tells no closing line", () =>
  Effect.gen(function* () {
    const { h, id, c, work, answers } = yield* started();
    yield* answers(work.turn, "All green.");
    yield* told(h, id, work.turn);
    yield* c.emit({ kind: "turn-started", turn: "own-1" });
    yield* c.emit({ kind: "turn-ended", turn: "own-1", end: { outcome: "completed" } });
    yield* settle;
    expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toHaveLength(1);
  }),
);

it.effect.each(["declined", "answered"] as const)(
  "a question asked without waiting is told once while open; %s, what follows tells",
  (how) =>
    Effect.gen(function* () {
      const { h, id, child, c, work, answers } = yield* started();
      // As Codex asks, under a call of its turn, which then ends.
      yield* c.emit({
        kind: "tool",
        turn: work.turn,
        call: "ask",
        report: { title: "Ask", status: "completed" },
      });
      yield* c.host.askAsync({ ...question, call: "ask" });
      const asked = yield* child.whenView((view) => view.questions.length === 1);
      const q = asked.questions[0]?.id ?? "";
      yield* child.finish(c, work.turn);
      yield* h.parent.whenEntry((entry) => entry.id === `helper-question:${q}`);
      expect(yield* endingNow(child, work.turn)).toBe("asks");
      yield* settle;
      const toldNow = () =>
        h.parent.of("matter").flatMap((entry) => (entry.report === row("sa1") ? [entry.id] : []));
      expect(toldNow()).toEqual([`helper-question:${q}`]);
      if (how === "declined") {
        yield* child.session.reply(q, { action: "decline" });
        expect(yield* told(h, id, work.turn)).toMatchObject({
          text: 'Codex subagent "Review" ended without a final reply\nThe person, asked "Which target?" by it, declined to answer.',
        });
      } else {
        yield* child.session.reply(q, { action: "accept", content: { target: "mac" } });
        const next = yield* Queue.take(c.prompts);
        yield* answers(next.turn, "Built for macOS.");
        yield* told(h, id, next.turn);
        yield* settle;
        // The turn that asked is carried on by the one its answer began.
        expect(toldNow()).toEqual([`helper-question:${q}`, `helper:${id}:${next.turn}`]);
      }
    }),
);

it.effect.each([
  ["ended before saying whether it took it", "unknown"],
  ["refused it", "refused"],
] as const)("work its engine %s fails its row, as its starter hears", ([, how]) =>
  Effect.gen(function* () {
    const h = yield* helperHarness({
      childScript: {
        session: () =>
          Effect.succeed({
            prompt: () =>
              Effect.fail(
                how === "unknown"
                  ? new EngineEnded({ message: "Lost before acknowledgement" })
                  : new EngineRefused({ message: "No room for it" }),
              ),
          }),
      },
    });
    const id = (yield* call(h, "sa1", review)).id;
    const said = yield* h.parent.whenEntry(
      (entry) => entry.kind === "matter" && entry.report === row("sa1"),
    );
    const now = yield* rowSays(h, (each) => each.state !== "running");
    if (how === "unknown") {
      expect(said).toMatchObject({
        id: expect.stringMatching(new RegExp(`^helper:${id}:`)),
        text: `Couldn't confirm that the subagent "Review" took the work`,
        data: expect.stringContaining("matter_subagent_send"),
        ended: { state: "failed", line: "Couldn't confirm it took the work" },
      });
      expect(now).toMatchObject({ state: "failed", summary: "Couldn't confirm it took the work" });
    } else {
      expect(said).toMatchObject({
        text: `Codex subagent "Review" didn't take the work`,
        ended: { state: "failed" },
      });
      expect(now).toMatchObject({ state: "failed" });
    }
    // Work is never sent again.
    yield* settle;
    expect((yield* h.child(id).session.transcript()).filter((e) => e.kind === "start")).toEqual([]);
  }),
);

// A finished result always reaches its starter: its report is kept before
// its row says it ended, and one its starter's engine may never have had
// goes again under its own ID.

/** The row as the starter's journal file has it now. */
const rowOnDisk = (h: Harness) =>
  h.parent.disk.text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Entry)
    .findLast((entry) => entry.id === row("sa1"));
/** A starter whose engine ends under the first report it is sent, before
 * saying it took it. */
const losesFirstReport = () => {
  let lost = false;
  return {
    session: (connection: FakeConnection) =>
      Effect.succeed({
        prompt: (input: Prompt) =>
          !lost && textOf(input).includes('subagent "Review" answered')
            ? Effect.andThen(
                Effect.sync(() => {
                  lost = true;
                }),
                Effect.andThen(
                  connection.end("Lost before acknowledgement"),
                  Effect.fail(new EngineEnded({ message: "Lost before acknowledgement" })),
                ),
              )
            : Effect.andThen(
                connection.emit({ kind: "turn-started", turn: input.turn }),
                Queue.offer(connection.prompts as Queue.Queue<Prompt>, input),
              ).pipe(Effect.asVoid),
      }),
  };
};
const reportOf = (h: Harness, id: string, turn: string) =>
  h.parent.of("matter").find((entry) => entry.id === `helper:${id}:${turn}`);

it.effect(
  "a report its starter's journal couldn't keep comes after a restart, its row ending only then",
  () =>
    Effect.gen(function* () {
      const { h, id, work, answers } = yield* started();
      h.parent.disk.beforeAppend = async (text) => {
        if (text.includes(`"helper:${id}:`)) throw new Error("append refused");
      };
      yield* answers(work.turn, "The result");
      yield* settle;
      // Never a row that says it ended without its report.
      const kept = rowOnDisk(h);
      expect(kept?.kind === "tool" && kept.subagent?.state).toBe("running");
      yield* h.closeChild(id, true);
      yield* h.restart();
      yield* h.helpers.resume({ kind: "matter" }, yield* h.parent.session.transcript());
      expect(yield* told(h, id, work.turn)).toMatchObject({
        data: expect.stringContaining("The result"),
      });
      yield* rowSays(h, (now) => now.state === "done");
    }),
);

it.effect("a row whose write failed after its report follows it after a restart, told once", () =>
  Effect.gen(function* () {
    const { h, id, work, answers } = yield* started();
    h.parent.disk.beforeAppend = async (text) => {
      if (text.includes(`"id":"${row("sa1")}"`) && text.includes('"state":"done"'))
        throw new Error("append refused");
    };
    yield* answers(work.turn, "The result");
    yield* told(h, id, work.turn);
    yield* settle;
    const kept = rowOnDisk(h);
    expect(kept?.kind === "tool" && kept.subagent?.state).toBe("running");
    yield* h.closeChild(id, true);
    yield* h.restart();
    yield* h.helpers.resume({ kind: "matter" }, yield* h.parent.session.transcript());
    yield* rowSays(h, (now) => now.state === "done");
    yield* settle;
    expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toHaveLength(1);
  }),
);

it.effect.each(["its connection is back", "Matter restarts"] as const)(
  "a report its starter's engine ended under goes again under its ID once %s",
  (when) =>
    Effect.gen(function* () {
      const { h, id, work, answers } = yield* started({ parentScript: losesFirstReport() });
      yield* answers(work.turn, "The result");
      yield* h.parent.whenEntry(
        (entry) =>
          entry.id === `helper:${id}:${work.turn}` &&
          entry.kind === "matter" &&
          entry.delivery.state === "unknown",
      );
      // Its row says it ended: its report is kept.
      yield* rowSays(h, (now) => now.state === "done");
      if (when === "Matter restarts") yield* h.restart();
      else yield* h.parent.session.send({ text: "Go on." });
      const pc = yield* h.parent.opened;
      if (when !== "Matter restarts") {
        const mine = yield* Queue.take(pc.prompts);
        expect(textOf(mine)).toContain("Go on.");
        yield* h.parent.finish(pc, mine.turn);
      }
      const again = yield* Queue.take(pc.prompts);
      expect(textOf(again)).toContain("The result");
      yield* h.parent.finish(pc, again.turn);
      expect(reportOf(h, id, work.turn)?.delivery).toEqual({ state: "accepted", turn: again.turn });
      expect(h.parent.of("matter").filter((entry) => entry.report === row("sa1"))).toHaveLength(1);
    }),
);

it.effect(
  "work a helper's engine ended under is never sent again, as its starter's next connection opens",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness({
        childScript: {
          session: () =>
            Effect.succeed({
              prompt: () =>
                Effect.fail(new EngineEnded({ message: "Lost before acknowledgement" })),
            }),
        },
      });
      const id = (yield* call(h, "sa1", review)).id;
      yield* h.parent.whenEntry((entry) => entry.kind === "matter" && entry.report === row("sa1"));
      yield* h.child(id).session.reconnect();
      yield* settle;
      const sent = (yield* h.child(id).session.transcript()).filter(
        (entry) => entry.kind === "matter" && entry.writer,
      );
      expect(sent.map((entry) => entry.kind === "matter" && entry.delivery.state)).toEqual([
        "unknown",
      ]);
    }),
);
