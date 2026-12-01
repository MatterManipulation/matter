import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { describe, expect } from "vitest";
import { makeBuildQueue } from "../src/installer/build-queue.ts";

describe("builds taking turns", () => {
  it.effect(
    "a build cancelled while it waits for a place never runs, and frees no one's place",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeBuildQueue(1);
        const ran: string[] = [];
        const holding = yield* Deferred.make<void>();
        const first = yield* queue
          .inTurn(["a"])(
            Effect.andThen(
              Effect.sync(() => ran.push("first")),
              Deferred.await(holding),
            ),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        const waiting = yield* queue
          .inTurn(["b"])(Effect.sync(() => ran.push("cancelled")))
          .pipe(Effect.forkScoped);
        const next = yield* queue
          .inTurn(["c"])(Effect.sync(() => ran.push("next")))
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(waiting);
        expect(ran).toEqual(["first"]);
        yield* Deferred.succeed(holding, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(next);
        expect(ran).toEqual(["first", "next"]);
      }).pipe(Effect.scoped),
  );

  it.effect("a build waits while another holds one of its keys, without taking a place", () =>
    Effect.gen(function* () {
      const queue = yield* makeBuildQueue(2);
      const ran: string[] = [];
      const holding = yield* Deferred.make<void>();
      yield* queue
        .inTurn(["quark"])(
          Effect.andThen(
            Effect.sync(() => ran.push("one")),
            Deferred.await(holding),
          ),
        )
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      const same = yield* queue
        .inTurn(["quark", "folder"])(Effect.sync(() => ran.push("same")))
        .pipe(Effect.forkScoped);
      const other = yield* queue
        .inTurn(["other"])(Effect.sync(() => ran.push("other")))
        .pipe(Effect.forkScoped);
      yield* Fiber.join(other);
      expect(ran).toEqual(["one", "other"]);
      yield* Deferred.succeed(holding, undefined);
      yield* Fiber.join(same);
      expect(ran).toEqual(["one", "other", "same"]);
    }).pipe(Effect.scoped),
  );
});
