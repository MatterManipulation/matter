// @vitest-environment jsdom
// Install the DevTools hook before React loads; keep this side-effect import first.
import "./render-count-fixture.ts";

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ConversationNews } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentConversation } from "../src/ui/conversation/AgentConversation.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ARRIVING_MS } from "../src/ui/conversation/markdown/arrivals.ts";
import { loadTokenizer } from "../src/ui/conversation/markdown/highlight.ts";
import { MarkdownText } from "../src/ui/conversation/markdown/MarkdownText.tsx";
import type * as Words from "../src/ui/conversation/markdown/words.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { QuarkScopeContext } from "../src/ui/scope.tsx";
import {
  agentBridge,
  conversationHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { commits } from "./render-count-fixture.ts";

/** Every text Matter read as Markdown for its words, as a helper's line is read. */
const reads = vi.hoisted((): string[] => []);
vi.mock("../src/ui/conversation/markdown/words.ts", async (original) => {
  const actual = await original<typeof Words>();
  return {
    ...actual,
    markdownWords: (text: string) => {
      reads.push(text);
      return actual.markdownWords(text);
    },
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
document.body.append(container);
afterEach(async () => {
  await act(async () => root.unmount());
  delete window.matterAgent;
  forgetConversations();
  vi.restoreAllMocks();
});

/** A ceiling on all a streamed word draws, at about twice what it draws
 * now: the total only catches a draw of everything; a wrapper or one more
 * line is not a regression. What must not draw is named in each test. */
const PER_WORD = 54;

const agent = { id: "a", name: "Alice" };
function turn(index: number): AgentEntry[] {
  const turnId = `t${index}`;
  return [
    {
      kind: "message",
      id: `q${index}`,
      at: index * 10_000,
      text: `Question ${index}`,
      from: { kind: "person" },
      delivery: { state: "accepted", turn: turnId },
    },
    { kind: "start", id: `s${index}`, at: index * 10_000 + 1, turn: turnId },
    {
      kind: "tool",
      id: `c${index}`,
      at: index * 10_000 + 2,
      turn: turnId,
      agent,
      title: "Read src/config.ts",
      toolKind: "read",
      status: "completed",
      locations: [{ path: "src/config.ts" }],
    },
    {
      kind: "reply",
      id: `r${index}`,
      at: index * 10_000 + 3,
      turn: turnId,
      agent,
      text: `See \`src/config.ts\` and [the docs](https://example.com/${index}).`,
    },
    { kind: "turn", id: turnId, at: index * 10_000 + 4, outcome: "completed" },
  ];
}

/** A question the agent asks while it goes on, as main sends it with each batch. */
const QUESTION = { id: "q1", askedAt: 5, message: "Which route?", fields: [] };
const cases = [50, 1600].flatMap((count) => [
  { count, asking: false },
  { count, asking: true },
]);

/** Each streamed word's drawing, as counted, after a conversation of `history`. */
async function streamWords(history: AgentEntry[], asking: boolean, words0 = "Reading") {
  const questions = () => (asking ? [{ ...QUESTION }] : []);
  const drawn = commits.length;
  root = createRoot(container);
  layoutStubs();
  const live: AgentEntry[] = [
    {
      kind: "message",
      id: "q-live",
      at: 1_000_000,
      text: "Go on",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "live" },
    },
    { kind: "start", id: "s-live", at: 1_000_001, turn: "live" },
  ];
  const host = { ...conversationHost(), toolCalls: "showAll" as const };
  const address = {
    kind: "quark",
    installation: "render-cost",
    key: "a",
    record: "life",
  } as const;
  const state = {
    engine: "claude",
    connection: "ready",
    running: true,
    settled: false,
    options: [],
    waiting: [],
    active: { turn: "live", waiting: false },
  } as const;
  let seq = 0;
  let listener: ((news: ConversationNews) => void) | undefined;
  const reply = (text: string): AgentEntry => ({
    kind: "reply",
    id: "r-live",
    at: 1_000_002,
    turn: "live",
    agent,
    text,
  });
  window.matterAgent = agentBridge({
    ...noBranching,
    schedules: noSchedules,
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    attach: async () => ({ ok: false, name: "", message: "Unavailable" }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: async () => ({
        ok: true,
        address,
        snapshot: {
          seq,
          state,
          entries: [...history, ...live, reply("Reading")],
          feed: "f",
          last: 0,
          older: {},
        },
        asks: { approvals: [], questions: questions(), confirmations: [] },
      }),
      request: async () => ({ ok: true }),
      news: (next) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
  });
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "render-cost", installation: "render-cost" }}>
        <ConversationHostContext.Provider value={host}>
          <AgentConversation agent={{ key: "a", name: "Alice" }} onOpenLink={() => {}} />
        </ConversationHostContext.Provider>
      </QuarkScopeContext.Provider>,
    ),
  );
  const show = (words: string) =>
    act(async () => {
      listener?.({
        type: "change",
        address,
        // As main sends each batch: the state afresh, and what the agent asks with it.
        change: { seq: ++seq, feed: "f", entries: [reply(words)], state: structuredClone(state) },
        asks: { approvals: [], questions: questions() },
      });
    });
  // Words come a fade apart: each fades in alone, as in a steady stream.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let words = words0;
  await show(words);
  const first = commits.slice(drawn);
  type Drawn = {
    total: number;
    bar: number;
    composer: number;
    rows: number;
    cards: number;
    names: Record<string, number>;
  };
  const each: Drawn[] = [];
  for (let word = 0; word < 9; word++) {
    words += ` word${word}`;
    now += ARRIVING_MS;
    const from = commits.length;
    await show(words);
    each.push(
      commits.slice(from).reduce<Drawn>(
        (sum, count) => ({
          total: sum.total + count.total,
          bar: sum.bar + count.bar,
          composer: sum.composer + count.composer,
          rows: sum.rows + count.rows,
          cards: sum.cards + (count.names.Pending ?? 0),
          names: Object.fromEntries(
            [...new Set([...Object.keys(sum.names), ...Object.keys(count.names)])].map((name) => [
              name,
              (sum.names[name] ?? 0) + (count.names[name] ?? 0),
            ]),
          ),
        }),
        { total: 0, bar: 0, composer: 0, rows: 0, cards: 0, names: {} as Record<string, number> },
      ),
    );
  }
  /** The turn ends as main says it: its last words, its end and the state at rest. */
  const { active: _active, ...resting } = state;
  const end = async () => {
    const from = commits.length;
    await act(async () => {
      listener?.({
        type: "change",
        address,
        change: {
          seq: ++seq,
          feed: "f",
          entries: [
            reply(words),
            { kind: "turn", id: "live", at: 1_000_003, outcome: "completed" },
          ],
          state: { ...structuredClone(resting), running: false, settled: true },
        },
        asks: { approvals: [], questions: [] },
      });
    });
    return commits.slice(from);
  };
  return { first, each, end, show };
}

test.each(cases)(
  "a streamed word at $count turns draws only what changed (a question waiting: $asking)",
  async ({ count, asking }) => {
    const history = Array.from({ length: count }, (_, index) => turn(index)).flat();
    const { first, each } = await streamWords(history, asking);
    // The question's card was drawn, so drawing none per word below says something.
    expect(first.some((count) => (count.names.Pending ?? 0) > 0)).toBe(asking);
    expect(commits.some((count) => count.bar > 0 && count.composer > 0 && count.rows > 0)).toBe(
      true,
    );
    for (const count of each) {
      expect(count.total).toBeGreaterThan(0);
      expect(count.total).toBeLessThanOrEqual(PER_WORD);
      expect(count.rows).toBeGreaterThanOrEqual(1);
      expect(count.rows).toBeLessThanOrEqual(2);
      expect(count.bar).toBe(0);
      expect(count.composer).toBe(0);
      // The waiting question's card is drawn once, never again with each word.
      expect(count.cards).toBe(0);
    }
  },
);

/** A turn that started a subagent, which reported and finished. */
function helped(index: number): AgentEntry[] {
  const turnId = `h${index}`;
  return [
    {
      kind: "message",
      id: `hq${index}`,
      at: index * 10_000,
      text: `Ask helper ${index}`,
      from: { kind: "person" },
      delivery: { state: "accepted", turn: turnId },
    },
    { kind: "start", id: `hs${index}`, at: index * 10_000 + 1, turn: turnId },
    {
      kind: "tool",
      id: `helper${index}`,
      at: index * 10_000 + 2,
      turn: turnId,
      agent,
      title: "Task",
      toolKind: "think",
      status: "completed",
      subagent: { description: `Survey part ${index}`, state: "done", endedAt: index * 10_000 + 5 },
    },
    {
      kind: "reply",
      id: `hr${index}`,
      at: index * 10_000 + 3,
      turn: turnId,
      parent: `helper${index}`,
      text: `**Helper report ${index}**: three files.\nThe rest.`,
      final: true,
    },
    { kind: "reply", id: `ha${index}`, at: index * 10_000 + 4, turn: turnId, agent, text: "Done." },
    { kind: "turn", id: turnId, at: index * 10_000 + 6, outcome: "completed" },
  ];
}

test.each([false, true])(
  "a streamed word reads no finished helper's report again and draws none of their rows (a question waiting: %s)",
  async (asking) => {
    const history = Array.from({ length: 64 }, (_, index) => helped(index)).flat();
    reads.length = 0;
    const { first, each } = await streamWords(history, asking);
    // Each helper's line was read once, and the rows on screen drawn with it.
    expect(reads.filter((text) => text.includes("Helper report"))).toHaveLength(64);
    expect(first.some((count) => (count.names.SubagentRow ?? 0) > 0)).toBe(true);
    reads.length = 0;
    for (const count of each) {
      expect(count.names.SubagentRow ?? 0).toBe(0);
      // Nor its state's mark, which reads the conversation's one waiting set.
      expect(count.names.SubagentIcon ?? 0).toBe(0);
      expect(count.total).toBeLessThanOrEqual(PER_WORD);
      expect(count.rows).toBeLessThanOrEqual(2);
    }
    expect(reads.filter((text) => text.includes("Helper report"))).toEqual([]);
  },
);

test("a code block growing by a line as it streams draws only that line again", async () => {
  await loadTokenizer("ts");
  root = createRoot(container);
  const show = (text: string) =>
    act(async () => root.render(<MarkdownText text={text} record="r" streaming />));
  const lines = Array.from({ length: 12 }, (_, index) => `const n${index} = ${index} * 2;`);
  let text = `Here it is:\n\n${"```"}ts\n${lines[0]}`;
  await show(text);
  for (const line of lines.slice(1)) {
    const from = commits.length;
    text += `\n${line}`;
    await show(text);
    // The line just finished is coloured; those before it stay as they were.
    expect(commits.slice(from).reduce((sum, count) => sum + (count.names.CodeLine ?? 0), 0)).toBe(
      1,
    );
  }
  expect(container.querySelector("code")?.textContent).toBe(lines.join("\n"));
});

test("a turn's announcement is read once, not again as the conversation draws on", async () => {
  const answer = [
    "First words.",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
  ].join("\n");
  const { end, show } = await streamWords([], false, answer);
  const ended = await end();
  // Its end announces the answer, read as words once, in a render after the
  // one that draws the turn ended.
  expect(ended.reduce((sum, count) => sum + (count.names.MarkdownWords ?? 0), 0)).toBe(1);
  expect(ended[0]?.names.AgentOutput).toBe(1);
  expect(ended[0]?.names.MarkdownWords).toBeUndefined();
  const from = commits.length;
  for (let word = 0; word < 3; word++) await show(`${answer}\n\nMore ${word}`);
  const after = commits.slice(from);
  expect(after.some((count) => (count.names.TranscriptBody ?? 0) > 0)).toBe(true);
  expect(after.reduce((sum, count) => sum + (count.names.MarkdownWords ?? 0), 0)).toBe(0);
});

test("a comment streamed across lines and closed is coloured as the whole block drawn at once", async () => {
  await loadTokenizer("ts");
  const block = [
    "```ts",
    "/* a comment",
    "   over lines",
    "*/ const shown = `a",
    "b`;",
    "```",
  ].join("\n");
  root = createRoot(container);
  for (let length = 1; length <= block.length; length++)
    await act(async () =>
      root.render(<MarkdownText text={block.slice(0, length)} record="r" streaming />),
    );
  const streamed = container.querySelector("code")?.innerHTML;
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<MarkdownText text={block} record="r2" />));
  expect(streamed).toBe(container.querySelector("code")?.innerHTML);
  expect(streamed).toContain("token-comment");
});

test("a code block that ends as one already drawn keeps the lines it coloured as it streamed", async () => {
  await loadTokenizer("ts");
  const block = ["```ts", "const a = 1;", "const b = 2;", "const c = a + b;", "```"].join("\n");
  // The same block, finished, drawn first: Matter keeps its colours.
  root = createRoot(container);
  await act(async () => root.render(<MarkdownText text={block} record="earlier" />));
  await act(async () => root.unmount());
  root = createRoot(container);
  const end = block.lastIndexOf("\n");
  for (let length = 1; length <= end; length++)
    await act(async () =>
      root.render(<MarkdownText text={block.slice(0, length)} record="r" streaming />),
    );
  const from = commits.length;
  await act(async () => root.render(<MarkdownText text={block} record="r" streaming />));
  // As its fence closes, only its last line is drawn again, as it is coloured.
  expect(commits.slice(from).reduce((sum, count) => sum + (count.names.CodeLine ?? 0), 0)).toBe(1);
});
