import { expect, test } from "vitest";
import {
  DRAFTS_KEPT,
  keepAttached,
  keepDraft,
  keptAttached,
  keptDraft,
} from "../src/ui/conversation/kept-drafts.ts";
import { HERE } from "./window-fixture.ts";

/** Browser storage, as a window has it. */
function storage() {
  const items = new Map<string, string>();
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}
const matter = { kind: "matter" } as const;
const writer = { kind: "quark", installation: "inst", key: "writer" } as const;

test("a draft's words, quotes and paths come back after a restart, per conversation; its files and gluons don't", () => {
  const kept = storage();
  keepDraft(
    HERE,
    matter,
    {
      text: "Compare these",
      chips: [
        {
          kind: "quote",
          id: "q1",
          quote: { kind: "text", title: "Claude: the plan", text: "the plan" },
        },
        {
          kind: "path",
          id: "/work/a.ts",
          item: { kind: "file", path: "/work/a.ts", title: "a.ts" },
        },
        { kind: "file", id: "attachment-1" },
        { kind: "gluon", id: "notes:n1" },
      ],
    },
    1,
    kept,
  );
  keepDraft(HERE, writer, { text: "Other words", chips: [] }, 2, kept);
  expect(keptDraft(HERE, matter, kept)).toEqual({
    text: "Compare these",
    chips: [
      {
        kind: "quote",
        id: "q1",
        quote: { kind: "text", title: "Claude: the plan", text: "the plan" },
      },
      { kind: "path", id: "/work/a.ts", item: { kind: "file", path: "/work/a.ts", title: "a.ts" } },
    ],
  });
  expect(keptDraft(HERE, writer, kept).text).toBe("Other words");
  // Sent, or cleared, it leaves nothing.
  keepDraft(HERE, matter, { text: "", chips: [] }, 3, kept);
  expect(keptDraft(HERE, matter, kept)).toEqual({ text: "", chips: [] });
  expect(kept.items.size).toBe(1);
});

test("a side question's draft ends with it, and one that can't be read starts empty", () => {
  const kept = storage();
  const side = { kind: "side", side: "1".repeat(32) } as const;
  keepDraft(HERE, side, { text: "Why?", chips: [] }, 1, kept);
  expect(kept.items.size).toBe(0);
  kept.setItem("matter:ui:draft:v1:matter", '{"text":5}');
  expect(keptDraft(HERE, matter, kept)).toEqual({ text: "", chips: [] });
});

test("past the drafts kept, the one written longest ago goes", () => {
  const kept = storage();
  for (let index = 0; index <= DRAFTS_KEPT; index++)
    keepDraft(
      HERE,
      { kind: "quark", installation: "inst", key: `a${index}` },
      { text: "x", chips: [] },
      index,
      kept,
    );
  expect(kept.items.size).toBe(DRAFTS_KEPT);
  expect(keptDraft(HERE, { kind: "quark", installation: "inst", key: "a0" }, kept).text).toBe("");
  expect(keptDraft(HERE, { kind: "quark", installation: "inst", key: "a1" }, kept).text).toBe("x");
});

test("evicting a draft removes its attached record even with a corrupt entry in storage", () => {
  const kept = storage();
  kept.setItem("matter:ui:draft:v1:broken", "{");
  kept.setItem("matter:ui:attached:v1:broken", "{}");
  keepAttached(HERE, writer, { files: ["lost.pdf"], gluons: [] }, kept);
  keepDraft(HERE, writer, { text: "old", chips: [] }, 0, kept);
  for (let index = 0; index < DRAFTS_KEPT; index++)
    keepDraft(
      HERE,
      { kind: "quark", installation: "inst", key: `new${index}` },
      { text: "new", chips: [] },
      index + 1,
      kept,
    );
  expect(keptDraft(HERE, writer, kept).text).toBe("");
  expect(keptAttached(HERE, writer, kept).files).toEqual([]);
  expect(kept.getItem("matter:ui:attached:v1:broken")).toBeNull();
});

test("a draft for a conversation a quark hasn't started is kept apart from its agent's under the same key", () => {
  const kept = storage();
  const agent = { kind: "quark", installation: "inst", key: "start" } as const;
  const fresh = { kind: "new", installation: "inst", draft: "start" } as const;
  keepDraft(HERE, agent, { text: "To the agent", chips: [] }, 1, kept);
  keepDraft(HERE, fresh, { text: "To start one", chips: [] }, 2, kept);
  expect(keptDraft(HERE, agent, kept).text).toBe("To the agent");
  expect(keptDraft(HERE, fresh, kept).text).toBe("To start one");
});

test("a draft too long to send isn't kept through a restart, and no older one comes back in its place", () => {
  const kept = storage();
  keepDraft(HERE, matter, { text: "An older draft", chips: [] }, 1, kept);
  keepDraft(HERE, matter, { text: "a".repeat(200_001), chips: [] }, 2, kept);
  expect(keptDraft(HERE, matter, kept).text).toBe("");
});
