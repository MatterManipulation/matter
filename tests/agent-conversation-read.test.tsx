// @vitest-environment jsdom
// What a quark's window reads of one of its own agents' conversations, by
// the agent's key alone: its address and its journal.

import { act } from "react";
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { ConversationTarget } from "../src/sdk/conversations.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { QuarkScopeContext } from "../src/ui/host.tsx";
import { useAgentConversation } from "../src/ui/index.tsx";
import { agentBridge, noConversation } from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  forgetConversations();
  delete window.matterAgent;
});

const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};

test("a quark's window reads its own agent's conversation by its key: the address and the journal", async () => {
  const asked: ConversationTarget[] = [];
  window.matterAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => {
        asked.push(conversation);
        return {
          ok: true,
          address: { ...conversation, record: "life-1" } as never,
          snapshot: {
            seq: 0,
            state: ready,
            entries: [{ kind: "reply", id: "r1", at: 1, turn: "t1", text: "Done" }],
            feed: "f",
            last: 0,
            older: {},
          },
          asks: { approvals: [], questions: [] },
        };
      },
      news: () => () => {},
    },
  });
  let read: ReturnType<typeof useAgentConversation> | undefined;
  function Reader() {
    read = useAgentConversation("thread-7");
    return null;
  }
  const root = hostedRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ installation: "inst-1" } as never}>
        <Reader />
      </QuarkScopeContext.Provider>,
    ),
  );
  expect(asked).toEqual([{ kind: "quark", installation: "inst-1", key: "thread-7" }]);
  expect(read?.address).toEqual({
    kind: "quark",
    installation: "inst-1",
    key: "thread-7",
    record: "life-1",
  });
  expect(read?.journal?.entries.map((entry) => entry.id)).toEqual(["r1"]);
});
