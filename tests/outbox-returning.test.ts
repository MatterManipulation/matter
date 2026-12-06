// What Stop gives back of the person's goes back into the box that sent it,
// not into whichever box asks first: a second window on the same
// conversation (the thread's own computer showing it too) hears the journal
// sooner, and its box would take the words where the person never looks.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TakenBack } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { outboxOf } from "../src/ui/conversation/outbox.ts";

const PLACE = { kind: "matter" } as const;
const carry = () => ({ files: [], gluons: [], missing: [] });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const returning = (id: string, text: string, at: number): AgentEntry =>
  ({
    kind: "message",
    id,
    at,
    from: { kind: "person" },
    text,
    delivery: { state: "returning" },
  }) as AgentEntry;

/** Main's take-back: the first box to ask has the words, any other none. */
function takes(words: Record<string, string>) {
  const taken = new Set<string>();
  return async (id: string): Promise<TakenBack | undefined> => {
    if (taken.has(id)) return undefined;
    taken.add(id);
    return { text: words[id] ?? "" };
  };
}

test("the box that sent a message has it back after Stop, though another window's box hears first", async () => {
  // Two pages showing one conversation: each page keeps its own outboxes.
  const sender = outboxOf("page-that-sent", PLACE);
  const other = outboxOf("page-also-showing", PLACE);
  sender.add({ message: { id: "m1", text: "Ship it" }, at: 1, standing: { state: "waiting" } });
  await sender.deliver("m1", async () => ({ ok: true }), carry);
  const take = takes({ m1: "Ship it" });
  const entries = [returning("m1", "Ship it", 1)];
  // The other window hears the journal first.
  other.returning(entries, take, carry);
  sender.returning(entries, take, carry);
  await vi.runAllTimersAsync();
  expect(sender.held.draft.text).toBe("Ship it");
  expect(other.held.draft.text).toBe("");
});

test("words no open box sent go back into a box that asks, after the sender's box had its chance", async () => {
  const box = outboxOf("page-alone", PLACE);
  box.returning([returning("m2", "Look at this", 2)], takes({ m2: "Look at this" }), carry);
  await vi.advanceTimersByTimeAsync(0);
  expect(box.held.draft.text).toBe("");
  await vi.runAllTimersAsync();
  expect(box.held.draft.text).toBe("Look at this");
});
