// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentControlsBridge, AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { QuestionField } from "../src/sdk/agent-questions.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT, type MessageDraft } from "../src/ui/conversation/message-draft.ts";
import { PRESS_BEAT_MS } from "../src/ui/conversation/QuestionForm.tsx";
import {
  conversationHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { boxText, layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
let acts: AgentPersonAct[];
let messages: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
  acts = [];
  messages = [];
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async () => ({ ok: false, name: "", message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async (_owner, action) => {
      acts.push(action);
      return { ok: true };
    },
    conversation: noConversation,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
  vi.useRealTimers();
});

const ignore = () => {};
const owner = { kind: "matter" } as const;
const layout: Extract<QuestionField, { kind: "choice" }> = {
  key: "q0",
  title: "Layout",
  description: "Which layout should the board use?",
  required: true,
  kind: "choice",
  options: [
    { value: "Timeline", title: "Timeline" },
    { value: "Mind map", title: "Mind map" },
  ],
  own: true,
};

/** A conversation whose host keeps the person's message as Matter's does,
 * with a question waiting over its box. */
function Conversation({
  start,
  fields,
  label = "Conversation",
}: {
  start: MessageDraft;
  fields: QuestionField[];
  label?: string;
}) {
  const [draft, setDraft] = useState(start);
  return (
    <AgentConversationView
      label={label}
      transcript={{
        entries: [],
        name: "Agent",
        onOpenLink: ignore,
        onOpenAttachment: ignore,
        owner,
        requests: fields.length
          ? [{ owner, kind: "question", question: { id: "ask", askedAt: 1, fields } }]
          : [],
      }}
      composer={{
        conversation: "c",
        draft,
        onDraftChange: setDraft,
        onSend: async (text) => {
          messages.push(text);
          setDraft(EMPTY_DRAFT);
        },
        running: true,
        onStop: async () => {},
        availability: { kind: "ready" },
        // As Matter opens a conversation: its box asks for the keys.
        focus: 1,
        attachments: { items: [], addFiles: ignore, remove: ignore },
      }}
    />
  );
}

async function show(start: MessageDraft = EMPTY_DRAFT, fields: QuestionField[] = [layout]) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost({})}>
        <Conversation start={start} fields={fields} />
      </ConversationHostContext.Provider>,
    ),
  );
  // The card arms before it takes an answer.
  await act(async () => vi.advanceTimersByTime(700));
}

test("while a question that takes the person's own words waits, the empty message box answers it", async () => {
  await show();
  const box = await messageBox(container);
  expect(box.placeholder).toBe("Or answer in your own words");
  // Nothing a message carries goes with an answer.
  expect(container.querySelector('[aria-haspopup="menu"].conversation-attach')).toBeNull();
  await writeIn(box, "A decay chain");
  await press(box, "Enter");
  expect(acts).toEqual([
    {
      op: "reply",
      question: "ask",
      reply: { action: "accept", content: { q0: { own: "A decay chain" } } },
    },
  ]);
  expect(messages).toEqual([]);
});

test("arriving over an empty box, the question takes the focus, and a letter typed there goes to the box", async () => {
  await show();
  const first = [...container.querySelectorAll("button")].find((each) =>
    each.textContent?.startsWith("Timeline"),
  );
  expect(document.activeElement).toBe(first);
  await act(async () => {
    first?.dispatchEvent(new KeyboardEvent("keydown", { key: "A", bubbles: true }));
  });
  expect(document.activeElement).toBe(await messageBox(container));
});

test("a message the person had begun stays theirs: it is never sent as the answer, and the box answers once it is empty", async () => {
  await show({ text: "Also check the tests", chips: [] });
  const box = await messageBox(container);
  expect(boxText(box)).toBe("Also check the tests");
  expect(box.placeholder).not.toBe("Or answer in your own words");
  expect(container.querySelector(".conversation-attach")).not.toBeNull();
  await press(box, "Enter");
  expect(messages).toEqual(["Also check the tests"]);
  expect(acts).toEqual([]);
  expect(box.placeholder).toBe("Or answer in your own words");
});

test("a question that takes no words of the person's own leaves the box a message box", async () => {
  const { own: _own, ...closed } = layout;
  await show(EMPTY_DRAFT, [closed as QuestionField]);
  const box = await messageBox(container);
  expect(box.placeholder).not.toBe("Or answer in your own words");
  await writeIn(box, "Hold on");
  await press(box, "Enter");
  expect(messages).toEqual(["Hold on"]);
  // A number in the card still answers it.
  const row = [...container.querySelectorAll("button")].find((each) =>
    each.textContent?.startsWith("Mind map"),
  );
  await act(async () => {
    row?.focus();
    row?.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
  });
  await act(async () => vi.advanceTimersByTime(PRESS_BEAT_MS));
  expect(acts).toEqual([
    { op: "reply", question: "ask", reply: { action: "accept", content: { q0: "Mind map" } } },
  ]);
});

test("a card holding the keys in one conversation leaves another conversation's box its own opening focus", async () => {
  await show();
  const asked = document.activeElement;
  expect(asked?.textContent?.startsWith("Timeline")).toBe(true);
  const other = document.createElement("div");
  document.body.append(other);
  const second = createRoot(other);
  await act(async () =>
    second.render(
      <ConversationHostContext.Provider value={conversationHost({})}>
        <Conversation start={EMPTY_DRAFT} fields={[]} label="Other" />
      </ConversationHostContext.Provider>,
    ),
  );
  expect(document.activeElement).toBe(await messageBox(other));
  await act(async () => second.unmount());
  other.remove();
});
