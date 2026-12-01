// The wait the shell shows while Matter starts, on Node with a test clock.
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { STARTING_SHOWN_MS, Starting } from "../src/shell/starting.ts";

/** Matter starting, from the shell's first moment, its wait kept in `said`. */
const starting = Effect.gen(function* () {
  const said: string[] = [];
  const wait = {
    show: Effect.sync(() => void said.push("shown")),
    hide: Effect.sync(() => void said.push("hidden")),
  };
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(Starting.layer(wait), scope);
  return { said, opened: Context.get(context, Starting), scope };
});

it.effect(
  "the wait shows two seconds into the start, not before, and goes as the window opens",
  () =>
    Effect.gen(function* () {
      const { said, opened } = yield* starting;
      yield* TestClock.adjust(STARTING_SHOWN_MS - 1);
      expect(said).toEqual([]);
      yield* TestClock.adjust(1);
      expect(said).toEqual(["shown"]);
      yield* opened.opened;
      yield* Effect.yieldNow;
      expect(said).toEqual(["shown", "hidden"]);
    }),
);

it.effect("a window that opens within two seconds shows no wait, then or later", () =>
  Effect.gen(function* () {
    const { said, opened } = yield* starting;
    yield* TestClock.adjust(STARTING_SHOWN_MS - 1);
    yield* opened.opened;
    yield* TestClock.adjust(STARTING_SHOWN_MS * 10);
    expect(said).toEqual([]);
  }),
);

it.effect("a start that ends without a window takes its wait away", () =>
  Effect.gen(function* () {
    const { said, scope } = yield* starting;
    yield* TestClock.adjust(STARTING_SHOWN_MS);
    yield* Scope.close(scope, Exit.void);
    expect(said).toEqual(["shown", "hidden"]);
  }),
);
