// What Matter's phone app keeps of the conversations it drew, by its bounds:
// each enforced as a record is written and again as what was kept is read,
// at the time the clock it is given says, and a record it can't read dropped.
import { expect, test } from "vitest";
import {
  CONVERSATION_BYTES,
  CONVERSATIONS_PER_COMPUTER,
  ENTRIES_KEPT,
  KEEP_AFTER_MS,
  KEPT_BYTES,
  KEPT_FOR_MS,
} from "../src/renderer/kept-conversations.ts";
import type { AgentEntry, AgentJournal } from "../src/sdk/agent-entries.ts";
import { type ConversationTarget, targetKey } from "../src/sdk/conversations.ts";
import { heldFence, heldStore, keeping } from "./kept-fixture.ts";

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const MINI = "00000000-0000-4000-8000-0000000000bb";
const MATTER: ConversationTarget = { kind: "matter" };
const quark = (key: string): ConversationTarget => ({
  kind: "quark",
  installation: "code-studio",
  key,
});
const life = (target: ConversationTarget) =>
  target.kind === "quark" ? { ...target, record: "a".repeat(32) } : { kind: "matter" as const };

/** A message of the person's, `size` characters long. */
const said = (index: number, size = 10): AgentEntry => ({
  kind: "message",
  id: `m${index}`,
  at: index,
  from: { kind: "person" },
  text: "x".repeat(size),
  delivery: { state: "accepted" },
});
const journalOf = (entries: readonly AgentEntry[]): AgentJournal => ({
  state: { engine: "claude", connection: "ready", running: false } as AgentJournal["state"],
  entries,
});
const entries = (count: number, size?: number) =>
  Array.from({ length: count }, (_, index) => said(index, size));

const keep = (
  at: ReturnType<typeof keeping>,
  computer: string,
  target: ConversationTarget,
  shown: readonly AgentEntry[],
) => at.kept.of(computer).keep(target, life(target), journalOf(shown), "Claude");

test("a conversation keeps its newest 200 entries, fewer where they take more than 256 KiB, and none of its cards", async () => {
  const at = keeping();
  await at.kept.load();
  const card: AgentEntry = {
    kind: "card",
    id: "card",
    at: 999,
    turn: null,
    owner: { id: "code", title: "Code" },
    tool: "code_thread",
  };
  keep(at, STUDIO, MATTER, [...entries(250), card]);
  keep(at, STUDIO, quark("big"), entries(100, 10 * 1024));
  // Written once, after a while: a streamed answer changes many times a second.
  expect(at.asked).toEqual([KEEP_AFTER_MS]);
  expect(at.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  await at.write();
  const all = at.kept.of(STUDIO).read(MATTER)?.entries ?? [];
  expect(all).toHaveLength(ENTRIES_KEPT);
  expect(all[0]?.id).toBe("m50");
  expect(all.at(-1)?.id).toBe("m249");
  const big = at.kept.of(STUDIO).read(quark("big"))?.entries ?? [];
  expect(big.length).toBe(Math.floor(CONVERSATION_BYTES / (10 * 1024 + 100)));
  expect(big.at(-1)?.id).toBe("m99");
  expect(at.store.held.size).toBe(2);
});

test("a computer keeps its eight conversations shown last, and everything kept takes 8 MiB at most, the least recently shown going first", async () => {
  const at = keeping();
  await at.kept.load();
  for (let index = 0; index < CONVERSATIONS_PER_COMPUTER + 2; index++) {
    at.clock.now += 1000;
    keep(at, STUDIO, quark(`t${index}`), entries(3));
    await at.write();
  }
  const studios = (index: number) => at.kept.of(STUDIO).read(quark(`t${index}`));
  expect(studios(0)).toBeUndefined();
  expect(studios(1)).toBeUndefined();
  expect(studios(2)).toBeDefined();
  expect(studios(9)).toBeDefined();
  expect(at.store.held.size).toBe(CONVERSATIONS_PER_COMPUTER);

  // Large ones, on many computers: past 8 MiB, the oldest go.
  const large = keeping();
  await large.kept.load();
  const computers = Array.from(
    { length: 40 },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  );
  for (const computer of computers) {
    large.clock.now += 1000;
    keep(large, computer, MATTER, entries(20, 12 * 1024));
    await large.write();
  }
  const bytes = [...large.store.held.values()].reduce((sum, text) => sum + text.length, 0);
  expect(bytes).toBeLessThanOrEqual(KEPT_BYTES);
  expect(large.kept.of(computers[0] ?? "").read(MATTER)).toBeUndefined();
  expect(large.kept.of(computers.at(-1) ?? "").read(MATTER)).toBeDefined();
});

test("as the app opens, what was kept seven days ago or more is dropped before anything is read, by the clock it is given", async () => {
  const store = heldStore();
  const first = keeping(store, { now: 5_000_000 });
  await first.kept.load();
  keep(first, STUDIO, MATTER, entries(3));
  await first.write();
  first.clock.now += 1000;
  keep(first, MINI, MATTER, entries(3));
  await first.write();

  // Opened again a moment before the first is seven days old: both stay.
  const before = keeping(store, { now: 5_000_000 + KEPT_FOR_MS - 1 });
  await before.kept.load();
  expect(before.kept.of(STUDIO).read(MATTER)).toBeDefined();
  // At seven days: that one is gone, from the phone too; the other stays.
  const after = keeping(store, { now: 5_000_000 + KEPT_FOR_MS });
  await after.kept.load();
  expect(after.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(after.kept.of(MINI).read(MATTER)).toBeDefined();
  expect(store.held.size).toBe(1);
});

test("a record of another format, or past a bound as it is read, is dropped whole, never repaired", async () => {
  const store = heldStore();
  const first = keeping(store);
  await first.kept.load();
  keep(first, STUDIO, MATTER, entries(3));
  keep(first, STUDIO, quark("ok"), entries(3));
  await first.write();
  const [matterKey, okKey] = [...store.held.keys()];
  const written = JSON.parse(store.held.get(matterKey ?? "") ?? "{}");
  /** A record of a quark conversation `key` of the Studio's, as written, with `more`. */
  const stored = (key: string, more: object) =>
    store.held.set(
      JSON.stringify([STUDIO, targetKey(quark(key))]),
      JSON.stringify({ ...written, conversation: quark(key), owner: life(quark(key)), ...more }),
    );
  // Another format; one more field than it has; more entries than it keeps;
  // just past 256 KiB of entries, short of what the read refuses unparsed;
  // not JSON; and under a key that isn't its own.
  store.held.set(matterKey ?? "", JSON.stringify({ ...written, format: 2 }));
  stored("extra", { more: true });
  stored("many", { entries: entries(ENTRIES_KEPT + 1) });
  stored("heavy", { entries: entries(26, 10 * 1024) });
  stored("broken", {});
  store.held.set(JSON.stringify([STUDIO, targetKey(quark("broken"))]), "{");
  store.held.set("elsewhere", JSON.stringify({ ...written, conversation: quark("elsewhere") }));
  const opened = keeping(store);
  await opened.kept.load();
  expect(opened.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  for (const key of ["extra", "many", "heavy", "broken", "elsewhere"])
    expect(opened.kept.of(STUDIO).read(quark(key)), key).toBeUndefined();
  expect(opened.kept.of(STUDIO).read(quark("ok"))?.entries).toHaveLength(3);
  expect([...store.held.keys()]).toEqual([okKey]);
});

test("dropping a computer takes everything kept of it, there and on the phone, and Clear takes everything", async () => {
  const at = keeping();
  await at.kept.load();
  keep(at, STUDIO, MATTER, entries(3));
  keep(at, MINI, MATTER, entries(3));
  await at.write();
  let told = 0;
  at.kept.subscribe(() => told++);
  expect(at.kept.computers()).toEqual([STUDIO, MINI]);
  // Read again while it waits to be written: dropped with the rest.
  keep(at, STUDIO, quark("waiting"), entries(3));
  await at.kept.drop(STUDIO);
  await at.write();
  expect(at.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(at.kept.of(STUDIO).read(quark("waiting"))).toBeUndefined();
  expect(at.kept.computers()).toEqual([MINI]);
  expect(at.store.held.size).toBe(1);
  await at.kept.clear();
  expect(at.kept.computers()).toEqual([]);
  expect(at.store.held.size).toBe(0);
  // Dropped, then Clear as it starts and as it ends.
  expect(told).toBe(3);
});

test("only Matter's agent's and quark agents' conversations are kept: a side question's dies with its agent", async () => {
  const at = keeping();
  await at.kept.load();
  const side: ConversationTarget = { kind: "side", side: "1".repeat(32) };
  at.kept.of(STUDIO).keep(side, side, journalOf(entries(3)), "Claude");
  await at.write();
  expect(at.kept.of(STUDIO).read(side)).toBeUndefined();
  expect(at.store.held.size).toBe(0);
});

test("a computer dropped before what was kept is read shows nothing of it and is deleted from the phone; added again, it is kept again; a deletion that failed is done at the next start, nothing of it drawn", async () => {
  const store = heldStore();
  const fence = heldFence();
  const first = keeping(store, undefined, fence);
  await first.kept.load();
  keep(first, STUDIO, MATTER, entries(3));
  keep(first, MINI, MATTER, entries(3));
  await first.write();

  // The next start: the Studio says this phone is unpaired while the store is read.
  const opened = store.hold();
  const next = keeping(store, undefined, fence);
  const loading = next.kept.load();
  const dropping = next.kept.drop(STUDIO);
  opened();
  await loading;
  await dropping;
  expect(next.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(next.kept.computers()).toEqual([MINI]);
  expect([...store.held.keys()].some((key) => key.includes(STUDIO))).toBe(false);
  // Added again in this run, its deletion ended: read live, it is kept again.
  keep(next, STUDIO, MATTER, entries(3));
  await next.write();
  expect(next.kept.of(STUDIO).read(MATTER)?.entries).toHaveLength(3);
  expect([...store.held.keys()].some((key) => key.includes(STUDIO))).toBe(true);
  // Dropped again, read live while its deletion is on its way: nothing of it is kept.
  const going = next.kept.drop(STUDIO);
  keep(next, STUDIO, MATTER, entries(3));
  await going;
  await next.write();
  expect(next.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect([...store.held.keys()].some((key) => key.includes(STUDIO))).toBe(false);

  // The Mini is dropped, and the phone's database refuses the deletion.
  store.refuse();
  await next.kept.drop(MINI);
  expect(next.failures).toEqual(["drop a computer's conversations"]);
  expect(next.kept.of(MINI).read(MATTER)).toBeUndefined();
  expect([...store.held.keys()].some((key) => key.includes(MINI))).toBe(true);
  // The start after: it is deleted before anything is read of it.
  const after = keeping(store, undefined, fence);
  await after.kept.load();
  expect(after.kept.of(MINI).read(MATTER)).toBeUndefined();
  expect(store.held.size).toBe(0);
  expect(fence.now.computers).toEqual([]);
});

test("a subagent's end is kept as its row reads it, by how it ended and its line, its data left out, and read back", async () => {
  const at = keeping();
  await at.kept.load();
  const told = (more: object) =>
    ({
      ...said(1),
      from: { kind: "matter" },
      text: 'Codex subagent "Survey" answered',
      report: "c1",
      ...more,
    }) as AgentEntry;
  const ended = { state: "done", line: "All green.", waits: true };
  keep(at, STUDIO, MATTER, [told({ data: "It ran in mode default:\n\nAll green.", ended })]);
  await at.write();
  expect(at.kept.of(STUDIO).read(MATTER)?.entries).toEqual([told({ ended })]);
  const opened = keeping(at.store);
  await opened.kept.load();
  expect(opened.kept.of(STUDIO).read(MATTER)?.entries).toEqual([told({ ended })]);
});

test("each entry is kept by the fields named for it, and nothing that reaches anything live: no card, app, gluon, picture, helper or report; a record holding more is dropped as it is read", async () => {
  const at = keeping();
  await at.kept.load();
  const card = {
    quark: { id: "code", title: "Code" },
    view: "thread",
    revision: "r1",
    caller: { kind: "agent" },
  };
  const live = [
    said(1),
    {
      ...said(2),
      context: [{ kind: "text", title: "Quoted", text: "x" }],
      gluons: [],
      schedule: { id: "s", occurrence: "o" },
    },
    {
      ...said(3),
      attachments: [
        { id: "a1", name: "plan.png", title: "Plan", previewUrl: "/attachments/a1/preview" },
      ],
    },
    { ...said(4), delivery: { state: "queued", position: [1] } },
    {
      ...said(5),
      task: {
        id: "t",
        owner: { id: "code", title: "Code" },
        tool: "code_thread",
        status: "done",
        card,
      },
    },
    { ...said(6), report: "c1" },
    { kind: "reply", id: "r1", at: 7, turn: "t1", text: "Answer", final: true },
    { kind: "reply", id: "r2", at: 8, turn: "t1", text: "A helper's", parent: "c9" },
    {
      kind: "tool",
      id: "c1",
      at: 9,
      turn: "t1",
      title: "Run tests",
      toolKind: "execute",
      input: "pnpm test",
      output: "ok",
      status: "completed",
      described: "Runs them",
      card,
      gluons: [],
      images: [{ url: "/files/x.png" }],
      subagent: { state: "running", waits: true },
    },
    {
      kind: "card",
      id: "k1",
      at: 10,
      turn: null,
      owner: { id: "code", title: "Code" },
      tool: "code_thread",
      card,
    },
    { kind: "start", id: "s1", at: 11, turn: "t1" },
    {
      kind: "turn",
      id: "t1",
      at: 12,
      outcome: "failed",
      reason: "Stopped",
      cause: { kind: "usageLimit", resetsAt: 99 },
    },
  ] as unknown as AgentEntry[];
  keep(at, STUDIO, MATTER, live);
  await at.write();
  expect(at.kept.of(STUDIO).read(MATTER)?.entries).toEqual([
    said(1),
    said(2),
    { ...said(3), attachments: [{ id: "a1", name: "plan.png", title: "Plan" }] },
    { kind: "reply", id: "r1", at: 7, turn: "t1", text: "Answer", final: true },
    {
      kind: "tool",
      id: "c1",
      at: 9,
      turn: "t1",
      title: "Run tests",
      toolKind: "execute",
      input: "pnpm test",
      output: "ok",
      status: "completed",
    },
    { kind: "start", id: "s1", at: 11, turn: "t1" },
    { kind: "turn", id: "t1", at: 12, reason: "Stopped", outcome: "failed" },
  ]);

  // Written with a field it doesn't keep: dropped whole as it is read.
  const [key] = [...at.store.held.keys()];
  const stored = JSON.parse(at.store.held.get(key ?? "") ?? "{}");
  stored.entries[4].described = "Runs them";
  at.store.held.set(key ?? "", JSON.stringify(stored));
  const opened = keeping(at.store);
  await opened.kept.load();
  expect(opened.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(at.store.held.size).toBe(0);
});

test("in an app that stays open, what was kept seven days ago is read as nothing, and pruned from the phone as the app comes to the front", async () => {
  const at = keeping(undefined, { now: 5_000_000 });
  await at.kept.load();
  keep(at, STUDIO, MATTER, entries(3));
  keep(at, STUDIO, quark("t1"), entries(3));
  at.kept.placed(STUDIO, quark("t1"), "quark:code", { view: "thread", params: { id: "t1" } });
  keep(at, STUDIO, quark("t1"), entries(3));
  await at.write();
  let told = 0;
  at.kept.subscribe(() => told++);
  at.clock.now += KEPT_FOR_MS - 1;
  expect(at.kept.of(STUDIO).read(MATTER)).toBeDefined();
  at.clock.now += 1;
  expect(at.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(
    at.kept.inWindow(STUDIO, "quark:code", { view: "thread", params: { id: "t1" } }),
  ).toBeUndefined();
  await at.kept.prune();
  expect(at.store.held.size).toBe(0);
  expect(at.kept.computers()).toEqual([]);
  expect(told).toBe(1);
});

test("Clear is there whenever anything is kept or waiting to be, the store's read included, and is heard as that changes", async () => {
  const at = keeping();
  let told = 0;
  at.kept.subscribe(() => told++);
  expect(at.kept.any()).toBe(true);
  await at.kept.load();
  expect(at.kept.any()).toBe(false);
  keep(at, STUDIO, MATTER, entries(3));
  expect(at.kept.any()).toBe(true);
  expect(told).toBe(2);
  await at.write();
  expect(at.kept.any()).toBe(true);
  await at.kept.clear();
  expect(at.kept.any()).toBe(false);
});

test("Clear pressed while what was kept is read leaves nothing of it, there or on the phone", async () => {
  const store = heldStore();
  const first = keeping(store);
  await first.kept.load();
  keep(first, STUDIO, MATTER, entries(3));
  await first.write();
  const opened = store.hold();
  const next = keeping(store);
  const loading = next.kept.load();
  const clearing = next.kept.clear();
  opened();
  await loading;
  await clearing;
  expect(next.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(next.kept.computers()).toEqual([]);
  expect(store.held.size).toBe(0);
});

test("a Clear the phone's database refused says so, stays to be pressed again, and what it missed is deleted at the next start before anything is read", async () => {
  const store = heldStore();
  const fence = heldFence();
  const at = keeping(store, undefined, fence);
  await at.kept.load();
  keep(at, STUDIO, MATTER, entries(3));
  await at.write();
  store.refuse();
  await expect(at.kept.clear()).rejects.toBeDefined();
  expect(at.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(at.kept.any()).toBe(true);
  expect(store.held.size).toBe(1);
  // The start after: deleted before anything is read of it.
  const after = keeping(store, undefined, fence);
  await after.kept.load();
  expect(after.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(store.held.size).toBe(0);
  expect(fence.now).toEqual({ computers: [] });
});

test("a window's place shows the conversation it drew last there, even one with nothing to keep: another it drew before no longer claims it", async () => {
  const store = heldStore();
  const at = keeping(store);
  await at.kept.load();
  const place = { view: "thread", params: { id: "t1" } };
  at.kept.placed(STUDIO, quark("first"), "quark:code", place);
  keep(at, STUDIO, quark("first"), entries(3));
  await at.write();
  expect(at.kept.inWindow(STUDIO, "quark:code", place)).toBeDefined();
  // The same place now draws another agent's conversation, with nothing said yet.
  at.kept.placed(STUDIO, quark("second"), "quark:code", place);
  expect(at.kept.inWindow(STUDIO, "quark:code", place)).toBeUndefined();
  await at.write();
  const opened = keeping(store);
  await opened.kept.load();
  expect(opened.kept.inWindow(STUDIO, "quark:code", place)).toBeUndefined();
  expect(opened.kept.of(STUDIO).read(quark("first"))).toBeDefined();

  // Drawn while what was kept is read: what is read doesn't claim it back.
  opened.kept.placed(STUDIO, quark("first"), "quark:code", place);
  keep(opened, STUDIO, quark("first"), entries(3));
  await opened.write();
  const held = store.hold();
  const later = keeping(store);
  const loading = later.kept.load();
  later.kept.placed(STUDIO, quark("second"), "quark:code", place);
  held();
  await loading;
  expect(later.kept.inWindow(STUDIO, "quark:code", place)).toBeUndefined();
});

test("a record is checked whole as it is read: its life is of the conversation it is kept for, and its window's place is bounded", async () => {
  const store = heldStore();
  const at = keeping(store);
  await at.kept.load();
  at.kept.placed(STUDIO, quark("ok"), "quark:code", { view: "thread", params: { id: "t1" } });
  keep(at, STUDIO, quark("ok"), entries(3));
  await at.write();
  const [key] = [...store.held.keys()];
  const written = JSON.parse(store.held.get(key ?? "") ?? "{}");
  /** A record of quark conversation `name` of the Studio's, as written, with `more`. */
  const stored = (name: string, more: object) =>
    store.held.set(
      JSON.stringify([STUDIO, targetKey(quark(name))]),
      JSON.stringify({ ...written, conversation: quark(name), owner: life(quark(name)), ...more }),
    );
  stored("another-life", { owner: life(quark("someone-else")) });
  stored("matter-life", { owner: { kind: "matter" } });
  stored("big-place", {
    place: {
      window: "quark:code#2",
      location: { view: "thread", params: { text: "x".repeat(5000) } },
    },
  });
  const opened = keeping(store);
  await opened.kept.load();
  for (const name of ["another-life", "matter-life", "big-place"])
    expect(opened.kept.of(STUDIO).read(quark(name)), name).toBeUndefined();
  expect(opened.kept.of(STUDIO).read(quark("ok"))).toBeDefined();
  expect([...store.held.keys()]).toEqual([key]);
});

test("a write measures and writes only the conversations it changed, never the whole store again", async () => {
  const at = keeping();
  await at.kept.load();
  const computers = Array.from(
    { length: 4 },
    (_, index) => `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
  );
  for (const computer of computers)
    for (let index = 0; index < CONVERSATIONS_PER_COMPUTER; index++) {
      at.clock.now += 1;
      keep(at, computer, quark(`t${index}`), entries(20, 12 * 1024));
    }
  await at.write();
  const total = [...at.store.held.values()].reduce((sum, text) => sum + text.length, 0);
  expect(total).toBeGreaterThan(KEPT_BYTES * 0.9);
  // A streamed answer in one of them, written again.
  const encode = TextEncoder.prototype.encode;
  let measured = 0;
  TextEncoder.prototype.encode = function (this: TextEncoder, text?: string) {
    measured += text?.length ?? 0;
    return encode.call(this, text);
  };
  try {
    at.clock.now += 1;
    keep(at, computers[0] ?? "", quark("t0"), entries(21, 12 * 1024));
    await at.write();
  } finally {
    TextEncoder.prototype.encode = encode;
  }
  // The conversation changed is measured a few times over; the store, never.
  expect(measured).toBeLessThan(4 * CONVERSATION_BYTES);
});

test("a computer dropped after a Clear the phone refused leaves that Clear to be done at the next start", async () => {
  const store = heldStore();
  const fence = heldFence();
  const at = keeping(store, undefined, fence);
  await at.kept.load();
  keep(at, STUDIO, MATTER, entries(3));
  keep(at, MINI, MATTER, entries(3));
  await at.write();
  store.refuse();
  await expect(at.kept.clear()).rejects.toBeDefined();
  await at.kept.drop(MINI);
  const after = keeping(store, undefined, fence);
  await after.kept.load();
  expect(after.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(store.held.size).toBe(0);
});

test("a conversation kept in the same millisecond as Clear stays readable and load racing with drop/clear never resurrects fenced records", async () => {
  const store = heldStore();
  const fence = heldFence();
  const at = keeping(store, { now: 10_000 }, fence);
  await at.kept.load();
  keep(at, STUDIO, MATTER, entries(2));
  await at.write();

  // Clear and keep again within the same clock tick (`now === before`).
  store.refuse();
  await expect(at.kept.clear()).rejects.toBeDefined();
  keep(at, STUDIO, MATTER, entries(3));
  await at.write();
  expect(at.kept.of(STUDIO).read(MATTER)?.entries).toHaveLength(3);

  // Concurrent drop while load() is awaiting store.all(): dropped computer never returns.
  const store2 = heldStore();
  const fence2 = heldFence();
  const seed = keeping(store2, { now: 20_000 }, fence2);
  await seed.kept.load();
  keep(seed, STUDIO, MATTER, entries(2));
  keep(seed, MINI, MATTER, entries(2));
  await seed.write();

  const hold = store2.hold();
  const next = keeping(store2, { now: 20_001 }, fence2);
  const loading = next.kept.load();
  const dropping = next.kept.drop(STUDIO);
  hold();
  await loading;
  await dropping;
  expect(next.kept.of(STUDIO).read(MATTER)).toBeUndefined();
  expect(next.kept.of(MINI).read(MATTER)?.entries).toHaveLength(2);
});
