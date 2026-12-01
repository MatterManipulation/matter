// @vitest-environment jsdom
// A conversation's news names only what changed of its agent's state: the
// window keeps the rest as its snapshot gave it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import type { ConversationNews } from "../src/sdk/agent-controls.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { useConversation } from "../src/ui/conversation/conversation-store.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { agentBridge, conversationHost, noConversation } from "./bridge-fixture.ts";

const state: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
  usage: { used: 1, size: 2 },
  commands: [{ name: "review", description: "Reviews a change" }],
};

test("news that names parts of an agent's state changes those and keeps the others; one it says went goes", async () => {
  const listeners = new Set<(news: ConversationNews) => void>();
  const address = { kind: "matter" } as const;
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: agentBridge({
      conversation: {
        ...noConversation,
        snapshot: async () => ({
          ok: true,
          address,
          snapshot: { seq: 1, state, entries: [], feed: "f", last: 0, older: {} },
          asks: { approvals: [], questions: [] },
        }),
        news: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    }),
  });
  let shown: AgentState | undefined;
  function Shown() {
    const { view } = useConversation(address);
    shown = view.status === "ready" ? view.journal.state : undefined;
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost()}>
        <Shown />
      </ConversationHostContext.Provider>,
    ),
  );
  expect(shown).toEqual(state);
  const tell = (seq: number, parts: Partial<Record<keyof AgentState, unknown>>) =>
    act(async () => {
      for (const listener of listeners)
        listener({ type: "change", address, change: { seq, feed: "f", state: parts as never } });
    });
  await tell(2, { running: true });
  expect(shown).toEqual({ ...state, running: true });
  await tell(3, { usage: undefined });
  const { usage: _usage, ...rest } = state;
  expect(shown).toEqual({ ...rest, running: true });
  expect(Object.keys(shown ?? {})).not.toContain("usage");
});
