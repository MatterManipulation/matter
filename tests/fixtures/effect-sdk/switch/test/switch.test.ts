import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Switch } from "../src/service.js";

it.effect("the window and an agent set one switch, which outlasts a restart", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark();
    yield* quark.call(Switch.set, { on: true });
    yield* quark.restart;
    expect(yield* quark.read(Switch.state)).toEqual({ on: true });
    yield* quark.agent.call(Switch.set, { on: false });
    expect(yield* quark.read(Switch.state)).toEqual({ on: false });
  }),
);
