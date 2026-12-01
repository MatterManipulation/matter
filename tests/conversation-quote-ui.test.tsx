// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { ContextItem } from "../src/sdk/context-items.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { drafted, layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // A test DOM has no layout: a selection's box is somewhere.
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const entries: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Why?",
    delivery: { state: "accepted", turn: "t" },
  },
  {
    kind: "reply",
    id: "r",
    at: 2,
    turn: "t",
    text: "The lockfile pins an old esbuild.",
    agent: { id: "claude", name: "Claude" },
  },
];
const ignore = () => {};

test("a passage selected in an answer can be quoted into the next message, and goes with it", async () => {
  const sent: { text: string; quoted: readonly ContextItem[] | undefined }[] = [];
  /** The conversation's owner, keeping the draft and clearing it once it took the message. */
  function Host() {
    const [draft, setDraft] = useState(drafted("Is that safe to bump?"));
    return (
      <AgentConversationView
        label="Conversation"
        transcript={{ entries, name: "Claude", onOpenLink: ignore, onOpenAttachment: ignore }}
        composer={{
          conversation: "c",
          draft,
          onDraftChange: setDraft,
          onSend: async (text, quoted) => {
            sent.push({ text, quoted });
            setDraft(EMPTY_DRAFT);
          },
          running: false,
          onStop: async () => {},
          availability: { kind: "ready" },
        }}
      />
    );
  }
  await act(async () => root.render(<Host />));
  const answer = [...container.querySelectorAll("p")].find((p) =>
    p.textContent?.includes("pins an old esbuild"),
  );
  const words = answer?.firstChild;
  if (!words) throw new Error("No answer text");
  await act(async () => {
    const range = document.createRange();
    range.setStart(words, 4);
    range.setEnd(words, 12);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    container
      .querySelector('[role="log"]')
      ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  const quote = [...container.querySelectorAll("button")].find((b) => b.textContent === "Quote");
  if (!quote) throw new Error("No Quote button over the selection");
  await act(async () => quote.click());
  // The passage is a chip over the box.
  const chips = () => container.querySelector('[aria-label="Attached"]')?.textContent ?? "";
  expect(chips()).toContain("lockfile");
  const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
  if (!send) throw new Error("No send button");
  await act(async () => send.click());
  expect(sent).toEqual([
    {
      text: "Is that safe to bump?",
      // It names the answer it came from, by its record.
      quoted: [{ kind: "text", title: "Claude: lockfile", text: "lockfile", source: "r" }],
    },
  ]);
  expect(chips()).not.toContain("lockfile");
});

test("a sent quote takes the person back to the passage it came from, and says when its answer is gone", async () => {
  const claude = { id: "claude", name: "Claude" };
  const said: AgentEntry[] = [
    ...entries.slice(0, 1),
    {
      kind: "reply",
      id: "r1",
      at: 2,
      turn: "t",
      text: "The lockfile pins an old esbuild.",
      agent: claude,
    },
    {
      kind: "tool",
      id: "c1",
      at: 3,
      turn: "t",
      title: "Read pnpm-lock.yaml",
      status: "completed",
      agent: claude,
    },
    { kind: "reply", id: "r2", at: 4, turn: "t", text: "Bump it.", agent: claude },
    { kind: "turn", id: "t", at: 5, outcome: "completed" },
    {
      kind: "message",
      id: "m2",
      at: 6,
      from: { kind: "person" },
      text: "Is that safe?",
      delivery: { state: "accepted", turn: "t2" },
      context: [
        { kind: "text", title: "Claude: lockfile pins", text: "lockfile pins", source: "r1" },
        { kind: "text", title: "Claude: an answer", text: "an answer since gone", source: "r0" },
      ],
    } as AgentEntry,
  ];
  await act(async () =>
    root.render(
      <AgentConversationView
        label="Conversation"
        transcript={{ entries: said, name: "Claude", onOpenLink: ignore, onOpenAttachment: ignore }}
        composer={{
          conversation: "c",
          draft: EMPTY_DRAFT,
          onDraftChange: ignore,
          onSend: async () => {},
          running: false,
          onStop: async () => {},
          availability: { kind: "ready" },
        }}
      />,
    ),
  );
  const log = () => container.querySelector('[role="log"]')?.textContent ?? "";
  // Its answer folded into the turn's steps.
  expect(log()).not.toContain("pins an old esbuild");
  const chip = (name: string) => {
    const found = [...container.querySelectorAll("button")].find((each) =>
      each.textContent?.includes(name),
    );
    if (!found) throw new Error(`No quote ${name}`);
    return found;
  };
  await act(async () => chip("lockfile pins").click());
  expect(log()).toContain("The lockfile pins an old esbuild.");
  const gone = chip("an answer since gone");
  expect(gone.closest("li")?.querySelector('[role="status"]')).toBeNull();
  await act(async () => gone.click());
  expect(gone.closest("li")?.querySelector('[role="status"]')).not.toBeNull();
});
