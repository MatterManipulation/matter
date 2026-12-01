import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { makeWorld, type Native, nativesOf } from "../src/quark-host/quark-natives.ts";
import { Call, Palette, Person } from "../src/sdk/backend/services.ts";

/** The run's natives over a main that answers every card `outcome`, keeping what it was asked. */
const person = (outcome: Record<string, unknown>) =>
  Effect.gen(function* () {
    const asked: unknown[] = [];
    const native = {
      Confirm: ({ input }: { input: unknown }) =>
        Effect.sync(() => {
          asked.push(input);
          return outcome;
        }),
    } as unknown as Native;
    const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
    return { asked, context: nativesOf(native, world) };
  });

const inCall = <A, E>(effect: Effect.Effect<A, E, Person | Call>, context: unknown) =>
  effect.pipe(
    Effect.provideService(Call, {
      id: "c",
      caller: { kind: "window" },
      agent: undefined,
      ownAgent: undefined,
      attach: () => Effect.void,
    }),
    Effect.provide(context as never),
  ) as Effect.Effect<A, E>;

const card = { title: "Sign in?", confirmLabel: "Sign in" };

it.effect(
  "asking for a value answers what the person typed, redacted, and sends the whole card",
  () =>
    Effect.gen(function* () {
      const { asked, context } = yield* person({ decision: "confirmed", inputValue: "123456" });
      const code = yield* inCall(
        Person.ask({
          ...card,
          danger: true,
          input: {
            label: "Code",
            pattern: "^\\d{6}$",
            source: { label: "Get a code", url: "https://example.com/code" },
          },
        }),
        context,
      );
      expect(Redacted.value(code)).toBe("123456");
      expect(String(code)).not.toContain("123456");
      expect(asked).toEqual([
        {
          ...card,
          danger: true,
          rows: [],
          input: {
            label: "Code",
            pattern: "^\\d{6}$",
            source: { label: "Get a code", url: "https://example.com/code" },
          },
        },
      ]);
    }),
);

it.effect("picking answers which yes the person gave", () =>
  Effect.gen(function* () {
    const ask = { ...card, alternative: { label: "Always" } };
    const always = yield* person({ decision: "confirmed", alternative: true });
    expect(yield* inCall(Person.pick(ask), always.context)).toBe("alternative");
    const once = yield* person({ decision: "confirmed" });
    expect(yield* inCall(Person.pick(ask), once.context)).toBe("confirm");
  }),
);

it.effect(
  "a no fails DECLINED with the person's note, and a card closed unanswered ACTION_UNCONFIRMED",
  () =>
    Effect.gen(function* () {
      const no = yield* person({ decision: "cancelled", note: "Not today" });
      expect(yield* Effect.flip(inCall(Person.confirm(card), no.context))).toMatchObject({
        _tag: "DECLINED",
        note: "Not today",
        // The agent that asked reads who said no, and that the note is for it.
        agentGuidance: "The person said no, and wrote you `note`.",
      });
      const closed = yield* person({ decision: "timeout" });
      expect(yield* Effect.flip(inCall(Person.confirm(card), closed.context))).toMatchObject({
        _tag: "ACTION_UNCONFIRMED",
      });
    }),
);

it.effect("a notification sends its place by the view's name", () =>
  Effect.gen(function* () {
    const sent: unknown[] = [];
    const native = {
      Notify: ({ notification }: { notification: unknown }) =>
        Effect.sync(() => {
          sent.push(notification);
          return { outcome: "waiting" };
        }),
    } as unknown as Native;
    const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
    const view = { name: "entry", title: "Entry", params: Schema.Struct({ id: Schema.String }) };
    yield* Person.notify({ title: "Due", place: Palette.open(view, { id: "a" }) }).pipe(
      Effect.provide(nativesOf(native, world)),
    );
    expect(sent).toEqual([{ title: "Due", place: { view: "entry", params: { id: "a" } } }]);
  }),
);
