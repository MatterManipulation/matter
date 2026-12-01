// Work a quark forks for its run, as Matter's process runs it (`runLayer`,
// through startQuark): nothing waits on it, so what it fails with must not
// vanish, however it was forked.

import { expect, it } from "@effect/vitest";
import { CodedError, defineService } from "@matter/sdk";
import { defineQuark, implement, Person, Poller, Quark, State } from "@matter/sdk/backend";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { startQuark } from "../src/testing/index.ts";

const Lamp = defineService("lamp", {
  lit: Schema.Struct({ times: Schema.Int }),
  lightLater: {},
  breakLater: {},
});
class Unplugged extends CodedError<Unplugged>()("UNPLUGGED", { message: "It was unplugged." }) {}

const definition = defineQuark({
  services: [Lamp],
  start: Effect.gen(function* () {
    const lit = yield* State.memory(Lamp.lit, { times: 0 });
    const soon = Effect.sleep("1 minute");
    return [
      implement(Lamp, {
        lit,
        lightLater: () =>
          Quark.background(
            Effect.andThen(
              soon,
              lit.change((draft) => void draft.times++),
            ),
          ).pipe(Effect.asVoid),
        breakLater: () =>
          Quark.background(Effect.andThen(soon, new Unplugged())).pipe(Effect.asVoid),
      }),
    ];
  }),
});

it.effect("forked work that fails is in the quark's log, and the quark runs on", () => {
  const logged: string[] = [];
  return Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    yield* quark.call(Lamp.breakLater);
    yield* TestClock.adjust("1 minute");
    expect(logged).toEqual(["Work the quark forked failed: UNPLUGGED"]);
    // Only that work ended: the run forks and works as before.
    yield* quark.call(Lamp.lightLater);
    yield* TestClock.adjust("1 minute");
    expect(yield* quark.read(Lamp.lit)).toEqual({ times: 1 });
  }).pipe(
    Effect.provide(
      Logger.layer([
        Logger.make(({ message, cause }) => {
          const failure = cause.reasons.find((reason) => reason._tag === "Fail")?.error;
          logged.push(`${[message].flat()[0]}: ${(failure as { _tag?: string })?._tag}`);
        }),
      ]),
    ),
  );
});

/** What the quark's log says of a defect: the line and the defect's words. */
const defects = (logged: string[]) =>
  Logger.layer([
    Logger.make(({ message, cause }) => {
      for (const reason of cause.reasons)
        if (reason._tag === "Die")
          logged.push(`${[message].flat()[0]}: ${(reason.defect as Error).message}`);
    }),
  ]);

const Publisher = defineService("publisher", {
  joinBroken: {},
  forkBroken: {},
});

it.effect("a checkNow defect is logged once by the quark's fiber-death boundary", () => {
  const logged: Cause.Cause<unknown>[] = [];
  return Effect.gen(function* () {
    const defect = new Error("The check broke.");
    yield* startQuark(
      defineQuark({
        services: [Publisher],
        start: Effect.gen(function* () {
          const checkNow = yield* Poller.every(
            "1 hour",
            Effect.andThen(Effect.sleep("1 second"), Effect.die(defect)),
          );
          yield* Quark.background(checkNow);
          return [
            implement(Publisher, {
              joinBroken: () => Effect.void,
              forkBroken: () => Effect.void,
            }),
          ];
        }),
      }),
    );
    yield* TestClock.adjust("1 second");
    expect(logged).toHaveLength(1);
    expect(logged[0]?.reasons).toEqual([expect.objectContaining({ _tag: "Die", defect })]);
  }).pipe(Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])));
});

// As Browser's publisher was forked: plain `forkScoped` in its start, whose
// defect nobody reads.
const publishing = defineQuark({
  services: [Publisher],
  start: Effect.gen(function* () {
    yield* Effect.forkScoped(
      Effect.andThen(Effect.sleep("1 minute"), Effect.die(new Error("The write was refused."))),
    );
    // Ended with the run, before it ever fails.
    yield* Effect.forkScoped(
      Effect.andThen(Effect.sleep("1 hour"), Effect.die(new Error("Never reached."))),
    );
    return [
      implement(Publisher, {
        // A child joined, whose defect its parent dies of too.
        joinBroken: () =>
          Effect.forkChild(Effect.die(new Error("The child broke."))).pipe(
            Effect.flatMap(Fiber.join),
          ),
        forkBroken: () =>
          Quark.background(Effect.die(new Error("The fork broke."))).pipe(Effect.asVoid),
      }),
    ];
  }),
});

it.effect(
  "a defect in work the quark forked itself is in its log once, and an interrupt is not",
  () => {
    const logged: string[] = [];
    return Effect.gen(function* () {
      const quark = yield* startQuark(publishing);
      yield* TestClock.adjust("1 minute");
      expect(logged).toEqual(["A fiber of the quark's died: The write was refused."]);
      // The run's end interrupts the other: nothing failed.
      yield* quark.restart;
      expect(logged).toHaveLength(1);
      // Joined, its defect ends two fibers and is written once.
      yield* Effect.exit(quark.call(Publisher.joinBroken));
      expect(logged).toEqual([
        "A fiber of the quark's died: The write was refused.",
        "A fiber of the quark's died: The child broke.",
      ]);
      // Quark.background's own work, written once too.
      yield* quark.call(Publisher.forkBroken);
      yield* TestClock.adjust("1 millis");
      expect(logged.slice(2)).toEqual(["A fiber of the quark's died: The fork broke."]);
    }).pipe(Effect.provide(defects(logged)));
  },
);

it.effect(
  "a joined primitive defect is logged once, and separate deaths keep their own lines",
  () =>
    Effect.gen(function* () {
      for (const defect of ["The child broke.", 17]) {
        const logged: unknown[] = [];
        yield* Effect.gen(function* () {
          const quark = yield* startQuark(
            defineQuark({
              services: [Publisher],
              start: Effect.succeed([
                implement(Publisher, {
                  joinBroken: () =>
                    Quark.background(
                      Effect.gen(function* () {
                        yield* Effect.sleep("1 minute");
                        const child = yield* Effect.forkScoped(Effect.die(defect));
                        return yield* Fiber.join(child);
                      }),
                    ).pipe(Effect.asVoid),
                  forkBroken: () => Effect.void,
                }),
              ]),
            }),
          );
          yield* Effect.exit(quark.call(Publisher.joinBroken));
          yield* TestClock.adjust("1 minute");
          expect(logged).toEqual([defect]);
          yield* Effect.exit(quark.call(Publisher.joinBroken));
          yield* TestClock.adjust("1 minute");
          expect(logged).toEqual([defect, defect]);
        }).pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ cause }) => {
                for (const reason of cause.reasons)
                  if (reason._tag === "Die") logged.push(reason.defect);
              }),
            ]),
          ),
        );
      }
    }),
);

const Asker = defineService("asker", { askLater: {} });
const asking = defineQuark({
  services: [Asker],
  start: Effect.succeed([
    implement(Asker, {
      // The question goes to work that outlives the call, and comes too late.
      askLater: () =>
        Effect.forkDetach(
          Effect.andThen(
            Effect.sleep("1 minute"),
            Person.confirm({ title: "Go on?", confirmLabel: "Go" }),
          ),
        ).pipe(Effect.asVoid),
    }),
  ]),
});

it.effect("a call's service used after its call answered dies, so the quark's log says so", () => {
  const logged: string[] = [];
  return Effect.gen(function* () {
    const quark = yield* startQuark(asking);
    yield* quark.call(Asker.askLater);
    yield* TestClock.adjust("1 minute");
    expect(logged).toEqual([
      "A fiber of the quark's died: Person.confirm ran after its call had answered: finish what a call asks the person or opens before its handler answers.",
    ]);
    expect(quark.asked).toEqual([]);
  }).pipe(Effect.provide(defects(logged)));
});
