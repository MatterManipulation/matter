import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { errorOf, recover } from "../src/sdk/build/effects.ts";

it.effect("build recovery never changes cancellation into an answer", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(Effect.interrupt.pipe(recover(() => Effect.succeed("absent"))));
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  }),
);

it.effect("a cleanup defect keeps its words when the body also refused", () =>
  Effect.gen(function* () {
    const cleanup = new Error("the scratch folder could not be removed");
    const exit = yield* Effect.exit(
      Effect.fail("refused").pipe(Effect.ensuring(Effect.die(cleanup))),
    );
    expect(Exit.isFailure(exit) && errorOf(exit.cause)).toBe(cleanup);
  }),
);
