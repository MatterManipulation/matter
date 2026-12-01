import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { counter } from "@matter/example-provider/counter";
import { runQuark, startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import definition from "../src/index.js";
import { Tally } from "../src/service.js";

it.effect("reads Counter's count", () =>
  Effect.gen(function* () {
    // A stand-in for Counter, through the contract this quark carries.
    const quark = yield* startQuark(definition, {
      provide: Layer.succeed(counter.v1, {
        availability: Stream.make("connected" as const),
        read: () => Effect.succeed(3),
        add: ({ by }) => Effect.succeed(3 + by),
      }),
    });
    expect(yield* quark.agent.call(Tally.total)).toBe(3);
  }),
);

it.effect("runs without Counter, and says it isn't there", () =>
  Effect.gen(function* () {
    const alone = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    expect(yield* Effect.flip(alone.agent.call(Tally.total))).toMatchObject({
      code: "DEPENDENCY_UNAVAILABLE",
    });
  }),
);
