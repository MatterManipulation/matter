import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { EngineRefused, type MatterTools } from "../src/agent/drivers/engine.ts";
import { TOOLS_BACK, TOOLS_REPAIR, TOOLS_WENT } from "../src/agent/engine-session/matter-tools.ts";
import { publicState } from "../src/agent/public-agent.ts";
import type { FakeConnection } from "./fake-engine.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

/** The longest wait before try `tries`, its jitter at the most. */
const longest = (tries: number) => TOOLS_REPAIR.firstMs * 2 ** (tries - 1) * 1.5;
/** Long enough for every try of a look. */
const allTries = () =>
  Array.from({ length: TOOLS_REPAIR.tries }, (_, at) => longest(at + 1)).reduce((a, b) => a + b);

/**
 * An engine whose connection to Matter's endpoint is `engine.state`, as its
 * reads answer once a permit lets them while `engine.gated`. Each read that
 * starts and each reconnect is told on its queue; a reconnect connects it
 * while `engine.works`. Every connection hears news of them as it opens, as
 * Claude's does; `reconnects: false` makes an engine that can't connect again
 * in place, `refuses` one whose status reads are refused.
 */
const scripted = Effect.fn("MatterToolsTest.engine")(function* (
  options: { reconnects?: boolean; refuses?: boolean; state?: MatterTools; gated?: boolean } = {},
) {
  const reads = yield* Queue.unbounded<void>();
  const reconnects = yield* Queue.unbounded<void>();
  const permits = yield* Queue.unbounded<void>();
  const engine = {
    state: options.state ?? "lost",
    works: false,
    gated: options.gated ?? false,
  };
  const read = Effect.gen(function* () {
    yield* Queue.offer(reads, undefined);
    if (engine.gated) yield* Queue.take(permits);
    if (options.refuses)
      return yield* new EngineRefused({ message: "Claude Code didn't answer this request" });
    return engine.state;
  });
  const reconnect = Effect.gen(function* () {
    yield* Queue.offer(reconnects, undefined);
    if (!engine.works)
      return yield* new EngineRefused({ message: "connect ECONNREFUSED 127.0.0.1:1" });
    engine.state = "connected";
  });
  const h = yield* sessionHarness({
    session: (connection) =>
      connection.emit({ kind: "matter-tools" }).pipe(
        Effect.as({
          matterTools: { read, ...(options.reconnects === false ? {} : { reconnect }) },
        }),
      ),
  });
  yield* h.session.send({ text: "Hello" });
  const c = yield* h.opened;
  const first = yield* Queue.take(c.prompts);
  return { h, c, reads, reconnects, engine, first, release: Queue.offer(permits, undefined) };
});

type Harness = Effect.Success<ReturnType<typeof sessionHarness>>;
let marks = 0;
/** Waits until the session has taken everything `c` told it so far: an event
 * told after shows in the view once everything before it was. */
const taken = (c: FakeConnection, h: Harness) =>
  Effect.gen(function* () {
    const used = ++marks;
    yield* c.emit({ kind: "usage", used, size: 1 });
    yield* h.whenView((view) => view.usage?.used === used);
  });
const poke = (c: FakeConnection, h: Harness) =>
  c.emit({ kind: "matter-tools" }).pipe(Effect.andThen(taken(c, h)));

it.effect(
  "one watcher reads at a time: news that comes while it reads waits as one more look, so no late reading overtakes a newer one",
  () =>
    Effect.gen(function* () {
      const { h, c, reads, release } = yield* scripted({ state: "connected", gated: true });
      // The read the connection's opening asked for waits for its answer.
      yield* Queue.take(reads);
      yield* poke(c, h);
      yield* poke(c, h);
      // A second reader would have started by now.
      expect(yield* Queue.size(reads)).toBe(0);
      yield* release;
      // The two pokes that waited are one more look, after the first.
      yield* Queue.take(reads);
      yield* release;
      yield* taken(c, h);
      expect(yield* Queue.size(reads)).toBe(0);
    }),
);

it.effect(
  "a connection still being made is waited on and never made again; past the tries it is the line",
  () =>
    Effect.gen(function* () {
      const { h, c, reads, reconnects } = yield* scripted({ state: "connecting" });
      yield* taken(c, h);
      for (let tries = 1; tries <= TOOLS_REPAIR.tries; tries++) {
        yield* Queue.take(reads);
        yield* TestClock.adjust(longest(tries));
      }
      yield* Queue.take(reads);
      yield* h.whenView((view) => view.toolsLost === true);
      expect(yield* Queue.size(reconnects)).toBe(0);
    }),
);

it.effect("a status read the engine refuses is a failed try, and the tries end in the line", () =>
  Effect.gen(function* () {
    const { h, c, reads, reconnects } = yield* scripted({ refuses: true });
    yield* taken(c, h);
    for (let tries = 1; tries <= TOOLS_REPAIR.tries; tries++) {
      yield* Queue.take(reads);
      yield* TestClock.adjust(longest(tries));
    }
    const view = yield* h.whenView((view) => view.toolsLost === true);
    expect(publicState(view, false).toolsProblem).toBe(
      "Matter's tools aren't reaching this conversation.",
    );
    // What it couldn't read, it doesn't make again.
    expect(yield* Queue.size(reconnects)).toBe(0);
  }),
);

it.effect(
  "a failed connection is made again at each try; the line stays through Reconnect, reading as reconnecting, until the new connection says they reach it",
  () =>
    Effect.gen(function* () {
      const { h, c, reads, reconnects, engine, first, release } = yield* scripted();
      yield* h.finish(c, first.turn);
      yield* taken(c, h);
      yield* TestClock.adjust(TOOLS_REPAIR.firstMs - 1);
      expect(yield* Queue.size(reconnects)).toBe(0);
      for (let tries = 1; tries <= TOOLS_REPAIR.tries; tries++) {
        // Its read, then the reconnect after the wait.
        yield* Queue.take(reads);
        yield* TestClock.adjust(longest(tries));
        yield* Queue.take(reconnects);
      }
      yield* Queue.take(reads);
      const lost = yield* h.whenView((view) => view.toolsLost === true);
      expect(lost.toolsReconnecting).toBeUndefined();
      yield* TestClock.adjust(allTries() * 10);
      expect(yield* Queue.size(reconnects)).toBe(0);
      // The person's Reconnect: the new connection's watcher hasn't said.
      engine.gated = true;
      yield* h.session.reconnect();
      const next = yield* h.opened;
      yield* Queue.take(reads);
      yield* taken(next, h);
      const reconnecting = yield* h.session.view;
      expect(reconnecting).toMatchObject({ toolsLost: true, toolsReconnecting: true });
      expect(publicState(reconnecting, true).toolsReconnecting).toBe(true);
      engine.state = "connected";
      yield* release;
      yield* h.whenView((view) => view.toolsLost === undefined);
      expect((yield* h.session.view).toolsReconnecting).toBeUndefined();
    }),
);

it.effect(
  "the person's Reconnect while a turn runs stops it first: the turn ends stopped, not cut off",
  () =>
    Effect.gen(function* () {
      const { h, first } = yield* scripted({ reconnects: false });
      yield* h.whenView((view) => view.toolsLost === true && view.running);
      yield* h.session.reconnect();
      const ended = yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === first.turn);
      expect(ended).toMatchObject({ outcome: "cancelled" });
    }),
);

it.effect(
  "the agent hears its tools went once per native session, and that they are back only where it heard they went, /clear between",
  () =>
    Effect.gen(function* () {
      const { h, c, engine, first } = yield* scripted({ reconnects: false });
      yield* h.finish(c, first.turn);
      yield* h.whenView((view) => view.toolsLost === true);
      const ask = (text: string) =>
        Effect.gen(function* () {
          yield* h.session.send({ text });
          const prompt = yield* Queue.take(c.prompts);
          yield* h.finish(c, prompt.turn);
          return textOf(prompt);
        });
      expect(yield* ask("One")).toBe(`<context>\n${TOOLS_WENT}\n</context>One`);
      expect(yield* ask("Two")).toBe("Two");
      // A native session of its own, as /clear begins: it has heard nothing.
      yield* c.emit({ kind: "session", id: "cleared" });
      engine.state = "connected";
      yield* poke(c, h);
      yield* h.whenView((view) => view.toolsLost === undefined);
      expect(yield* ask("Three")).toBe("Three");
      engine.state = "lost";
      yield* poke(c, h);
      yield* h.whenView((view) => view.toolsLost === true);
      expect(yield* ask("Four")).toBe(`<context>\n${TOOLS_WENT}\n</context>Four`);
      engine.state = "connected";
      yield* poke(c, h);
      yield* h.whenView((view) => view.toolsLost === undefined);
      expect(yield* ask("Five")).toBe(`<context>\n${TOOLS_BACK}\n</context>Five`);
      expect(yield* ask("Six")).toBe("Six");
    }),
);

it.effect(
  "an engine that keeps its tools lists Matter's again before the next prompt once they moved, and tries again at the one after when it couldn't",
  () =>
    Effect.gen(function* () {
      const moves = yield* Ref.make(0);
      const relists = yield* Queue.unbounded<void>();
      const able = { now: false };
      const h = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              relist: Effect.suspend(() =>
                Queue.offer(relists, undefined).pipe(Effect.as(able.now)),
              ),
            }),
        },
        { deps: { toolsMoved: Ref.get(moves) } },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      /** One turn, from the message to its end. */
      const turn = (text: string) =>
        Effect.gen(function* () {
          yield* h.session.send({ text });
          const prompt = yield* Queue.take(c.prompts);
          yield* c.emit({ kind: "turn-ended", turn: prompt.turn, end: { outcome: "completed" } });
          yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === prompt.turn);
        });
      yield* turn("Nothing moved");
      expect(yield* Queue.size(relists)).toBe(0);
      yield* Ref.set(moves, 1);
      // The engine can't yet: it is asked again at the next prompt.
      yield* turn("They moved");
      yield* Queue.take(relists);
      able.now = true;
      yield* turn("Still moved");
      yield* Queue.take(relists);
      // Listed as they are: nothing more until they move again.
      yield* turn("Listed");
      expect(yield* Queue.size(relists)).toBe(0);
    }),
);
