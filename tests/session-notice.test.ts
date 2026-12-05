import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { EngineStartFailed } from "../src/agent/drivers/engine.ts";
import { olderLine } from "../src/agent/engines.ts";
import { sessionHarness } from "./session-harness.ts";

const notice = olderLine("claude", "2.1.300");
const said = [["info", "Claude 2.1.300 is older than this Matter was tried with (2.1.336)"]];

it.effect(
  "a conversation on a program older than this Matter was tried with runs, and says so once as it first starts it",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { deps: { notice } });
      const ready = (view: { connection: { state: string } }) => view.connection.state === "ready";
      yield* h.session.open();
      yield* h.opened;
      yield* h.whenView(ready);
      yield* h.session.reconnect();
      yield* h.opened;
      yield* h.whenView(ready);
      expect(h.of("note").map((note) => [note.tone, note.text])).toEqual(said);
    }),
);

it.effect("an older program that doesn't start has said so too", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { session: () => Effect.fail(new EngineStartFailed({ message: "Claude didn't start" })) },
      { deps: { notice } },
    );
    yield* h.session.open();
    yield* h.whenView((view) => view.connection.state === "failed");
    expect(h.of("note").map((note) => [note.tone, note.text])).toEqual(said);
  }),
);

it.effect("a conversation taken up again isn't told again: it was, as it first started", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {},
      { saved: { origin: { kind: "resume", session: "s1" }, seen: null }, deps: { notice } },
    );
    yield* h.session.open();
    // Said before the engine starts, or not at all.
    expect((yield* h.opened).start).toMatchObject({ resume: "s1" });
    expect(h.of("note")).toEqual([]);
  }),
);
