import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { timeLine } from "../src/agent/context-text.ts";
import type { Prompt, Steer } from "../src/agent/drivers/engine.ts";
import { ENGINE_IDS, ENGINES, type EngineId } from "../src/agent/engines.ts";
import { publicEntries } from "../src/agent/public-agent.ts";
import { sessionHarness } from "./session-harness.ts";
import { catalogue } from "./session-scenarios.ts";

const AT = Date.parse("2026-11-24T15:06:30Z");
const LINE = "Matter: 2026-11-24 17:06 EET (Tue)";

beforeEach(() => {
  vi.stubEnv("TZ", "EET");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** What Matter's line says, as an engine was sent it last. */
const last = ({ input }: Prompt | Steer) => input.at(-1);

const onEngine = (engine: EngineId, session?: Parameters<typeof sessionHarness>[0]) =>
  sessionHarness(
    {
      engine,
      catalogue: {
        ...catalogue,
        modes: Object.values(ENGINES[engine].modes).map((id) => ({ id, name: id })),
      },
      ...session,
    },
    { deps: { engine } },
  );

test("the time reads by the computer's own zone, its day named, and a zone with no name by its offset", () => {
  expect(timeLine(AT, "EET")).toBe(LINE);
  expect(timeLine(AT, "Asia/Tokyo")).toBe("Matter: 2026-11-25 00:06 GMT+9 (Wed)");
  expect(timeLine(AT, "America/New_York")).toBe("Matter: 2026-11-24 10:06 GMT-5 (Tue)");
  expect(timeLine(AT, "UTC")).toBe("Matter: 2026-11-24 15:06 UTC (Tue)");
});

it.effect.each(ENGINE_IDS)(
  "a message to %s ends with the time it goes to the engine, and nothing the person reads holds it",
  (engine) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(AT);
      const h = yield* onEngine(engine);
      yield* h.session.send({ text: "What time is it?" });
      const c = yield* h.opened;
      const first = yield* Queue.take(c.prompts);
      expect(first.input).toEqual([
        { kind: "text", text: "What time is it?" },
        { kind: "text", text: LINE },
      ]);
      yield* h.finish(c, first.turn);
      // The next one has its own.
      yield* TestClock.setTime(AT + 60 * 60_000);
      yield* h.session.send({ text: "And now?" });
      expect(last(yield* Queue.take(c.prompts))).toEqual({
        kind: "text",
        text: "Matter: 2026-11-24 18:06 EET (Tue)",
      });
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.text === "And now?");
      const users = h.of("user");
      expect(users.map((entry) => entry.text)).toEqual(["What time is it?", "And now?"]);
      expect(JSON.stringify(publicEntries(users))).not.toContain("EET");
      expect(h.disk.text).not.toContain("EET");
    }),
);

it.effect("a steered message ends with the time, after what came with it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(AT);
    const steered = yield* Queue.unbounded<Steer>();
    const h = yield* sessionHarness({
      session: () =>
        Effect.succeed({
          steer: (input) =>
            Queue.offer(steered, input).pipe(Effect.as({ kind: "joined" as const })),
        }),
    });
    yield* h.session.send({ text: "build it" });
    yield* Queue.take((yield* h.opened).prompts);
    yield* TestClock.setTime(AT + 120_000);
    yield* h.session.send({
      text: "use this",
      attachments: [
        {
          id: "7c6b1d1e-0000-4000-8000-000000000005",
          name: "shot.png",
          kind: "image",
          type: "image/png",
          size: 1,
        },
      ],
    });
    expect((yield* Queue.take(steered)).input).toEqual([
      { kind: "text", text: "use this" },
      { kind: "text", text: "inline shot.png" },
      { kind: "text", text: "Matter: 2026-11-24 17:08 EET (Tue)" },
    ]);
  }),
);

it.effect("a command goes alone: an engine runs one only from its words", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "/compact" });
    expect((yield* Queue.take((yield* h.opened).prompts)).input).toEqual([
      { kind: "text", text: "/compact" },
    ]);
  }),
);

it.effect(
  "an engine taken to later is told what was said, with no time of an earlier message",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(AT);
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "Plan a trip" });
      const c = yield* first.opened;
      yield* first.finish(c, (yield* Queue.take(c.prompts)).turn);
      yield* first.session.close("Matter is quitting");
      yield* TestClock.setTime(AT + 60 * 60_000);
      // Another engine's session has none of the conversation yet.
      const later = yield* sessionHarness(
        {},
        { written: first.disk.text, deps: { engine: "codex" } },
      );
      yield* later.session.send({ text: "And the hotel?" });
      const { input } = yield* Queue.take((yield* later.opened).prompts);
      expect(input.at(-1)).toEqual({ kind: "text", text: "Matter: 2026-11-24 18:06 EET (Tue)" });
      const before = input.slice(0, -1).map((part) => (part.kind === "text" ? part.text : ""));
      expect(before.join("\n")).toContain("[The person]: Plan a trip");
      expect(before.join("\n")).not.toContain("EET");
    }),
);
