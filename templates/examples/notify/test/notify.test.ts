import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark, startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import definition from "../src/index.js";
import { Reminders } from "../src/service.js";

it.effect("notifies once for reminders due together", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    yield* quark.agent.call(Reminders.remind, { title: "Water", inMinutes: 1 });
    yield* quark.agent.call(Reminders.remind, { title: "Stretch", inMinutes: 1 });
    yield* TestClock.adjust("1 minute");
    yield* quark.until(Reminders.state, (s) => s.due.length === 0);
    expect(quark.notified).toEqual([{ title: "2 reminders", body: "Water, Stretch" }]);
  }),
);

it.effect("a reminder due now notifies and leaves the due list", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    yield* quark.agent.call(Reminders.remind, { title: "Walk", inMinutes: 0 });
    expect(quark.notified).toEqual([{ title: "Walk", key: "Walk" }]);
    expect(yield* quark.read(Reminders.state)).toEqual({ due: [] });
  }),
);
