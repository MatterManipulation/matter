import { it as effectIt, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, test } from "vitest";
import type { MatterSnapshot } from "../src/agent/conversation-news.ts";
import {
  entriesById,
  journalWindow,
  missedSince,
  RESUME_BYTES,
  trimForWindow,
  WINDOW,
  windowOrMissed,
} from "../src/agent/journal-window.ts";
import type { SessionView } from "../src/agent/view.ts";
import { keepEntry, makePlaces } from "../src/agent/view.ts";
import type { Entry, QueuedEntry } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentJournalKeeper } from "../src/sdk/agent-journal.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { quarkCallTool } from "../src/sdk/quark-call.ts";

/** What the agent is doing isn't what these read. */
const state = {} as AgentState;
type Message = Extract<AgentEntry, { kind: "message" }>;
const words = (id: string, delivery: Message["delivery"] = { state: "accepted" }): AgentEntry => ({
  kind: "message",
  id,
  at: 1,
  from: { kind: "person" },
  text: id,
  delivery,
});
const reply = (id: string, text = id): AgentEntry => ({
  kind: "reply",
  id,
  at: 1,
  turn: "t",
  text,
});
const step = (
  id: string,
  more: Partial<Extract<AgentEntry, { kind: "tool" }>> = {},
): AgentEntry => ({
  kind: "tool",
  id,
  at: 1,
  turn: "t",
  title: id,
  toolKind: "execute",
  status: "completed",
  ...more,
});
const running = (id: string): AgentEntry => step(id, { subagent: { state: "running" } as never });
const finished = (id: string): AgentEntry =>
  step(id, { subagent: { state: "completed" } as never });
const placesIn = (entries: readonly AgentEntry[]) =>
  Object.fromEntries(entries.map((entry, index) => [entry.id, index]));
const ids = (entries: readonly AgentEntry[]) => entries.map((entry) => entry.id);
const turns = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) => [
    words(`m${from + n}`),
    reply(`r${from + n}`),
  ]).flat();

describe("a conversation's window", () => {
  const read = (entries: readonly AgentEntry[], before?: number) =>
    journalWindow(entries, placesIn(entries), before);

  test("is the latest ten of the person's turns, and says where it starts", () => {
    const window = read(turns(0, 14));
    expect(ids(window.entries)).toEqual(ids(turns(4, 14)));
    expect(window.start).toBe(8);
  });

  test("a journal that fits is whole, with nothing earlier", () => {
    const window = read(turns(0, 3));
    expect(ids(window.entries)).toEqual(ids(turns(0, 3)));
    expect(window.start).toBeUndefined();
    expect(window.older).toEqual({});
  });

  test("a message steered in or waiting is no turn of its own", () => {
    const steered = [words("s1", { state: "accepted", steered: true, turn: "t" })];
    const waits = [words("q1", { state: "queued", position: 1 } as never)];
    const window = read([...turns(0, 11), ...steered, ...waits]);
    expect(window.entries[0]?.id).toBe("m1");
  });

  test("stops at the most bytes, between turns", () => {
    const big = (id: string) => reply(id, "x".repeat(WINDOW.bytes * 0.4));
    const window = read([words("a"), big("a1"), words("b"), big("b1"), words("c"), big("c1")]);
    expect(ids(window.entries)).toEqual(["b", "b1", "c", "c1"]);
  });

  test("one turn of many small records comes whole", () => {
    const long = Array.from({ length: 2_000 }, (_, n) => step(`s${n}`));
    expect(read([words("a"), ...long]).start).toBeUndefined();
  });

  test("says whether what came before it holds a subagent that isn't held", () => {
    const entries = (call: AgentEntry) => [call, ...turns(0, 14)];
    expect(read(entries(finished("done"))).subagents).toBe(true);
    expect(read(entries(running("helper"))).subagents).toBeUndefined();
    expect(read(entries(step("plain"))).subagents).toBeUndefined();
    expect(read([finished("done"), ...turns(0, 3)]).subagents).toBeUndefined();
  });

  test("a record alone over the bytes is a page of its own", () => {
    const huge = reply("huge", "x".repeat(WINDOW.bytes * 2));
    const window = read([words("a"), huge]);
    expect(ids(window.entries)).toEqual(["huge"]);
    expect(ids(read([words("a"), huge], window.start).entries)).toEqual(["a"]);
  });

  test("keeps, of what came before it, what still waits or runs, and what its records name", () => {
    const entries = [
      words("old"),
      running("helper"),
      finished("done"),
      finished("told"),
      { kind: "start", id: "start", at: 1, turn: "open" } as AgentEntry,
      ...turns(0, 12),
      { ...(words("report") as Message), from: { kind: "matter" }, report: "told" } as AgentEntry,
    ];
    const window = read(entries);
    expect(ids(window.entries).slice(0, 4)).toEqual(["helper", "told", "start", "m2"]);
    expect(window.older).toEqual({ helper: 1, told: 3, start: 4 });
    // The page before holds them in their places.
    const page = read(entries, window.start);
    expect(ids(page.entries)).toEqual([
      "old",
      "helper",
      "done",
      "told",
      "start",
      ...ids(turns(0, 2)),
    ]);
  });

  test("what it keeps from before counts toward the bytes, newest first", () => {
    const big = (id: string) =>
      step(id, { status: "in_progress", title: "x".repeat(WINDOW.bytes * 0.4) });
    const window = read([big("a"), big("b"), big("c"), ...turns(0, 12)]);
    expect(Object.keys(window.older)).toEqual(["b", "c"]);
  });

  test("a record not written yet is at the end, always in it", () => {
    const entries = turns(0, 12);
    const places = placesIn(entries);
    const waits = words("waits", { state: "queued", position: 1 } as never);
    const huge = reply("huge", "x".repeat(WINDOW.bytes * 2));
    const window = journalWindow([...entries, huge, waits], { ...places, huge: 24 });
    expect(ids(window.entries)).toEqual(["huge", "waits"]);
    expect(window.start).toBe(24);
  });
});

describe("what a window missed since it heard news of a journal", () => {
  const entries = turns(0, 3);
  const held = { feed: "f", seq: 9, places: placesIn(entries), told: { m1: 4, r1: 6, r2: 9 } };
  const missed = (since: { feed: string; seq: number }, more: Partial<typeof held> = {}) =>
    missedSince(entries, { ...held, ...more }, since);

  test("is each record told since, in the journal's order, with its place", () => {
    expect(missed({ feed: "f", seq: 4 })).toEqual({
      seq: 9,
      feed: "f",
      entries: [reply("r1"), reply("r2")],
      places: { r1: 3, r2: 5 },
    });
    expect(missed({ feed: "f", seq: 9 })).toMatchObject({ seq: 9, entries: [], places: {} });
  });

  test("holds one not written yet, which no news numbers", () => {
    const waits = words("waits", { state: "queued", position: 1 } as never);
    const all = missedSince([...entries, waits], held, { feed: "f", seq: 9 });
    expect(all?.entries).toEqual([waits]);
    expect(all?.places).toEqual({});
  });

  test("is none to say: another feed, a number ahead, too many bytes", () => {
    expect(missed({ feed: "g", seq: 4 })).toBeUndefined();
    expect(missed({ feed: "f", seq: 10 })).toBeUndefined();
    const told = (list: AgentEntry[]) => ({
      ...held,
      places: placesIn(list),
      told: Object.fromEntries(list.map(({ id }) => [id, 5])),
    });
    const big = [reply("big", "x".repeat(RESUME_BYTES))];
    expect(missedSince(big, told(big), { feed: "f", seq: 4 })).toBeUndefined();
    const many = Array.from({ length: 500 }, (_, n) => step(`s${n}`));
    expect(missedSince(many, told(many), { feed: "f", seq: 4 })?.entries).toHaveLength(500);
  });
});

describe("a journal kept from a window", () => {
  const whole = [words("old"), running("helper"), ...turns(0, 14)];
  const places = placesIn(whole);
  const opened = () => {
    const keeper = new AgentJournalKeeper();
    keeper.read({
      seq: 1,
      feed: "f",
      last: whole.length - 1,
      state,
      ...journalWindow(whole, places),
    });
    return keeper;
  };
  const held = (keeper: AgentJournalKeeper) => ids(keeper.value?.entries ?? []);

  test("news from the gap between a kept row and the window never comes in at its end", () => {
    const keeper = opened();
    const before = held(keeper);
    keeper.changed({
      seq: 2,
      entries: [reply("r1", "said again")],
      places: { r1: places.r1 ?? 0 },
    });
    expect(held(keeper)).toEqual(before);
    expect(before.slice(0, 2)).toEqual(["helper", "m4"]);
  });

  test("a finished subagent's row from the gap that runs again comes into its place", () => {
    const entries = [finished("again"), running("helper"), ...turns(0, 14)];
    const at = placesIn(entries);
    const keeper = new AgentJournalKeeper();
    keeper.read({ seq: 1, feed: "f", state, ...journalWindow(entries, at) });
    expect(held(keeper)[0]).toBe("helper");
    keeper.changed({ seq: 2, entries: [running("again")], places: { again: 0 } });
    expect(held(keeper).slice(0, 3)).toEqual(["again", "helper", "m4"]);
    expect(keeper.older).toEqual(new Set(["again", "helper"]));
  });

  test("a page of another agent process's numbering is none of it", () => {
    const keeper = opened();
    const start = keeper.start ?? 0;
    const before = held(keeper);
    const page = { seq: 1, feed: "another", ...journalWindow(whole, places, start) };
    expect(keeper.earlier(start, page)).toBe(false);
    expect(held(keeper)).toEqual(before);
  });

  test("a message queued and unqueued while away reads where it went, at the end", () => {
    const keeper = opened();
    expect(keeper.since).toEqual({ feed: "f", seq: 1 });
    // It moved past the last, though its state reads as it did.
    keeper.changed({
      seq: 4,
      entries: [words("m10"), reply("new")],
      places: { m10: whole.length, new: whole.length + 1 },
    });
    expect(held(keeper).slice(-3)).toEqual(["r13", "m10", "new"]);
    // Changed in its place, it stays there.
    keeper.changed({ seq: 5, entries: [reply("r12", "more")], places: { r12: places.r12 ?? 0 } });
    expect(held(keeper).slice(-3)).toEqual(["r13", "m10", "new"]);
  });

  test("a page asked before the journal was read afresh changes nothing", () => {
    const keeper = opened();
    const start = keeper.start ?? 0;
    const page = { seq: 1, feed: "f", ...journalWindow(whole, places, start) };
    keeper.earlier(start, page);
    const all = held(keeper);
    expect(keeper.earlier(start, page)).toBe(false);
    expect(held(keeper)).toEqual(all);
  });
});

/** The journal as Matter keeps it, and a page that reads its window, hears its
 * news and asks for its earlier pages at any moment. */
effectIt.effect.prop(
  "the window, its pages, the news and what it missed make the whole journal",
  { seed: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_147_483_646 })) },
  ({ seed }) =>
    Effect.sync(() => {
      // Lehmer's generator: one seed is one whole run of steps.
      let drawn = seed;
      const steps = Array.from({ length: 120 }, () => (drawn = (drawn * 48_271) % 2_147_483_647));
      const policy = { turns: 2, bytes: 700 };
      const journal = new Map<string, Entry>();
      const placesOf = makePlaces();
      let seq = 0;
      let made = 0;
      const now = () => [...journal.values()] as unknown as AgentEntry[];
      const put = (entry: AgentEntry) => {
        // The shapes `keepEntry` reads are the same in both.
        const record = (entry.kind === "message" ? { ...entry, kind: "user" } : entry) as Entry;
        keepEntry(journal as never, record);
        seq += 1;
        toldAt = { ...toldAt, [record.id]: seq };
        return record.id;
      };
      const shown = () =>
        now().map((entry) =>
          (entry.kind as string) === "user" ? { ...entry, kind: "message" } : entry,
        ) as AgentEntry[];
      const places = (): Record<string, number> =>
        Object.fromEntries(placesOf([...journal.values()]));
      let feed = "f1";
      let toldAt: Record<string, number> = {};
      const page = (before?: number) => ({
        seq,
        feed,
        ...journalWindow(shown(), places(), before, policy),
      });
      const add = (kind: number) => {
        made += 1;
        const id = `e${made}`;
        return kind === 0
          ? words(id)
          : kind === 1
            ? words(id, { state: "queued", position: made } as never)
            : kind === 2
              ? made % 2 === 0
                ? running(id)
                : finished(id)
              : reply(id);
      };
      const chosenMessage = () =>
        shown().findLast(
          (entry) => entry.kind === "message" && entry.delivery.state === "accepted",
        ) as Message;
      const change = (entry: AgentEntry, kind: number): AgentEntry =>
        entry.kind === "message"
          ? { ...entry, delivery: { state: "accepted" } }
          : entry.kind === "tool"
            ? kind % 2 === 0
              ? finished(entry.id)
              : running(entry.id)
            : reply(entry.id, `${entry.id} ${seq}`);
      for (let n = 0; n < 150; n++) {
        put(add(n % 4));
        places();
      }
      const keeper = new AgentJournalKeeper();
      const anew = () =>
        keeper.read({ state, last: Math.max(...Object.values(places())), ...page() });
      anew();
      /** News on its way: it arrives at some later step. */
      let news: Parameters<AgentJournalKeeper["changed"]>[0][] = [];
      const hear = () => {
        for (const each of news) keeper.changed(each);
        news = [];
      };
      for (const step of steps) {
        const pick = Math.floor(step / 10);
        const entries = shown();
        const chosen = entries[pick % entries.length];
        if (step % 10 < 7) {
          const id = put(step % 10 < 3 || !chosen ? add(pick % 4) : change(chosen, pick));
          const entry = shown().find((each) => each.id === id);
          if (entry) news.push({ seq, entries: [entry], places: { [id]: places()[id] ?? -1 } });
        } else if (step % 10 === 7) hear();
        // Its link drops, news is lost, and it asks for what it missed.
        else if (step % 10 === 8) {
          news = [];
          const from = step % 3 === 0 ? { ...chosenMessage() } : undefined;
          for (const state of from ? [{ state: "queued", position: 1 }, { state: "accepted" }] : [])
            put({ ...from, delivery: state } as AgentEntry);
          if (step % 50 === 8) {
            // The agent process there ended: its numbers begin again.
            feed = `f${step}`;
            seq = 1;
            toldAt = {};
          }
          const since = keeper.since;
          const held = { feed, seq, places: places(), told: toldAt };
          const missed = since && missedSince(shown(), held, since);
          if (missed) keeper.changed(missed);
          else anew();
        }
        // A page is answered over the socket that brings the news, after what it told.
        else if (keeper.start !== undefined) {
          hear();
          keeper.earlier(keeper.start, page(keeper.start));
        }
      }
      hear();
      const older = keeper.older;
      const all = ids(keeper.value?.entries ?? []);
      expect(all.slice(0, older.size)).toEqual(ids(shown()).filter((id) => older.has(id)));
      const window = keeper.value?.entries.slice(older.size) ?? [];
      // Whatever was loaded, what isn't kept from before is the journal's end, as it is.
      expect(window).toEqual(shown().slice(-window.length));
      for (let n = 0; n < 1_000 && keeper.start !== undefined; n++)
        keeper.earlier(keeper.start, page(keeper.start));
      expect(keeper.value?.entries).toEqual(shown());
    }),
  { arbitrary: { seed: "matter-window-20261125", runs: 200 } },
);

describe("lazy trimming of folded tool outputs and thoughts", () => {
  const ended = new Set(["t-done"]);

  test("trims completed non-subagent tools while preserving diff locations, char counts, and quarkCall routing", () => {
    const bigInput = JSON.stringify({
      quark: "code",
      operation: "search",
      input: { query: "x".repeat(600) },
    });
    const bigOutput = "line of output\n".repeat(100);
    const edit = step("edit-1", {
      toolKind: "edit",
      input: bigInput,
      output: bigOutput,
      diffs: [
        { path: "/repo/a.ts", before: "old\n".repeat(100), after: "new\n".repeat(100) },
        { path: "/repo/b.ts", before: null, after: "created\n".repeat(50) },
      ],
      locations: [{ path: "/repo/a.ts", line: 10 }],
      mcp: { server: MATTER_SERVER, tool: MATTER_TOOLS.quarkCall },
    });
    const result = trimForWindow(edit, ended);
    expect(result.trimmed).toBe(true);
    expect(result.entry.kind).toBe("tool");
    if (result.entry.kind !== "tool") return;
    expect(result.entry.output).toBeUndefined();
    expect(result.entry.diffs).toBeUndefined();
    expect(result.entry.locations).toEqual([
      { path: "/repo/a.ts", line: 10 },
      { path: "/repo/b.ts" },
    ]);
    expect(result.entry.inputChars).toBe(bigInput.length);
    expect(result.entry.outputChars).toBe(bigOutput.length);
    // Quark tool routing survives trimming.
    expect(quarkCallTool(result.entry.input)).toBe("matter_code_search");
  });

  test("never trims running, failed, subagent, parent, think, card, or tiny tool calls", () => {
    const big = "x".repeat(2_000);
    expect(trimForWindow(step("live", { status: "in_progress", output: big }), ended).trimmed).toBe(
      false,
    );
    expect(trimForWindow(step("fail", { status: "failed", output: big }), ended).trimmed).toBe(
      false,
    );
    expect(
      trimForWindow(step("sub", { output: big, subagent: { state: "done" } as never }), ended)
        .trimmed,
    ).toBe(false);
    expect(
      trimForWindow(step("parent-sub", { output: big }), ended, new Set(["parent-sub"])).trimmed,
    ).toBe(false);
    expect(trimForWindow(step("think", { toolKind: "think", output: big }), ended).trimmed).toBe(
      false,
    );
    expect(
      trimForWindow(
        step("card", { output: big, card: { quark: "q", view: "v", data: {} } as never }),
        ended,
      ).trimmed,
    ).toBe(false);
    expect(trimForWindow(step("tiny", { output: "ok" }), ended).trimmed).toBe(false);
  });

  test("trims long thoughts of ended turns to first-line preview and keeps active-turn thoughts whole", () => {
    const longThought = (turn: string): AgentEntry => ({
      kind: "thought",
      id: `th-${turn}`,
      at: 1,
      turn,
      text: `First reasoning line\n${"more reasoning details ".repeat(40)}`,
    });
    const closed = trimForWindow(longThought("t-done"), ended);
    expect(closed.trimmed).toBe(true);
    expect(closed.entry.kind === "thought" && closed.entry.text).toBe("First reasoning line");
    const active = trimForWindow(longThought("t-live"), ended);
    expect(active.trimmed).toBe(false);
  });

  test("journalWindow marks trimmed entry IDs without altering ordering or pagination", () => {
    const full = step("s1", { output: "full output\n".repeat(80) });
    const entries: AgentEntry[] = [words("m0"), full, reply("r0")];
    const window = journalWindow(entries, placesIn(entries));
    expect(window.trimmed).toEqual(["s1"]);
    expect(ids(window.entries)).toEqual(["m0", "s1", "r0"]);
    const trimmedStep = window.entries[1];
    expect(trimmedStep?.kind === "tool" && trimmedStep.output).toBeUndefined();
    expect(trimmedStep?.kind === "tool" && trimmedStep.outputChars).toBe(
      "full output\n".repeat(80).length,
    );
  });
});

describe("in-agent bounded conversation reads (windowOrMissed and entriesById)", () => {
  const emptyView: SessionView = {
    engine: "claude",
    auth: { state: "signedIn" },
    connection: { state: "ready" },
    options: [],
    running: false,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
  };
  const makeHeld = (entries: Entry[], overrides: Partial<MatterSnapshot> = {}): MatterSnapshot => {
    const places = Object.fromEntries(entries.map((entry, index) => [entry.id, index]));
    const told = Object.fromEntries(entries.map((entry, index) => [entry.id, index + 1]));
    return {
      seq: entries.length,
      feed: "feed-1",
      view: emptyView,
      settled: true,
      answered: true,
      entries,
      places,
      told,
      ...overrides,
    };
  };
  const rawUser = (id: string, text = id): Entry => ({
    kind: "user",
    id,
    at: 1,
    text,
    delivery: { state: "accepted", turn: "t1" },
  });
  const rawTool = (id: string, output: string): Entry => ({
    kind: "tool",
    id,
    at: 1,
    turn: "t1",
    engine: "claude",
    title: id,
    toolKind: "execute",
    status: "completed",
    output,
  });

  test("warm switch returns empty delta without state; incremental returns only new + queued; cold or feed change trims", () => {
    const big = "line\n".repeat(100);
    const entries: Entry[] = [rawUser("u1"), rawTool("tool-1", big), rawUser("u2")];
    const queued: QueuedEntry = {
      kind: "user",
      id: "q1",
      at: 2,
      text: "waiting",
      delivery: { state: "queued", position: [1] },
    };
    const held = makeHeld(entries);

    // Idle warm switch: same feed and seq -> empty entries, no state echo.
    const idle = windowOrMissed(held, { feed: "feed-1", seq: 3 });
    expect(idle.change).toEqual({ seq: 3, feed: "feed-1", entries: [], places: {} });
    expect(idle.snapshot).toBeUndefined();

    // Incremental switch: only entries told after seq 2 plus any unwritten queued message.
    const heldQueued = makeHeld(entries, { view: { ...emptyView, queued: [queued] } });
    const inc = windowOrMissed(heldQueued, { feed: "feed-1", seq: 2 });
    expect(inc.change?.entries?.map((e) => e.id)).toEqual(["u2", "q1"]);
    expect(inc.change?.places).toEqual({ u2: 2 });
    expect(inc.change?.state).toBeDefined();

    // Cold open or feed mismatch: returns trimmed snapshot.
    const cold = windowOrMissed(held, { feed: "other-feed", seq: 1 });
    expect(cold.change).toBeUndefined();
    const tool = cold.snapshot?.entries.find((e) => e.id === "tool-1");
    expect(tool?.kind === "tool" && tool.output).toBeUndefined();
    expect(tool?.kind === "tool" && tool.outputChars).toBe(big.length);
  });

  test("entriesById returns full untrimmed entries and unwritten queued entries", () => {
    const big = "line\n".repeat(100);
    const entries: Entry[] = [rawUser("u1"), rawTool("tool-1", big)];
    const queued: QueuedEntry = {
      kind: "user",
      id: "q1",
      at: 2,
      text: "waiting",
      delivery: { state: "queued", position: [1] },
    };
    const held = makeHeld(entries, { view: { ...emptyView, queued: [queued] } });
    const found = entriesById(held, ["tool-1", "q1", "missing"]);
    expect(found.map((e) => e.id)).toEqual(["tool-1", "q1"]);
    expect(found[0]?.kind === "tool" && found[0].output).toBe(big);
    expect(entriesById(held, [])).toEqual([]);
  });
});
