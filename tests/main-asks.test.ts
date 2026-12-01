import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { makeCallDescriptions } from "../src/agent/described-calls.ts";
import { makeMainAsk } from "../src/agent/main-asks.ts";
import type { FromAgent } from "../src/agent/protocol.ts";

it.effect("an ask of main waits for its own answer however long it takes, and no other", () =>
  Effect.gen(function* () {
    const descriptions = yield* makeCallDescriptions;
    const sent = yield* Queue.unbounded<FromAgent>();
    const describe = descriptions.forSession("token", (message) => {
      Queue.offerUnsafe(sent, message);
    });
    const asking = yield* Effect.forkScoped(describe("tool", "{}"));
    const first = yield* Queue.take(sent);
    const other = yield* Effect.forkScoped(describe("tool"));
    const second = yield* Queue.take(sent);
    if (first.type !== "describe-call" || second.type !== "describe-call")
      throw new Error("Not a describe-call");
    expect(first).toMatchObject({ token: "token", tool: "tool", input: "{}" });
    expect(second).not.toHaveProperty("input");
    expect(second.id).not.toBe(first.id);
    yield* descriptions.answered({ type: "describe-call", id: "unknown", line: "Stray" });
    yield* TestClock.adjust("1 hour");
    expect(asking.pollUnsafe()).toBeUndefined();
    yield* descriptions.answered({ type: "describe-call", id: first.id, line: "Mine" });
    expect(yield* Fiber.join(asking)).toBe("Mine");
    expect(other.pollUnsafe()).toBeUndefined();
    yield* descriptions.answered({ type: "describe-call", id: second.id });
    expect(yield* Fiber.join(other)).toBeUndefined();
  }),
);

it.effect("an interrupted ask with a cancel still takes its answer before it lets go", () =>
  Effect.gen(function* () {
    const asks = yield* makeMainAsk<string>();
    const sent = yield* Queue.unbounded<string>();
    const asking = yield* Effect.forkScoped(
      asks.ask(
        (id) => Queue.offerUnsafe(sent, `ask ${id}`),
        (id, answered) =>
          Effect.sync(() => Queue.offerUnsafe(sent, `cancel ${id}`)).pipe(
            Effect.andThen(answered),
            Effect.tap((answer) => Queue.offer(sent, `cancelled with ${answer}`)),
          ),
      ),
    );
    const id = (yield* Queue.take(sent)).slice("ask ".length);
    const interrupting = yield* Effect.forkScoped(Fiber.interrupt(asking));
    expect(yield* Queue.take(sent)).toBe(`cancel ${id}`);
    yield* TestClock.adjust("1 hour");
    expect(interrupting.pollUnsafe()).toBeUndefined();
    yield* asks.answer(id, "Ended there");
    yield* Fiber.join(interrupting);
    expect(yield* Queue.take(sent)).toBe("cancelled with Ended there");
  }),
);
