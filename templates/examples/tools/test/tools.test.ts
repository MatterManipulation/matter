import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Outbox } from "../src/service.js";

it.effect("sends the approved message once and keeps refusals out", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: join(import.meta.dirname, ".."),
      permissions: { send: true },
      answer: (ask) => (ask.rows?.[0]?.value === "Hello" ? "confirmed" : "cancelled"),
    });
    const message = { to: "team", text: "Hello" };
    expect(yield* quark.agent.call(Outbox.send, message)).toMatchObject(message);
    expect(yield* Effect.flip(quark.agent.call(Outbox.send, message))).toMatchObject({
      code: "ALREADY_SENT",
    });
    expect(
      yield* Effect.flip(quark.agent.call(Outbox.send, { to: "friend", text: "Bye" })),
    ).toMatchObject({ code: "DECLINED" });
    expect(yield* quark.agent.call(Outbox.sent)).toMatchObject([message]);
    expect(quark.asked.map((a) => a.input.rows)).toEqual([
      [{ label: "Message", value: "Hello" }],
      [{ label: "Message", value: "Bye" }],
    ]);
    yield* quark.restart;
    expect(yield* quark.agent.call(Outbox.sent)).toMatchObject([message]);
  }),
);
