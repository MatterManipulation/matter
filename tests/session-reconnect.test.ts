import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness } from "./session-harness.ts";

it.effect("Reconnect ends the engine's process and starts another on the same conversation", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "go" });
    const first = yield* h.opened;
    const prompt = yield* Queue.take(first.prompts);
    yield* h.finish(first, prompt.turn);
    yield* h.session.reconnect();
    yield* Deferred.await(first.released);
    const second = yield* h.opened;
    expect(second.start).toMatchObject({ resume: "fake-1" });
    expect(h.saved().origin).toEqual({ kind: "resume", session: "fake-1" });
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    expect(h.of("note")).toEqual([]);
  }),
);
