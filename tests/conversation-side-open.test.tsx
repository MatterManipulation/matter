// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { KeptPerComputer } from "../src/ui/conversation/kept-per-computer.tsx";
import type { TranscriptActions } from "../src/ui/conversation/turn-actions.tsx";
import { useConversationActions } from "../src/ui/conversation/use-conversation-actions.ts";
import { agentBridge, conversationHost } from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
afterEach(() => {
  delete window.matterAgent;
});

type Side = Extract<ConversationAddress, { kind: "side" }>;
type SideResult = Awaited<ReturnType<AgentControlsBridge["side"]["open"]>>;
const side = (id: string): Side => ({ kind: "side", side: id });

/** Main's side questions: each open answers when the test says, and what was closed. */
function sideQuestions() {
  const answers: ((result: SideResult) => void)[] = [];
  const closed: Side[] = [];
  window.matterAgent = agentBridge({
    side: {
      open: () => new Promise<SideResult>((resolve) => answers.push(resolve)),
      close: async (address) => {
        closed.push(address);
        return { ok: true };
      },
    },
  });
  const answer = (index: number, id: string) =>
    act(async () => answers[index]?.({ ok: true, conversation: side(id) }));
  return { answers, closed, answer };
}

/** Matter's conversation offering side questions, its actions as they are now. */
async function drawn() {
  const container = document.createElement("div");
  const root = hostedRoot(container);
  const shown: { actions?: TranscriptActions } = {};
  const Conversation = () => {
    shown.actions = useConversationActions(
      { kind: "matter" },
      undefined,
      undefined,
      false,
      true,
      undefined,
    ).actions;
    return null;
  };
  await act(async () => root.render(<Conversation />));
  return { shown, close: () => act(async () => root.unmount()) };
}

test("a side question that opens after its conversation closed is closed as it arrives", async () => {
  const { answers, closed, answer } = sideQuestions();
  const { shown, close } = await drawn();
  let asked: Promise<unknown> | undefined;
  await act(async () => {
    asked = shown.actions?.side?.();
  });
  expect(answers).toHaveLength(1);
  await close();
  expect(closed).toEqual([]);
  await answer(0, "late");
  await act(async () => asked);
  expect(closed).toEqual([side("late")]);
});

test("side questions asked one after another open in turn, each ending the one before", async () => {
  const { answers, closed, answer } = sideQuestions();
  const { shown, close } = await drawn();
  await act(async () => {
    void shown.actions?.side?.();
    void shown.actions?.side?.();
  });
  // The second waits for the first to open, so it can end it.
  expect(answers).toHaveLength(1);
  await answer(0, "first");
  expect(answers).toHaveLength(2);
  expect(closed).toEqual([side("first")]);
  await answer(1, "second");
  await close();
  expect(closed).toEqual([side("first"), side("second")]);
});

test("a computer no longer among those its window can show has its side question closed there; another's stays until the window closes", async () => {
  const closed: [string, Side][] = [];
  /** Matter's conversation on `computer`, whose side question opens at once, its actions as they are now. */
  const on = (computer: string) => {
    const host = conversationHost({
      connection: {
        computer,
        agent: agentBridge({
          side: {
            open: async () => ({ ok: true, conversation: side(computer) }),
            close: async (address) => {
              closed.push([computer, address]);
              return { ok: true };
            },
          },
        }),
        confirmations: undefined,
        base: "",
      },
    });
    const shown: { actions?: TranscriptActions } = {};
    const Conversation = () => {
      shown.actions = useConversationActions(
        { kind: "matter" },
        undefined,
        undefined,
        false,
        true,
        undefined,
      ).actions;
      return null;
    };
    const drawn = (
      <ConversationHostContext.Provider value={host}>
        <Conversation />
      </ConversationHostContext.Provider>
    );
    return { shown, drawn };
  };
  const mac = on("mac");
  const studio = on("studio");
  const root = createRoot(document.createElement("div"));
  const draw = (computers: ReadonlySet<string>) =>
    act(async () =>
      root.render(
        <KeptPerComputer computers={computers}>
          {mac.drawn}
          {studio.drawn}
        </KeptPerComputer>,
      ),
    );
  await draw(new Set(["mac", "studio"]));
  await act(async () => {
    await mac.shown.actions?.side?.();
    await studio.shown.actions?.side?.();
  });
  // The Studio removed here.
  await draw(new Set(["mac"]));
  expect(closed).toEqual([["studio", side("studio")]]);
  await act(async () => root.unmount());
  expect(closed).toEqual([
    ["studio", side("studio")],
    ["mac", side("mac")],
  ]);
});
