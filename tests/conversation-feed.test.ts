import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { type FeedNews, GROWN_FROM, makeConversationFeed } from "../src/agent/conversation-feed.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { Entry } from "../src/home/transcript.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";

const view: SessionView = {
  engine: "claude",
  auth: { state: "unknown" },
  connection: { state: "stopped" },
  options: [],
  commands: [],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
};
const fixture = Effect.fn(function* (open = Effect.void) {
  const written = yield* Ref.make<Entry[]>([]);
  const puts = yield* Queue.unbounded<string>();
  const news = yield* Queue.unbounded<FeedNews>();
  const feed = yield* makeConversationFeed({
    emitMs: 100,
    session: () => ({
      view: Effect.succeed(view),
      transcript: () => Ref.get(written),
      open: () => open,
      send: () => Effect.succeed(undefined),
    }),
    emit: (change) => Queue.offer(news, change).pipe(Effect.asVoid),
  });
  return { feed, puts, news, written };
});

it.effect(
  "duplicate sends share a refused write's outcome and leave the ID available for retry",
  () =>
    Effect.gen(function* () {
      const { feed, puts } = yield* fixture();
      const release = yield* Deferred.make<void>();
      const failure = matterFailureOf({ code: "AGENT_JOURNAL_FAILED", message: "Disk full" });
      const put = Effect.gen(function* () {
        yield* Queue.offer(puts, "message");
        yield* Deferred.await(release);
        return yield* Effect.fail(failure);
      });
      const first = yield* feed.keep("message", () => put).pipe(Effect.result, Effect.forkScoped);
      yield* Queue.take(puts);
      const duplicate = yield* feed
        .keep("message", () => put)
        .pipe(Effect.result, Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(first)).toMatchObject({ _tag: "Failure", failure });
      expect(yield* Fiber.join(duplicate)).toMatchObject({ _tag: "Failure", failure });
      expect(yield* Queue.size(puts)).toBe(0);
      const retry = yield* feed
        .keep("message", () => Effect.sync(() => feed.settle("message")))
        .pipe(Effect.forkScoped);
      yield* Fiber.join(retry);
    }),
);

it.effect(
  "acknowledgement publishes the saved entry before the send ends and consumes its pending batch",
  () =>
    Effect.gen(function* () {
      const { feed, written, news } = yield* fixture();
      const entry: Entry = {
        kind: "user",
        id: "message",
        text: "Hello",
        at: 0,
        delivery: { state: "queued", position: [1] },
      };
      yield* feed.keep(entry.id, () =>
        Ref.set(written, [entry]).pipe(
          Effect.andThen(
            Effect.sync(() => {
              feed.entries([entry]);
              feed.settle(entry.id);
            }),
          ),
        ),
      );
      expect(yield* Queue.take(news)).toEqual({
        seq: 1,
        feed: expect.any(String),
        entries: [entry],
        places: { message: 0 },
      });
      yield* TestClock.adjust(100);
      expect(yield* Queue.size(news)).toBe(0);
      expect((yield* feed.at([])).seq).toBe(1);
    }),
);

it.effect("closing its scope ends a background open and its pending news timer", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const ended = yield* Deferred.make<void>();
    const scope = yield* Scope.make();
    const { feed, news } = yield* fixture(
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Deferred.succeed(ended, undefined)),
      ),
    ).pipe(Scope.provide(scope));
    yield* feed.keep("message", () =>
      Effect.sync(() => {
        feed.changed();
        feed.settle("message");
      }),
    );
    yield* Deferred.await(started);
    feed.changed();
    yield* Scope.close(scope, Exit.void);
    yield* Deferred.await(ended);
    yield* TestClock.adjust(100);
    expect(yield* Queue.size(news)).toBe(1);
  }),
);

it.effect("news arriving during a batch is published once under a small scheduler budget", () =>
  Effect.gen(function* () {
    for (let budget = 8; budget <= 32; budget += 1) {
      for (let shift = 0; shift < 8; shift += 1)
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { feed, news } = yield* fixture();
            const entry = (id: string): Entry => ({
              kind: "user",
              id,
              text: id,
              at: 0,
              delivery: { state: "queued", position: [1] },
            });
            feed.entries([entry("first")]);
            const arriving = yield* Effect.gen(function* () {
              for (let step = 0; step < shift; step += 1) yield* Effect.yieldNow;
              feed.entries([entry("second")]);
            }).pipe(Effect.forkScoped);
            const publishing = yield* feed
              .flush()
              .pipe(Effect.provideService(References.MaxOpsBeforeYield, budget), Effect.forkScoped);
            yield* Fiber.join(arriving);
            yield* Fiber.join(publishing);
            yield* feed.flush();
            const changes = yield* Queue.takeAll(news);
            expect(
              changes
                .flatMap((change) => change.entries ?? [])
                .map((item) => item.id)
                .sort(),
            ).toEqual(["first", "second"]);
            expect(changes.map((change) => change.seq)).toEqual(
              changes.map((_, index) => index + 1),
            );
          }),
        );
    }
  }),
);

it.effect("a person's message whose ID the conversation already holds is not sent again", () =>
  Effect.gen(function* () {
    const written = yield* Ref.make<Entry[]>([
      {
        kind: "user",
        id: "message",
        text: "Hello",
        at: 0,
        delivery: { state: "accepted", turn: "turn" },
      },
    ]);
    const sent = yield* Ref.make<string[]>([]);
    /** What the journal does once it wrote a message: the feed's own, once made. */
    let journaled: (id: string) => void = () => {};
    const feed = yield* makeConversationFeed({
      emitMs: 100,
      session: () => ({
        view: Effect.succeed(view),
        transcript: () => Ref.get(written),
        open: () => Effect.void,
        // What it is sent is written at once, as a journal would.
        send: (message: { id?: string }) =>
          Ref.update(sent, (ids) => [...ids, message.id ?? ""]).pipe(
            Effect.andThen(Effect.sync(() => void journaled(message.id ?? ""))),
            Effect.as(undefined),
          ),
      }),
      emit: () => Effect.void,
    });
    journaled = feed.settle;
    // The same message again, as a page sends it once its computer is back.
    yield* feed.person({ id: "message", text: "Hello" });
    expect(yield* Ref.get(sent)).toEqual([]);
  }),
);

it.effect(
  "a record the journal doesn't hold yet has no place, through the agent process's JSON",
  () =>
    Effect.gen(function* () {
      const { feed, news } = yield* fixture();
      const entry: Entry = {
        kind: "user",
        id: "waits",
        text: "Hello",
        at: 0,
        delivery: { state: "queued", position: [1] },
      };
      feed.entries([entry]);
      yield* feed.flush();
      const told = yield* Queue.take(news);
      expect(JSON.parse(JSON.stringify(told))).toEqual({
        seq: 1,
        feed: expect.any(String),
        entries: [entry],
        places: {},
      });
    }),
);

it.effect(
  "a snapshot says which feed it stands in, and at which news each record was last told",
  () =>
    Effect.gen(function* () {
      const { feed, written } = yield* fixture();
      const other = yield* fixture();
      const message = (id: string): Entry => ({
        kind: "user",
        id,
        text: id,
        at: 0,
        delivery: { state: "queued", position: [1] },
      });
      yield* Ref.set(written, [message("before"), message("a"), message("b")]);
      feed.entries([message("a")]);
      yield* feed.flush();
      feed.entries([message("b")]);
      yield* feed.flush();
      const at = yield* feed.at(yield* Ref.get(written));
      expect(at).toMatchObject({ seq: 2, told: { a: 1, b: 2 } });
      // What waits to be told isn't yet.
      feed.entries([message("a")]);
      expect((yield* feed.at(yield* Ref.get(written))).told).toEqual({ a: 1, b: 2 });
      expect((yield* other.feed.at([])).feed).not.toBe(at.feed);
    }),
);

it.effect(
  "a long text that only grew says where it goes on, and is told whole while short and after a rewrite, a snapshot or its turn",
  () =>
    Effect.gen(function* () {
      const { feed, news } = yield* fixture();
      const reply = (text: string): Entry => ({
        kind: "agent",
        id: "reply",
        turn: "turn",
        engine: "claude",
        text,
        at: 0,
      });
      const told = Effect.fn(function* (...entries: Entry[]) {
        feed.entries(entries);
        yield* feed.flush();
        const change = yield* Queue.take(news);
        // Quarks read these: whole, whatever the pages are sent.
        expect(change.entries).toEqual(entries);
        return change.grown;
      });
      const long = "x".repeat(GROWN_FROM);
      expect(yield* told(reply(long.slice(2)))).toBeUndefined();
      expect(yield* told(reply(long.slice(1)))).toBeUndefined();
      expect(yield* told(reply(long))).toEqual({ reply: GROWN_FROM - 1 });
      expect(yield* told(reply(`${long}\ud83d`))).toEqual({ reply: GROWN_FROM });
      // From before the half of the emoji, which a page couldn't be sent.
      expect(yield* told(reply(`${long}\ud83d\ude00 on`))).toEqual({ reply: GROWN_FROM });
      expect(yield* told(reply(`Anew ${long}`))).toBeUndefined();
      // The journal it is read from may be behind what was told.
      yield* feed.at([]);
      expect(yield* told(reply(`Anew ${long}.`))).toBeUndefined();
      const turn: Entry = {
        kind: "turn",
        id: "turn",
        at: 1,
        engine: "claude",
        outcome: "completed",
      };
      expect(yield* told(reply(`Anew ${long}..`), turn)).toEqual({ reply: GROWN_FROM + 6 });
      expect(yield* told(reply(`Anew ${long}...`))).toBeUndefined();
    }),
);
