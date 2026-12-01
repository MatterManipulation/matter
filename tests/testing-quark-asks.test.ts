import { expect, it } from "@effect/vitest";
import { defineQuark, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { startQuark } from "../src/testing/index.ts";

it.effect("startQuark answers confirm, typed input and alternatives outside a call", () =>
  Effect.gen(function* () {
    let result: readonly unknown[] = [];
    const card = { title: "Continue?", confirmLabel: "Allow" };
    const definition = defineQuark({
      services: [],
      start: Effect.gen(function* () {
        yield* Quark.confirm(card);
        const typed = yield* Quark.ask({ ...card, input: { label: "Password", secret: true } });
        const picked = yield* Quark.pick({ ...card, alternative: { label: "Always allow" } });
        result = [Redacted.isRedacted(typed), Redacted.value(typed) === "test-credential", picked];
        return [];
      }),
    });
    const quark = yield* startQuark(definition, {
      answer: (input) =>
        input.input
          ? { decision: "confirmed", inputValue: "test-credential" }
          : input.alternative
            ? { decision: "confirmed", alternative: true }
            : "confirmed",
    });
    expect(result).toEqual([true, true, "alternative"]);
    expect(quark.asked).toHaveLength(3);
    expect(quark.asked[1]?.input.input).toEqual({ label: "Password", secret: true });
  }),
);
