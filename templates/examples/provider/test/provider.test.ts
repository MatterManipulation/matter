import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { counter } from "../public/counter.js";

it.effect("serves its versioned counter", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    expect(yield* quark.call(counter.v1.add, { by: 2 })).toBe(2);
    expect(yield* quark.call(counter.v1.add, { by: -1 })).toBe(1);
    expect(yield* quark.call(counter.v1.read)).toBe(1);
  }),
);
