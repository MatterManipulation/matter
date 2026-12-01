import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Keyed } from "../src/service.js";

it.effect("a missing required key holds its allowed action", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
    });
    expect(quark.setup).toHaveLength(1);
    expect((yield* Effect.flip(quark.permit("use-key", true)))._tag).toBe("PERMISSION_NEEDS_SETUP");

    yield* quark.call(Keyed.forgetKey);
    expect(quark.setup).toHaveLength(1);
  }),
);

it.effect("a saved required key clears setup and permits a request", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      secrets: { key: "secret-1" },
    });
    expect(quark.setup).toEqual([]);
    yield* quark.permit("use-key", true);
    expect(yield* quark.agent.call(Keyed.request)).toBe("The service answered.");
    yield* quark.call(Keyed.forgetKey);
    expect(quark.setup).toHaveLength(1);
  }),
);
