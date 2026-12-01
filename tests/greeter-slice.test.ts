import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { Greeter } from "./fixtures/greeter/src/service.ts";

const greeter = { folder: "tests/fixtures/greeter" };

it.effect(
  "the window and an agent greet through one handler, and what it keeps outlasts a restart",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark(greeter);
      expect(yield* quark.read(Greeter.state)).toEqual({ greeting: "Hello", greeted: [] });
      expect(yield* quark.call(Greeter.greet, { name: "Ada" })).toBe("Hello, Ada!");
      yield* quark.restart;
      expect((yield* quark.read(Greeter.state)).greeted).toEqual(["Ada"]);
      expect(yield* quark.agent.call(Greeter.greet, { name: "Grace" })).toBe("Hello, Grace!");
      expect((yield* quark.read(Greeter.state)).greeted).toEqual(["Grace", "Ada"]);
    }),
);

it.effect("an input the method doesn't declare is refused before the quark sees it", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark(greeter);
    const refused = yield* Effect.flip(quark.call(Greeter.greet, { name: "" }));
    expect(refused._tag).toBe("INVALID_INPUT");
    expect((yield* quark.read(Greeter.state)).greeted).toEqual([]);
  }),
);
