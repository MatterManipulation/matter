import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/runner-probe/src/service.ts";

it.effect("a refused field keeps the person's correction and the agent's shape advice", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    expect(yield* quark.call(Probe.dayOff, { day: "2026-11-12" })).toBe("2026-11-12");
    const refused = yield* Effect.flip(quark.call(Probe.dayOff, { day: "2026-11-99" }));
    expect(refused).toMatchObject({
      _tag: "INVALID_INPUT",
      message: "day: Use a date like 2026-11-12.",
      agentGuidance: "Give the input in the shape the method declares.",
    });
    expect(refused).not.toHaveProperty("guidance");
  }),
);
