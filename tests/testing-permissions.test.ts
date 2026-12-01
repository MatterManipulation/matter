import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { runQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/permission-probe/src/service.ts";

const folder = "tests/fixtures/permission-probe";

it.live("runQuark refuses entry while off and lets a handler without a card run on", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect((yield* Effect.flip(quark.call(Probe.hold, { confirm: false })))._tag).toBe(
      "PERMISSION_OFF",
    );
    expect(yield* quark.read(Probe.entered)).toEqual({ value: false });
    yield* quark.permit("ask", true);
    const held = yield* Effect.forkScoped(quark.call(Probe.hold, { confirm: false }));
    yield* quark.until(Probe.entered, ({ value }) => value);
    yield* quark.permit("ask", false);
    yield* quark.call(Probe.release);
    expect(yield* Fiber.join(held)).toBe("done");
  }),
);

it.live("runQuark refuses a card asked after its action went off", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder,
      permissions: { ask: true },
      answer: () => "confirmed",
    });
    const held = yield* Effect.forkScoped(Effect.flip(quark.call(Probe.hold, { confirm: true })));
    yield* quark.until(Probe.entered, ({ value }) => value);
    yield* quark.permit("ask", false);
    yield* quark.call(Probe.release);
    expect((yield* Fiber.join(held))._tag).toBe("PERMISSION_OFF");
    expect(quark.asked).toHaveLength(0);
  }),
);

it.live("runQuark refuses a yes after the action went off", () =>
  Effect.gen(function* () {
    const answer: Effect.Effect<"confirmed"> = Effect.gen(function* () {
      yield* quark.permit("ask", false).pipe(Effect.orDie);
      return "confirmed" as const;
    });
    const quark = yield* runQuark({ folder, permissions: { ask: true }, answer: () => answer });
    yield* quark.call(Probe.release);
    expect((yield* Effect.flip(quark.call(Probe.hold, { confirm: true })))._tag).toBe(
      "PERMISSION_OFF",
    );
    expect(quark.asked).toHaveLength(1);
  }),
);
