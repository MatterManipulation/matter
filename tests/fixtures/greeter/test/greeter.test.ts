import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Greeter } from "../src/service.js";

it.effect(
  "the window and an agent greet through one handler, and the greeted outlast a restart",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark();
      expect(yield* quark.call(Greeter.greet, { name: "Ada" })).toBe("Hello, Ada!");
      yield* quark.restart;
      expect((yield* quark.read(Greeter.state)).greeted).toEqual(["Ada"]);
      expect(yield* quark.agent.call(Greeter.greet, { name: "Grace" })).toBe("Hello, Grace!");
      expect((yield* quark.read(Greeter.state)).greeted).toEqual(["Grace", "Ada"]);
    }),
);
