import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { runQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/host-probe/src/service.ts";

const folder = "tests/fixtures/host-probe";
const person = Effect.gen(function* () {
  const asking = yield* Deferred.make<void>();
  const answer = yield* Deferred.make<"confirmed" | "cancelled">();
  return {
    asking,
    answer,
    respond: () => Deferred.succeed(asking, undefined).pipe(Effect.andThen(Deferred.await(answer))),
  };
});

for (const decision of ["confirmed", "cancelled"] as const) {
  it.live(`a confirmation asked outside any call is put to the person and ${decision}`, () =>
    Effect.gen(function* () {
      const { asking, answer, respond } = yield* person;
      const quark = yield* runQuark({ folder, data: { ask: "" }, answer: respond });
      yield* Deferred.await(asking);
      expect(quark.asked.map((card) => card.input.title)).toEqual(["Outside?"]);
      yield* Deferred.succeed(answer, decision);
      const state = yield* quark.until(Probe.state, (state) => state.outside !== "waiting");
      expect(state.outside).toBe(decision === "confirmed" ? "confirmed" : "DECLINED");
    }),
  );
}

it.live(
  "ending the requesting work explicitly closes its outside card and releases its place",
  () =>
    Effect.gen(function* () {
      const asking = yield* Queue.unbounded<void>();
      const answer = yield* Deferred.make<"confirmed">();
      const quark = yield* runQuark({
        folder,
        data: { ask: "" },
        answer: () => Queue.offer(asking, undefined).pipe(Effect.andThen(Deferred.await(answer))),
      });
      yield* Queue.take(asking);
      yield* quark.call(Probe.stopOutside);
      yield* quark.call(Probe.askSecond);
      yield* Queue.take(asking);
      expect(quark.asked).toHaveLength(2);
      expect(quark.asked[0]?.answer).toBeUndefined();
      yield* Deferred.succeed(answer, "confirmed");
      expect((yield* quark.until(Probe.state, (state) => state.second !== "waiting")).second).toBe(
        "confirmed",
      );
      expect(quark.asked[0]?.answer).toBeUndefined();
    }),
);
