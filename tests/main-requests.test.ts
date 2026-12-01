import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { makeDeadlineWheel } from "../src/quark-host/deadline-wheel.ts";
import { boundedAsk } from "../src/quark-host/matter-tools/main-requests.ts";
import type { PersonTurns } from "../src/quark-host/person-turns.ts";

// A request Matter's tools make of main is answered within its bound of
// main's own work: the time the person is asked doesn't count.

const BOUND_MS = 30_000;
const okReply = Schema.Struct({ ok: Schema.Literal(true) });

it.effect("a main request's bound doesn't run while the person is asked, and does after", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const paused = yield* Deferred.make<void>();
    const resumed = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const request = yield* boundedAsk({
      wheel,
      ms: BOUND_MS,
      silent: "Matter did not answer",
      reply: okReply,
    })(
      ({ turns }) =>
        Effect.gen(function* () {
          turns?.("asking");
          yield* Deferred.await(answer);
          turns?.("confirmed");
          return yield* Effect.never;
        }),
      {
        turns: (turn) =>
          void Deferred.doneUnsafe(turn === "asking" ? paused : resumed, Effect.void),
      },
    ).pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(paused);
    yield* TestClock.adjust(10 * BOUND_MS);
    expect(request.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(answer, undefined);
    yield* Deferred.await(resumed);
    yield* TestClock.adjust(BOUND_MS - 1);
    expect(request.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(request)).toMatchObject({ message: "Matter did not answer" });
  }),
);

it.effect("a reply main answers in another shape is refused", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const refused = yield* boundedAsk({
      wheel,
      ms: BOUND_MS,
      silent: "Matter did not answer",
      reply: okReply,
    })(() => Effect.succeed({ ok: true, extra: 1 }), {}).pipe(Effect.flip);
    expect(refused).toBeInstanceOf(Error);
  }),
);

it.effect("back-to-back turns asking are one pause, and no turn is heard after the answer", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const heard: string[] = [];
    const asked = yield* Deferred.make<PersonTurns>();
    const decide = yield* Deferred.make<void>();
    const decided = yield* Deferred.make<void>();
    const request = yield* boundedAsk({
      wheel,
      ms: BOUND_MS,
      silent: "Matter did not answer",
      reply: okReply,
    })(
      ({ turns = () => {} }) =>
        Effect.gen(function* () {
          turns("asking");
          turns("asking");
          yield* Deferred.succeed(asked, turns);
          yield* Deferred.await(decide);
          turns("confirmed");
          return yield* Effect.never;
        }),
      {
        turns: (turn) => {
          heard.push(turn);
          if (turn !== "asking") Deferred.doneUnsafe(decided, Effect.void);
        },
      },
    ).pipe(Effect.flip, Effect.forkScoped);
    const turns = yield* Deferred.await(asked);
    yield* TestClock.adjust(10 * BOUND_MS);
    expect(request.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(decide, undefined);
    yield* Deferred.await(decided);
    yield* TestClock.adjust(BOUND_MS - 1);
    expect(request.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(request)).toMatchObject({ message: "Matter did not answer" });
    turns("asking");
    expect(heard).toEqual(["asking", "asking", "confirmed"]);
  }),
);
