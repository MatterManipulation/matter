import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { readingService } from "../src/service.js";

it.effect("opens the selected entry", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    const { entries } = yield* quark.read(readingService.state);
    expect(entries.map((e) => e.id)).toEqual(["quarks", "views", "gluons"]);
    yield* quark.call(readingService.open, { id: "views" });
    expect(quark.opened).toEqual([{ view: "entry", props: { id: "views" } }]);
  }),
);
