import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Pinned } from "../src/gluons.js";
import { notesService } from "../src/service.js";

it.effect("finds, describes, edits and removes distinct notes", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    const groceries = yield* quark.call(notesService.add, { title: "Groceries" });
    const taxes = yield* quark.agent.call(notesService.add, {
      title: "Taxes",
      text: "Due in April",
    });
    expect(yield* quark.call(Pinned.find, { query: "groc", limit: 1 })).toEqual({
      items: [{ id: groceries.id, title: "Groceries" }],
      more: false,
    });
    expect(yield* quark.call(Pinned.find, { limit: 1 })).toEqual({
      items: [{ id: taxes.id, title: "Taxes" }],
      more: true,
    });
    yield* quark.call(notesService.edit, {
      id: groceries.id,
      title: "Shop",
      text: "Milk\tfresh\nEggs",
    });
    expect(yield* quark.call(Pinned.describe, { id: groceries.id })).toEqual({
      title: "Shop",
      status: "Milk fresh",
    });
    yield* quark.call(notesService.remove, { id: groceries.id });
    expect((yield* Effect.flip(quark.call(notesService.remove, { id: groceries.id })))._tag).toBe(
      "NOTE_NOT_FOUND",
    );
    expect(yield* quark.call(Pinned.describe, { id: groceries.id })).toEqual({ gone: true });
    expect(
      yield* Effect.flip(quark.agent.call(notesService.note, { id: groceries.id })),
    ).toMatchObject({ code: "NOTE_NOT_FOUND" });
    expect(yield* quark.agent.call(notesService.note, { id: taxes.id })).toMatchObject({
      text: "Due in April",
    });
    yield* quark.restart;
    expect((yield* quark.read(notesService.state)).notes).toMatchObject([{ id: taxes.id }]);
  }),
);
