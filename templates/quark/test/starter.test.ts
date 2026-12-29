import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { List } from "../src/service.js";

it.effect("the window and agents change one list, which the quark keeps in its data folder", () =>
  Effect.gen(function* () {
    // This quark's folder, wherever the tests run from, with a list kept from before.
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      data: {
        // A stored file is its version, 1 here, and its data. This fixture is
        // plain data: it stringifies.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        "list.json": JSON.stringify({
          version: 1,
          data: {
            items: [{ id: "kept", title: "Kept", done: false, at: "2026-01-01T00:00:00.000Z" }],
          },
        }),
      },
    });
    // The window adds one and ticks it off; an agent adds another.
    const added = yield* quark.call(List.add, { title: "From the window" });
    yield* quark.call(List.setDone, { ids: [added.id], done: true });
    yield* quark.agent.call(List.add, { title: "From an agent" });
    expect(yield* quark.agent.call(List.items)).toMatchObject([
      { title: "From an agent", done: false },
      { title: "From the window", done: true },
      { title: "Kept" },
    ]);
    // A malformed file must still fail this test with JSON's own error.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const kept = JSON.parse(
      yield* Effect.promise(() => readFile(join(quark.dataDir, "list.json"), "utf8")),
    );
    expect(kept.data.items).toHaveLength(3);
  }),
);

it.effect("a title must say something, and its length counts characters as people see them", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    // A blank title is refused as input, not left to fail as a bug.
    const blank = yield* Effect.result(quark.agent.call(List.add, { title: "   " }));
    expect(blank).toMatchObject({ _tag: "Failure", failure: { code: "INVALID_INPUT" } });
    // Two hundred emoji are two hundred characters.
    const emoji = "😀".repeat(200);
    expect(yield* quark.agent.call(List.add, { title: emoji })).toMatchObject({ title: emoji });
  }),
);

it.effect(
  "each item is in Matter's search: found by its title, it opens the list, and its action ticks it off",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
      const added = yield* quark.call(List.add, { title: "Buy milk" });
      expect(quark.palette.entries).toMatchObject([
        { id: added.id, title: "Buy milk", kind: "Item" },
      ]);
      yield* quark.palette.run(added.id);
      expect(quark.opened).toContainEqual({ view: "list", props: {} });
      yield* quark.palette.run(added.id, "done");
      expect(yield* quark.call(List.items)).toMatchObject([{ title: "Buy milk", done: true }]);
      yield* quark.call(List.remove, { ids: [added.id] });
      expect(quark.palette.entries).toEqual([]);
    }),
);

it.effect("missing items fail without half-applying the change", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    const item = yield* quark.call(List.add, { title: "Still here" });
    const checked = yield* Effect.result(
      quark.call(List.setDone, { ids: [item.id, "missing"], done: true }),
    );
    expect(checked).toMatchObject({ _tag: "Failure", failure: { _tag: "ITEM_GONE" } });
    const removed = yield* Effect.result(quark.call(List.remove, { ids: [item.id, "missing"] }));
    expect(removed).toMatchObject({ _tag: "Failure", failure: { _tag: "ITEM_GONE" } });
    expect(yield* quark.call(List.items)).toMatchObject([{ id: item.id, done: false }]);
  }),
);

it.effect("two removals of one item leave one visible failure", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    const item = yield* quark.call(List.add, { title: "One item" });
    const results = yield* Effect.all(
      [
        Effect.result(quark.call(List.remove, { ids: [item.id] })),
        Effect.result(quark.call(List.remove, { ids: [item.id] })),
      ],
      { concurrency: 2 },
    );
    expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
    expect(results.filter((result) => result._tag === "Failure")).toMatchObject([
      { failure: { _tag: "ITEM_GONE" } },
    ]);
    expect(yield* quark.call(List.items)).toEqual([]);
  }),
);

it.effect("an agent marks items done and removes them in one call, as the window does", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    const first = yield* quark.agent.call(List.add, { title: " Buy milk " });
    const second = yield* quark.agent.call(List.add, { title: "Walk dog" });
    yield* quark.agent.call(List.setDone, { ids: [first.id], done: true });
    // Marking both done keeps the one already done checked.
    yield* quark.agent.call(List.setDone, { ids: [first.id, second.id], done: true });
    expect(yield* quark.agent.call(List.items)).toMatchObject([
      { title: "Walk dog", done: true },
      { title: "Buy milk", done: true },
    ]);
    expect(yield* quark.agent.describe(List.remove, { ids: [first.id] })).toBe("Remove 1 item");
    expect(yield* quark.agent.describe(List.remove, { ids: [first.id, second.id] })).toBe(
      "Remove 2 items",
    );
    yield* quark.agent.call(List.remove, { ids: [first.id, second.id] });
    expect(yield* quark.agent.call(List.items)).toEqual([]);
  }),
);
