// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import {
  conversationPlace,
  forgetKeptPlaces,
  PLACE_WRITE_MS,
  PLACES_KEPT,
} from "../src/ui/conversation/place.ts";
import { FOLDS_KEPT } from "../src/ui/conversation/place-schema.ts";
import { HERE } from "./window-fixture.ts";

const quark = (key: string, record = "r1"): ConversationAddress => ({
  kind: "quark",
  installation: "i".repeat(32),
  key,
  record,
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  forgetConversations();
  forgetKeptPlaces();
  vi.useRealTimers();
});

/** Matter started again: its window keeps only what window storage holds. */
const restart = () => forgetConversations();
const leave = (owner: ConversationAddress, row: string, folds: [string, boolean][] = []) => {
  const place = conversationPlace(HERE, owner);
  for (const [key, open] of folds) place.folds.set(key, open);
  place.scroll = { row, above: 12 };
  place.changed?.();
};

test("a conversation's place comes back after a restart, for that life of it only", () => {
  leave(quark("chat"), "row-7", [["turn:a", true]]);
  // Kept by every window drawing it at once, and written after the person stops.
  expect(conversationPlace(HERE, quark("chat")).scroll).toEqual({ row: "row-7", above: 12 });
  vi.advanceTimersByTime(PLACE_WRITE_MS);
  restart();
  expect(conversationPlace(HERE, quark("chat")).scroll).toEqual({ row: "row-7", above: 12 });
  expect([...conversationPlace(HERE, quark("chat")).folds]).toEqual([["turn:a", true]]);
  // The same agent's conversation started again opens at its end.
  expect(conversationPlace(HERE, quark("chat", "r2")).scroll).toBeUndefined();
});

test("a helper's place is its own, apart from Matter's, and comes back after a restart", () => {
  const helper: ConversationAddress = {
    kind: "helper",
    parent: { kind: "matter" },
    helper: "h".repeat(32),
  };
  leave({ kind: "matter" }, "matter-row");
  leave(helper, "helper-row");
  vi.advanceTimersByTime(PLACE_WRITE_MS);
  restart();
  expect(conversationPlace(HERE, { kind: "matter" }).scroll?.row).toBe("matter-row");
  expect(conversationPlace(HERE, helper).scroll?.row).toBe("helper-row");
});

test("a window that closes before the write keeps its latest place", () => {
  leave({ kind: "matter" }, "first");
  leave({ kind: "matter" }, "latest");
  window.dispatchEvent(new Event("pagehide"));
  restart();
  expect(conversationPlace(HERE, { kind: "matter" }).scroll?.row).toBe("latest");
});

test("a side question's place lasts only while the window runs", () => {
  const side: ConversationAddress = { kind: "side", side: "s".repeat(32) };
  leave(side, "row");
  vi.advanceTimersByTime(PLACE_WRITE_MS);
  expect(conversationPlace(HERE, side).scroll?.row).toBe("row");
  restart();
  expect(conversationPlace(HERE, side).scroll).toBeUndefined();
});

test("places and folds are bounded: the conversation left longest ago and the first folds touched go", () => {
  for (let index = 0; index <= PLACES_KEPT; index++) {
    vi.setSystemTime(1_000 + index);
    leave(quark(`chat-${index}`), "row");
    vi.advanceTimersByTime(PLACE_WRITE_MS);
  }
  const many = Array.from({ length: FOLDS_KEPT + 3 }, (_, index): [string, boolean] => [
    `step:${index}`,
    true,
  ]);
  leave(quark("chat-1"), "row", many);
  vi.advanceTimersByTime(PLACE_WRITE_MS);
  restart();
  expect(conversationPlace(HERE, quark("chat-0")).scroll).toBeUndefined();
  expect(conversationPlace(HERE, quark(`chat-${PLACES_KEPT}`)).scroll?.row).toBe("row");
  const folds = [...conversationPlace(HERE, quark("chat-1")).folds.keys()];
  expect(folds).toHaveLength(FOLDS_KEPT);
  expect(folds[0]).toBe("step:3");
});

test("an unreadable or unwritable place costs only the place", () => {
  localStorage.setItem("matter:ui:place:v1:matter", '{"folds":"not a list"');
  expect(conversationPlace(HERE, { kind: "matter" }).scroll).toBeUndefined();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  leave({ kind: "matter" }, "row");
  expect(() => vi.advanceTimersByTime(PLACE_WRITE_MS)).not.toThrow();
  expect(conversationPlace(HERE, { kind: "matter" }).scroll?.row).toBe("row");
});
