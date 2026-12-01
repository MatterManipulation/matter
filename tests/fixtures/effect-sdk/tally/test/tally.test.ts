import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Counter } from "../../provider/public/counter.js";
import { Tally } from "../src/index.js";

it.effect("reads Counter's count through its contract", () =>
  Effect.gen(function* () {
    // Resolves once its providers are connected.
    const quark = yield* runQuark({ providers: ["../provider"] });
    yield* quark.call(Counter.v1.add, { by: 3 });
    expect(yield* quark.agent.call(Tally.total)).toBe(3);
  }),
);

it.effect("without Counter, it runs and says the count is unavailable", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark();
    expect(yield* Effect.flip(quark.agent.call(Tally.total))).toMatchObject({
      _tag: "DEPENDENCY_UNAVAILABLE",
    });
  }),
);
