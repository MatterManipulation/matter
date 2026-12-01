import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineQuark, implement } from "../src/sdk/backend/quark.ts";
import { Call, State } from "../src/sdk/backend/services.ts";
import { CodedError, defineService } from "../src/sdk/index.ts";
import { startQuark } from "../src/testing/start-quark.ts";

class Full extends CodedError<Full>()("FULL", {
  message: "Full.",
  fields: { limit: Schema.Int },
}) {}
const Counter = defineService("counter", {
  state: Schema.Struct({ count: Schema.Int }),
  add: {
    input: { by: Schema.Int.check(Schema.isGreaterThan(0)) },
    output: Schema.Int,
    errors: [Full],
    tool: { title: "Add", description: "Adds to the count." },
  },
  who: { output: Schema.String, tool: { title: "Caller", description: "Names the caller." } },
});
const definition = defineQuark({
  services: [Counter],
  start: Effect.gen(function* () {
    const state = yield* State.memory(Counter.state, { count: 0 });
    return [
      implement(Counter, {
        state,
        add: Effect.fn("Counter.add")(function* ({ by }) {
          if (by > 10) return yield* new Full({ limit: 10 });
          yield* state.change((draft) => {
            draft.count += by;
          });
          return (yield* state.get).count;
        }),
        who: () => Effect.map(Call, ({ caller }) => caller.kind),
      }),
    ];
  }),
});

it.effect(
  "a tool and a window return their handler's result and preserve declared failure fields",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(definition);
      expect(yield* quark.call(Counter.add, { by: 2 })).toBe(2);
      expect(yield* quark.agent.call(Counter.add, { by: 3 })).toBe(5);
      const failure = yield* Effect.flip(quark.agent.call(Counter.add, { by: 11 }));
      expect(failure).toMatchObject({ _tag: "FULL", limit: 10 });
      expect(yield* quark.read(Counter.state)).toEqual({ count: 5 });
    }),
);

it.effect("real dispatch stamps the call's caller for a window and an agent", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    expect(yield* quark.call(Counter.who)).toBe("window");
    expect(yield* quark.agent.call(Counter.who)).toBe("agent");
  }),
);

class Refused extends CodedError<Refused>()("REFUSED", {
  fields: { id: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: ({ reason }) => `It was refused: ${reason}`,
}) {}

it.effect(
  "a quark catches an unsent field while its agent reads that prose only in the message",
  () =>
    Effect.gen(function* () {
      const Refusals = defineService("refusals", {
        refuse: { errors: [Refused], tool: { title: "Try", description: "Tries the item." } },
        reason: { output: Schema.String },
      });
      const refuse = () => Effect.fail(new Refused({ id: "item-2", reason: "the door is locked" }));
      const reason: Effect.Effect<string> = refuse().pipe(
        Effect.catchTag("REFUSED", (failure) => Effect.succeed(failure.reason)),
      );
      const quark = yield* startQuark(
        defineQuark({
          services: [Refusals],
          start: Effect.succeed([
            implement(Refusals, {
              refuse,
              reason: () => reason,
            }),
          ]),
        }),
      );
      expect(yield* quark.call(Refusals.reason)).toBe("the door is locked");
      expect((yield* quark.agent.mcp("matter_quark_refuse")).content).toEqual([
        {
          type: "text",
          text: JSON.stringify({
            id: "item-2",
            ok: false,
            code: "REFUSED",
            message: "It was refused: the door is locked",
          }),
        },
      ]);
    }),
);
