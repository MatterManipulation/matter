import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { GluonState } from "../src/sdk/gluons.ts";
import { runQuark } from "../src/testing/index.ts";
import { notesService } from "../templates/examples/gluons/src/service.ts";

it.live("searches stamp the owner and watches follow edits and removal", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "templates/examples/gluons" });
    const note = yield* quark.call(notesService.add, { title: "Garden", text: "Seeds" });
    const page = yield* quark.searchGluons("example-gluons", { query: "Garden", limit: 10 });
    expect(page.items).toHaveLength(1);
    const ref = page.items[0];
    expect(ref).toMatchObject({
      id: note.id,
      kind: "pinned-note",
      quark: { id: "example-gluons" },
    });
    if (!ref) return yield* Effect.die(new Error("No gluon"));
    const heard = yield* Queue.unbounded<GluonState | null>();
    yield* quark.watchGluon(ref, (state) => {
      Queue.offerUnsafe(heard, state);
    });
    expect(yield* Queue.take(heard)).toMatchObject({
      type: "described",
      description: { title: "Garden" },
    });
    yield* quark.call(notesService.edit, { id: note.id, title: "Orchard", text: "Trees" });
    expect(yield* Queue.take(heard)).toMatchObject({
      type: "described",
      description: { title: "Orchard" },
    });
    yield* quark.call(notesService.remove, { id: note.id });
    expect(yield* Queue.take(heard)).toEqual({ type: "gone" });
    expect((yield* quark.searchGluons("example-gluons", { limit: 10 })).items).toEqual([]);
  }),
);
