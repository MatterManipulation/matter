import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { expect, test } from "vitest";
import { CompactFailed, EngineStartFailed } from "../src/agent/drivers/engine.ts";
import {
  type CompactionPrefs,
  IDLE_COMPACT_LEAD_MS,
} from "../src/agent/engine-session/compaction.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { ENGINE_CACHE_MS } from "../src/sdk/agents.ts";
import { autoCompactTarget, withAutoCompactTarget } from "../src/sdk/preferences.ts";
import { suggestsCompact } from "../src/ui/conversation/compact.ts";
import { formatCompactTarget, parseCompactTarget } from "../src/ui/conversation/Usage.tsx";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "Claude idle auto-compaction wakes a rested ≥200K thread 2 minutes before cache expiry and stamps trigger idle",
  () =>
    Effect.gen(function* () {
      const compacted = yield* Deferred.make<void>();
      const prefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: undefined,
      });
      let compactCalls = 0;
      const h = yield* sessionHarness(
        {
          session: (connection) =>
            Effect.succeed({
              compact: Effect.gen(function* () {
                compactCalls += 1;
                yield* connection.emit({
                  kind: "compaction",
                  turn: null,
                  state: "running",
                  trigger: "manual",
                });
                yield* connection.emit({
                  kind: "compaction",
                  turn: null,
                  state: "done",
                  trigger: "manual",
                  before: 230_000,
                  after: 19_000,
                });
                yield* connection.emit({ kind: "usage", used: 19_000, size: 1_000_000 });
                yield* Deferred.succeed(compacted, undefined);
              }),
            }),
        },
        {
          deps: {
            engine: "claude",
            allowIdleCompaction: true,
            compactionPrefs: {
              current: SubscriptionRef.get(prefs),
              changes: SubscriptionRef.changes(prefs),
            },
          },
        },
      );

      yield* h.session.send({ text: "Long task" });
      const first = yield* h.opened;
      const turn = (yield* Queue.take(first.prompts)).turn;
      yield* h.finish(first, turn);
      const now = yield* Clock.currentTimeMillis;
      const expiresAt = now + 60 * 60_000;
      yield* first.emit({
        kind: "usage",
        used: 230_000,
        size: 1_000_000,
        cacheExpiresAt: expiresAt,
      });
      yield* h.whenView((view) => view.cacheExpiresAt === expiresAt);
      // Rest the engine subprocess (like a quark thread resting after 10 minutes).
      yield* h.session.rest();
      expect((yield* h.session.view).connection.state).toBe("stopped");

      // Advancing 57m should not fire yet; 58m (2m before expiry) wakes and compacts.
      yield* TestClock.adjust(Duration.minutes(57));
      expect(compactCalls).toBe(0);

      yield* TestClock.adjust(Duration.minutes(1));
      yield* Deferred.await(compacted);
      yield* h.whenView((view) => !view.compacting && view.usage?.used === 19_000);
      expect(compactCalls).toBe(1);

      const entries = yield* h.session.transcript();
      const entry = entries.findLast((item) => item.kind === "compaction");
      expect(entry).toMatchObject({
        kind: "compaction",
        state: "done",
        trigger: "idle",
        before: 230_000,
        after: 19_000,
      });
    }),
);

it.effect(
  "Claude idle auto-compaction failure logs silently without adding a failed compaction row to the transcript",
  () =>
    Effect.gen(function* () {
      const tried = yield* Deferred.make<void>();
      const prefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: undefined,
      });
      const h = yield* sessionHarness(
        {
          session: (connection) =>
            Effect.succeed({
              compact: Effect.gen(function* () {
                yield* connection.emit({
                  kind: "compaction",
                  turn: null,
                  state: "running",
                  trigger: "manual",
                });
                yield* connection.emit({
                  kind: "compaction",
                  turn: null,
                  state: "failed",
                  trigger: "manual",
                });
                yield* Deferred.succeed(tried, undefined);
                return yield* Effect.fail(new CompactFailed({ message: "transient failure" }));
              }),
            }),
        },
        {
          deps: {
            engine: "claude",
            allowIdleCompaction: true,
            compactionPrefs: {
              current: SubscriptionRef.get(prefs),
              changes: SubscriptionRef.changes(prefs),
            },
          },
        },
      );

      yield* h.session.send({ text: "Long task" });
      const c = yield* h.opened;
      yield* h.finish(c, (yield* Queue.take(c.prompts)).turn);
      const now = yield* Clock.currentTimeMillis;
      yield* c.emit({
        kind: "usage",
        used: 240_000,
        size: 1_000_000,
        cacheExpiresAt: now + IDLE_COMPACT_LEAD_MS + 1_000,
      });
      yield* h.whenView((view) => view.usage?.used === 240_000);
      yield* TestClock.adjust(Duration.seconds(2));
      yield* Deferred.await(tried);
      yield* h.whenView((view) => view.compacting === undefined);

      const entries = yield* h.session.transcript();
      expect(entries.filter((item) => item.kind === "compaction")).toEqual([]);
      expect((yield* h.session.view).compacting).toBeUndefined();
    }),
);

it.effect(
  "non-Claude per-engine auto-compact target compacts once right after a turn crosses it, and live target updates reach Claude",
  () =>
    Effect.gen(function* () {
      // 1. Codex post-turn auto-compact when target is set
      const codexDone = yield* Deferred.make<void>();
      let codexCompacts = 0;
      const codexPrefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: 250_000,
      });
      const codex = yield* sessionHarness(
        {
          session: (connection) =>
            Effect.succeed({
              compact: Effect.gen(function* () {
                codexCompacts += 1;
                yield* connection.emit({
                  kind: "compaction",
                  turn: null,
                  state: "done",
                  trigger: "manual",
                  before: 260_000,
                  after: 22_000,
                });
                yield* connection.emit({ kind: "usage", used: 22_000, size: 400_000 });
                yield* Deferred.succeed(codexDone, undefined);
              }),
            }),
        },
        {
          deps: {
            engine: "codex",
            allowIdleCompaction: true,
            compactionPrefs: {
              current: SubscriptionRef.get(codexPrefs),
              changes: SubscriptionRef.changes(codexPrefs),
            },
          },
        },
      );
      yield* codex.session.send({ text: "Refactor" });
      const cc = yield* codex.opened;
      yield* cc.emit({ kind: "usage", used: 260_000, size: 400_000 });
      yield* codex.finish(cc, (yield* Queue.take(cc.prompts)).turn);
      yield* Deferred.await(codexDone);
      yield* codex.whenView((view) => !view.compacting && view.usage?.used === 22_000);
      expect(codexCompacts).toBe(1);
      const codexCompaction = (yield* codex.session.transcript()).findLast(
        (entry) => entry.kind === "compaction",
      );
      expect(codexCompaction).toMatchObject({
        kind: "compaction",
        state: "done",
        trigger: "auto",
        before: 260_000,
        after: 22_000,
      });

      // 2. Claude receives initial autoCompactTarget on open and live updates without restart
      const applied = yield* Ref.make<(number | undefined)[]>([]);
      const claudePrefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: 300_000,
      });
      const updated = yield* Deferred.make<void>();
      const claude = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              setAutoCompactTarget: (tokens) =>
                Ref.update(applied, (list) => [...list, tokens]).pipe(
                  Effect.andThen(Deferred.succeed(updated, undefined)),
                  Effect.asVoid,
                ),
            }),
        },
        {
          deps: {
            engine: "claude",
            compactionPrefs: {
              current: SubscriptionRef.get(claudePrefs),
              changes: SubscriptionRef.changes(claudePrefs),
            },
          },
        },
      );
      yield* claude.session.open();
      const firstClaude = yield* claude.opened;
      expect(firstClaude.start.autoCompactTarget).toBe(300_000);
      yield* SubscriptionRef.set(claudePrefs, { idle: "auto", target: 500_000 });
      yield* Deferred.await(updated);
      expect(yield* Ref.get(applied)).toContain(500_000);
    }),
);

test("suggestsCompact uses exact cacheExpiresAt when present and falls back to 1h otherwise", () => {
  const turn = { kind: "turn", id: "t1", at: 1_000, outcome: "completed" } as const;
  const compacted = { kind: "compaction", id: "c1", at: 2_000, turn: null, state: "done" } as const;
  // Exact 5m cache expiry (at 301_000)
  expect(suggestsCompact(200_000, [turn], false, 300_000, 301_000)).toBe(false);
  expect(suggestsCompact(200_000, [turn], false, 301_000, 301_000)).toBe(true);
  // Below 200K never suggests
  expect(suggestsCompact(199_999, [turn], false, 1_000 + ENGINE_CACHE_MS + 1)).toBe(false);
  // Fallback 1h without cacheExpiresAt
  expect(suggestsCompact(210_000, [turn], false, 1_000 + ENGINE_CACHE_MS)).toBe(false);
  expect(suggestsCompact(210_000, [turn], false, 1_000 + ENGINE_CACHE_MS + 1)).toBe(true);
  // Already compacted does not suggest again
  expect(suggestsCompact(210_000, [turn, compacted], false, 1_000 + ENGINE_CACHE_MS + 1)).toBe(
    false,
  );
});

test("parseCompactTarget and per-engine preference helpers validate and preserve targets", () => {
  expect(parseCompactTarget("250K", 1_000_000)).toBe(250_000);
  expect(parseCompactTarget("0.5M", 1_000_000)).toBe(500_000);
  expect(parseCompactTarget("300", 1_000_000)).toBe(300_000);
  expect(parseCompactTarget("1000", 1_000_000)).toBe(1_000_000);
  expect(parseCompactTarget("1M", 1_000_000)).toBe(1_000_000);
  expect(parseCompactTarget("1.2M", 1_000_000)).toBeUndefined();
  expect(parseCompactTarget("1.5M")).toBe(1_500_000);
  expect(parseCompactTarget("2M")).toBe(2_000_000);
  expect(parseCompactTarget("2.5M")).toBeUndefined();
  expect(parseCompactTarget("50K", 1_000_000)).toBeUndefined();

  expect(formatCompactTarget(750_000)).toBe("750K");
  expect(formatCompactTarget(1_000_000)).toBe("1M");
  expect(formatCompactTarget(1_005_000)).toBe("1005K");
  expect(formatCompactTarget(1_250_000)).toBe("1.25M");
  expect(formatCompactTarget(1_500_000)).toBe("1.5M");
  expect(formatCompactTarget(999_999)).toBe("999999");
  expect(formatCompactTarget(123_456)).toBe("123456");

  const p1 = withAutoCompactTarget({}, "claude", 300_000);
  const p2 = withAutoCompactTarget(p1, "codex", 200_000);
  expect(autoCompactTarget(p2, "claude")).toBe(300_000);
  expect(autoCompactTarget(p2, "codex")).toBe(200_000);
  expect(autoCompactTarget(p2, "antigravity")).toBeUndefined();
  expect(
    autoCompactTarget(withAutoCompactTarget(p2, "claude", undefined), "claude"),
  ).toBeUndefined();
});

it.effect(
  "a failed silent idle wake leaves the thread stopped (not failed) and never pulses connecting standing",
  () =>
    Effect.gen(function* () {
      let opens = 0;
      const wakeAttempted = yield* Deferred.make<void>();
      const prefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: undefined,
      });
      const h = yield* sessionHarness(
        {
          session: () => {
            opens += 1;
            if (opens === 1) return Effect.succeed({});
            return Deferred.succeed(wakeAttempted, undefined).pipe(
              Effect.andThen(
                Effect.fail(new EngineStartFailed({ message: "offline during idle wake" })),
              ),
            );
          },
        },
        {
          deps: {
            engine: "claude",
            allowIdleCompaction: true,
            compactionPrefs: {
              current: SubscriptionRef.get(prefs),
              changes: SubscriptionRef.changes(prefs),
            },
          },
        },
      );

      yield* h.session.send({ text: "Long task" });
      const first = yield* h.opened;
      yield* h.finish(first, (yield* Queue.take(first.prompts)).turn);
      const now = yield* Clock.currentTimeMillis;
      yield* first.emit({
        kind: "usage",
        used: 230_000,
        size: 1_000_000,
        cacheExpiresAt: now + IDLE_COMPACT_LEAD_MS + 1_000,
      });
      yield* h.whenView((view) => view.usage?.used === 230_000);
      yield* h.session.rest();
      expect((yield* h.session.view).connection.state).toBe("stopped");

      expect(
        agentStandingOf({
          engine: "claude",
          connection: "connecting",
          running: false,
          settled: false,
          compacting: true,
          options: [],
          waiting: [],
        }),
      ).toBeUndefined();

      yield* TestClock.adjust(Duration.seconds(2));
      yield* Deferred.await(wakeAttempted);
      yield* h.whenView((view) => view.compacting === undefined);

      expect((yield* h.session.view).connection.state).toBe("stopped");
      expect((yield* h.session.transcript()).filter((e) => e.kind === "compaction")).toEqual([]);
    }),
);

it.effect(
  "Stop cancels a hung automatic compaction so subsequent sends are never wedged, and lowering a non-Claude target does not compact a cold thread",
  () =>
    Effect.gen(function* () {
      // 1. Stop interrupts a hung automatic compaction and lets the next send proceed.
      const started = yield* Deferred.make<void>();
      const prefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: 200_000,
      });
      const h = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              compact: Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
            }),
        },
        {
          deps: {
            engine: "codex",
            compactionPrefs: {
              current: SubscriptionRef.get(prefs),
              changes: SubscriptionRef.changes(prefs),
            },
          },
        },
      );
      yield* h.session.send({ text: "First" });
      const conn = yield* h.opened;
      yield* conn.emit({ kind: "usage", used: 220_000, size: 400_000 });
      yield* h.finish(conn, (yield* Queue.take(conn.prompts)).turn);
      yield* Deferred.await(started);
      expect((yield* h.session.view).compacting).toBe(true);

      yield* h.session.stop();
      yield* h.whenView((view) => view.compacting === undefined);

      yield* h.session.send({ text: "After stop" });
      const next = yield* Queue.take(conn.prompts);
      expect(next.input[0]).toEqual({ kind: "text", text: "After stop" });
      yield* h.finish(conn, next.turn);

      // 2. Lowering a non-Claude target hours after the last turn does not compact a cold thread.
      let coldCompacts = 0;
      const coldPrefs = yield* SubscriptionRef.make<CompactionPrefs>({
        idle: "auto",
        target: undefined,
      });
      const cold = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              compact: Effect.sync(() => {
                coldCompacts += 1;
              }),
            }),
        },
        {
          deps: {
            engine: "codex",
            compactionPrefs: {
              current: SubscriptionRef.get(coldPrefs),
              changes: SubscriptionRef.changes(coldPrefs),
            },
          },
        },
      );
      yield* cold.session.send({ text: "Earlier work" });
      const c2 = yield* cold.opened;
      yield* c2.emit({ kind: "usage", used: 260_000, size: 400_000 });
      yield* cold.finish(c2, (yield* Queue.take(c2.prompts)).turn);
      yield* TestClock.adjust(Duration.hours(2));
      yield* SubscriptionRef.set(coldPrefs, { idle: "auto", target: 200_000 });
      yield* TestClock.adjust(Duration.seconds(1));
      expect(coldCompacts).toBe(0);
    }),
);
