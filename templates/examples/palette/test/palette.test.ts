import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Documents } from "../src/service.js";

it.effect("the document opens from the palette and its action archives it", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    expect(quark.palette.entries[0]).toMatchObject({
      id: "document:welcome",
      detail: "Getting started",
    });
    yield* quark.palette.run("document:welcome");
    expect(quark.opened).toContainEqual({ view: "document", props: { id: "welcome" } });
    yield* quark.palette.run("document:welcome", "archive");
    expect(yield* quark.read(Documents.state)).toEqual({ archived: true });
    expect(quark.palette.entries).toEqual([]);
  }),
);
