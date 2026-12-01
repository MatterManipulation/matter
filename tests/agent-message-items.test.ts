// A message from an agent or a quark keeps what it carries apart from its
// words: on the entry, as a person's message does; the frame an engine reads
// is built for the engine alone, byte for byte as it was.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import { catchUp } from "../src/agent/catch-up.ts";
import { contextText } from "../src/agent/context-text.ts";
import { said } from "../src/agent/engine-session/records.ts";
import { prompt } from "../src/agent/turns/state.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { ContextItem } from "../src/sdk/context-items.ts";
import { wholeFiles } from "./home.ts";
import { owner, quark, setup } from "./quark-session-harness.ts";

const files: ContextItem[] = [
  { kind: "file", path: "/work/shop/plan.md", title: "shop/plan.md" },
  { kind: "file", path: "/work/shop/notes.md", title: "shop/notes.md" },
];
const board = {
  quark: { id: "board", installation: "inst-b", title: "Board" },
  kind: "card",
  id: "c-1",
  title: "Launch",
};
const writer = { kind: "quark", quark: "Code", name: "Reviewer" } as const;
const carried = contextText({ context: files, gluons: [board] }) ?? "";

/** A quark's message as this change journals it: its words, its items apart. */
const kept: Extract<Entry, { kind: "matter" }> = {
  kind: "matter",
  id: "m1",
  at: 1,
  text: "Look at these",
  quark,
  writer,
  context: files,
  gluons: [board],
  delivery: { state: "accepted", turn: "t1" },
};
/** The same message as journalled before: the frame folded into its words. */
const folded: Extract<Entry, { kind: "matter" }> = {
  kind: "matter",
  id: "m1",
  at: 1,
  text: `Look at these\n\n${carried}`,
  quark,
  writer,
  delivery: { state: "accepted", turn: "t1" },
};

describe("a quark's message with items", () => {
  it.effect("keeps its files and gluons on the entry, and its words alone as its text", () =>
    Effect.gen(function* () {
      const { sessions, made, descriptor } = yield* setup();
      yield* sessions.get(owner("c1-builder"), descriptor, "t");
      yield* sessions.send(owner("c1-builder"), {
        id: "m1",
        text: "Look at these",
        from: { kind: "quark", writer },
        context: files,
        gluons: [board],
      });
      expect(made[0]?.fromMatterSent).toEqual([
        {
          kind: "matter",
          id: "m1",
          text: "Look at these",
          quark,
          writer,
          context: files,
          gluons: [board],
        },
      ]);
    }).pipe(Effect.provide(wholeFiles)),
  );

  test("its engine reads what it read before, byte for byte", () => {
    const now = prompt(kept);
    expect(now).toEqual(prompt(folded));
    expect(now).toEqual([
      {
        kind: "text",
        text: `The "Projects" quark passes on what the "Code" quark's agent "Reviewer" wrote:\nLook at these\n\n${carried}`,
      },
    ]);
  });

  test("a catch-up says its items once, and one journalled before reads as it did", () => {
    const now = catchUp([kept], true) ?? "";
    expect(now).toEqual(catchUp([folded], true));
    expect(now.split("Matter adds what came with this message:")).toHaveLength(2);
  });

  test("one with items and no words is still a message", () => {
    expect(said({ kind: "matter", id: "m2", text: "", quark, context: files })).toBe(true);
    expect(said({ kind: "matter", id: "m3", text: " ", quark })).toBe(false);
  });
});
