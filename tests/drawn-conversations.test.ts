import { expect, test } from "vitest";
import { drawnConversations } from "../src/renderer/drawn-conversations.ts";

const a = { kind: "quark", installation: "notes-1", key: "a" } as const;
const b = { kind: "quark", installation: "notes-1", key: "b" } as const;
const placeOfA = { view: "chat", params: { key: "a" } };

test("a window in front draws only the conversations it says it draws, and each is found again where it was drawn last", () => {
  const drawn = drawnConversations();
  const stop = drawn.drawn("quark:notes", a, placeOfA);
  expect(drawn.drawsIn("quark:notes", a)).toBe(true);
  // Another conversation of the same quark isn't in view there.
  expect(drawn.drawsIn("quark:notes", b)).toBe(false);
  expect(drawn.placeOf(b)).toBeUndefined();

  stop();
  expect(drawn.drawsIn("quark:notes", a)).toBe(false);
  // Gone from the window, it is found again at the place it was drawn.
  expect(drawn.placeOf(a)).toEqual(placeOfA);
});

test("a conversation drawn twice in one window stays drawn there until both stop", () => {
  const drawn = drawnConversations();
  const first = drawn.drawn("quark:notes", a, placeOfA);
  const second = drawn.drawn("quark:notes", a, placeOfA);
  first();
  expect(drawn.drawsIn("quark:notes", a)).toBe(true);
  second();
  expect(drawn.drawsIn("quark:notes", a)).toBe(false);
});
