import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Outbox } from "../src/service.js";

it.effect("asks before each send, and sends only what the person approves, once", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      permissions: { send: true },
      answer: (asked) => (asked.rows?.[0]?.value === "Hello" ? "confirmed" : "cancelled"),
    });
    const send = (text: string) => quark.agent.call(Outbox.send, { to: "team", text });
    expect(yield* send("Hello")).toMatchObject({ to: "team", text: "Hello" });
    expect(yield* Effect.flip(send("Hello"))).toMatchObject({ _tag: "ALREADY_SENT" });
    expect(yield* Effect.flip(send("Bye"))).toMatchObject({ _tag: "DECLINED" });
    expect(quark.asked.map((a) => a.input.title)).toEqual(["Send to team?", "Send to team?"]);
  }),
);
