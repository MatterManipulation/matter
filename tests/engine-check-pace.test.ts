import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { EngineStartFailed } from "../src/agent/drivers/engine.ts";
import { CHECK_GAP_MS, makeEngine } from "../src/agent/engine.ts";

/** An engine whose every read of who is signed in is counted, and fails while `failing`. */
const counted = Effect.fn(function* () {
  const state = { reads: 0, failing: false };
  const engine = yield* makeEngine({
    shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
    get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
    engine: "claude",
    version: "1",
    identity: Effect.suspend(() => {
      state.reads += 1;
      return state.failing
        ? Effect.fail(new EngineStartFailed({ message: "Claude didn't start" }))
        : Effect.succeed({ signedIn: true });
    }),
    changed: () => {},
    reconnect: Effect.void,
    log: () => {},
  });
  return { engine, state };
});

it.effect(
  "checks behind a held answer start the engine once a gap: four in a row start it once, and one the person asks for still runs at once",
  () =>
    Effect.gen(function* () {
      const { engine, state } = yield* counted();
      for (let read = 0; read < 4; read++) yield* engine.checkBehind;
      expect(state.reads).toBe(1);
      // The person's own look (Settings → Agent, Check again) is never paced.
      yield* engine.identify;
      expect(state.reads).toBe(2);
      yield* TestClock.adjust(CHECK_GAP_MS - 1);
      yield* engine.checkBehind;
      expect(state.reads).toBe(2);
      yield* TestClock.adjust(1);
      yield* engine.checkBehind;
      expect(state.reads).toBe(3);
    }),
);

it.effect("after a check fails, the next waits longer each time, never less than the gap", () =>
  Effect.gen(function* () {
    const { engine, state } = yield* counted();
    state.failing = true;
    yield* engine.checkBehind;
    expect(state.reads).toBe(1);
    // The first failure waits the gap, with up to half again as jitter; the
    // second twice that.
    yield* TestClock.adjust(CHECK_GAP_MS - 1);
    yield* engine.checkBehind;
    expect(state.reads).toBe(1);
    yield* TestClock.adjust(CHECK_GAP_MS / 2 + 1);
    yield* engine.checkBehind;
    expect(state.reads).toBe(2);
    yield* TestClock.adjust(CHECK_GAP_MS * 2 - 1);
    yield* engine.checkBehind;
    expect(state.reads).toBe(2);
    yield* TestClock.adjust(CHECK_GAP_MS + 1);
    yield* engine.checkBehind;
    expect(state.reads).toBe(3);
  }),
);
