// @vitest-environment jsdom
// A sent message's turn, drawn from the press: one live row under it, the
// same element as it says "Sending", "Starting", then that the turn works,
// and never the turn before brought back to life.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { turnActivity } from "../src/ui/conversation/outbox.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const AGENT = { id: "claude", name: "Claude" };
/** A turn that ran and ended, ten minutes ago. */
const before: AgentEntry[] = [
  {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "First",
    delivery: { state: "accepted", turn: "t1" },
  },
  { kind: "start", id: "s1", at: 2, turn: "t1" },
  { kind: "reply", id: "r1", at: 3, turn: "t1", text: "Done before." },
  { kind: "turn", id: "t1", at: 4, outcome: "completed" },
];
/** The person's next message as the journal holds it at each step of a
 * Send (`turn-starting-join.test.ts`). */
const next = (delivery: Extract<AgentEntry, { kind: "message" }>["delivery"]): AgentEntry => ({
  kind: "message",
  id: "m2",
  at: Date.now(),
  from: { kind: "person" },
  text: "Next",
  delivery,
});
const START: AgentEntry = { kind: "start", id: "s2", at: Date.now(), turn: "t2" };

const draw = (entries: AgentEntry[], kept: ReadonlySet<string>, running: boolean) => {
  const active = turnActivity(entries, kept, { running, waiting: [], connection: "ready" }, AGENT);
  return act(async () =>
    root.render(
      <AgentConversationView
        label="Conversation"
        allowedActions={false}
        transcript={{
          entries,
          ...(active ? { active } : {}),
          name: "Claude",
          onOpenLink() {},
          onOpenAttachment() {},
        }}
        composer={{
          conversation: "turn-starting",
          draft: { text: "", chips: [] },
          availability: { kind: "ready" },
          onDraftChange() {},
          async onSend() {},
        }}
      />,
    ),
  );
};
/** What an element says, as a person reads it: nothing hidden from them. */
const said = (element: Element | null | undefined) => {
  const copy = element?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll('[aria-hidden="true"]') ?? []) hidden.remove();
  return copy?.textContent ?? null;
};
/** The rows whose agent says it works now. */
const working = () =>
  [...container.querySelectorAll('[role="status"][aria-label="Working"]')].map((sign) =>
    sign.closest("section"),
  );

test("from the press, one live row under the message says Sending, then Starting through the queue and the engine's start, then that its turn works, the same row throughout", async () => {
  const kept = new Set(["m2"]);
  await draw([...before, next({ state: "sending" })], new Set(), false);
  const [row] = working();
  expect(working()).toHaveLength(1);
  expect(said(row)).toBe("Sending");
  await draw([...before, next({ state: "queued", position: [1] })], kept, false);
  expect(working()).toEqual([row]);
  expect(said(row)).toBe("Starting");
  await draw([...before, next({ state: "queued", position: [1] })], kept, true);
  expect(working()).toEqual([row]);
  expect(said(row)).toBe("Starting");
  await draw([...before, next({ state: "sending", turn: "t2" })], kept, true);
  expect(working()).toEqual([row]);
  expect(said(row)).toBe("Starting");
  // The engine began it: the same row says the turn works, on its own clock.
  await draw([...before, next({ state: "sending", turn: "t2" }), START], kept, true);
  expect(working()).toEqual([row]);
  expect(said(row)).toMatch(/^Working for 0sThinking$/);
});
