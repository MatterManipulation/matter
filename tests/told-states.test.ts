// What a conversation's news tells the pages of its agent's state: each part
// as it changes and no other, and the same state on every page whenever each
// of them read its snapshot.
import { expect, test } from "vitest";
import { stateAfter } from "../src/sdk/agent-journal.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { makeToldStates } from "../src/server/told-states.ts";

const thread = (record: string): ConversationAddress => ({
  kind: "quark",
  installation: "code",
  key: "t1",
  record,
});
const MATTER: ConversationAddress = { kind: "matter" };
const COMMANDS = [{ name: "review", description: "Reviews a change" }];
const state = (parts: Partial<AgentState> = {}): AgentState => ({
  engine: "claude",
  connection: "ready",
  running: true,
  settled: false,
  options: [],
  waiting: [],
  commands: COMMANDS,
  ...parts,
});

test("the first news tells the whole state, the next only what changed, and one that changed nothing tells none", () => {
  const told = makeToldStates();
  expect(told.parts(MATTER, 1, state())).toEqual(state());
  expect(told.parts(MATTER, 2, state())).toBeUndefined();
  expect(told.parts(MATTER, 3, state({ usage: { used: 10, size: 100 } }))).toEqual({
    usage: { used: 10, size: 100 },
  });
  // Equal by value, made afresh with every batch.
  expect(
    told.parts(MATTER, 4, state({ usage: { used: 10, size: 100 }, commands: [...COMMANDS] })),
  ).toBeUndefined();
});

test("a part that went is told as gone, and a page drops it", () => {
  const told = makeToldStates();
  const before = state({ stopping: true });
  told.parts(MATTER, 1, before);
  const { commands: _gone, ...bare } = state();
  const parts = told.parts(MATTER, 2, bare);
  expect(parts).toEqual({ stopping: undefined, commands: undefined });
  expect(stateAfter(before, parts ?? {})).toEqual(bare);
  expect(Object.keys(stateAfter(before, parts ?? {}))).not.toContain("commands");
});

test("each conversation is told its own, and another life or numbers begun again are told whole", () => {
  const told = makeToldStates();
  told.parts(MATTER, 5, state());
  expect(told.parts(thread("life-1"), 1, state())).toEqual(state());
  expect(told.parts(thread("life-1"), 2, state())).toBeUndefined();
  expect(told.parts(thread("life-2"), 3, state())).toEqual(state());
  expect(told.parts(MATTER, 1, state())).toEqual(state());
  told.clear();
  expect(told.parts(MATTER, 2, state())).toEqual(state());
  // Every page was sent its journal whole, opened again in a new process.
  told.forget(MATTER);
  expect(told.parts(MATTER, 9, state())).toEqual(state());
});

test("a page that read a state no news told yet is told it changed back, though the pages before it saw no change", () => {
  const told = makeToldStates();
  told.parts(MATTER, 1, state({ running: false }));
  // It ran as this page read it, and was over before the next batch.
  const read = state({ running: true });
  expect(told.read(MATTER, 1, read)).toBe(true);
  const parts = told.parts(MATTER, 2, state({ running: false }));
  expect(parts).toEqual({ running: false });
  expect(stateAfter(read, parts ?? {})).toEqual(state({ running: false }));
});

test("a part a page read before any news, and gone by the first, is told as gone, whichever page read it", () => {
  const told = makeToldStates();
  const read = state({ stopping: true });
  expect(told.read(MATTER, 3, read)).toBe(true);
  expect(told.read(MATTER, 4, state())).toBe(true);
  // The news of what the second page read already: the first page hasn't it.
  const parts = told.parts(MATTER, 4, state());
  expect(stateAfter(read, parts ?? {})).toEqual(state());
  expect(stateAfter(state(), parts ?? {})).toEqual(state());
  // The same of a journal sent whole as it was opened again.
  told.forget(MATTER);
  told.read(MATTER, 9, read);
  expect(stateAfter(read, told.parts(MATTER, 10, state()) ?? {})).toEqual(state());
});

test("a snapshot older than the news told meanwhile is read again", () => {
  const told = makeToldStates();
  told.parts(MATTER, 7, state());
  expect(told.read(MATTER, 6, state())).toBe(false);
  expect(told.read(MATTER, 7, state())).toBe(true);
  // Nothing told of it yet: any snapshot of it is current.
  expect(told.read(thread("life-1"), 0, state())).toBe(true);
});

test("pages that join at any batch, as the state goes on changing under them, all hold the server's state", () => {
  const told = makeToldStates();
  const pages: AgentState[] = [];
  let now = state();
  const change = (n: number) => {
    const next = {
      ...now,
      running: n % 3 === 0,
      ...(n % 4 === 0 ? { usage: { used: n, size: 200 } } : {}),
      ...(n % 7 === 0 ? { commands: [{ name: `c${n}`, description: "" }] } : {}),
    };
    const { usage: _u, ...without } = next;
    now = n % 5 === 0 ? without : next;
  };
  for (let n = 1; n <= 200; n++) {
    change(n * 2);
    // A page reads between two batches, whatever the state is just then.
    if (n % 9 === 0 && told.read(MATTER, n - 1, now)) pages.push(now);
    change(n * 2 + 1);
    const parts = told.parts(MATTER, n, now);
    if (parts) for (const [at, page] of pages.entries()) pages[at] = stateAfter(page, parts);
    for (const page of pages) expect(page).toEqual(now);
  }
  expect(pages.length).toBeGreaterThan(10);
});
