import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { publicState } from "../src/agent/public-agent.ts";
import { makeKept } from "../src/server/agent/kept.ts";
import { sessionHarness } from "./session-harness.ts";

it.effect("a session carries the time work began through streaming, waits, and the next turn", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { access: "asks" });
    expect(publicState(yield* h.session.view, false).folder).toBe("/tmp");
    yield* h.session.send({ text: "Plan the garden" });
    const c = yield* h.opened;
    const prompt = yield* Queue.take(c.prompts);
    const since = yield* Clock.currentTimeMillis;
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    yield* TestClock.adjust(180_000);
    yield* c.emit({ kind: "text", turn: prompt.turn, message: "reply", delta: "Reading" });
    yield* h.whenEntry((entry) => entry.kind === "agent");
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    const ask = yield* c.host
      .approve({
        id: "approval",
        title: "Write the plan",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
      })
      .pipe(Effect.forkScoped);
    const waiting = yield* h.whenView((view) => view.approvals.length > 0);
    expect(waiting.activity).toEqual({ state: "approval", since: waiting.approvals[0]?.askedAt });
    const approval = waiting.approvals[0];
    if (!approval) throw new Error("Approval missing");
    yield* h.session.answer(approval.id, "allow");
    yield* Fiber.join(ask);
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    yield* h.finish(c, prompt.turn);
    expect((yield* h.whenView((view) => !view.running)).activity).toBeUndefined();
    yield* h.session.send({ text: "Next" });
    yield* Queue.take(c.prompts);
    expect((yield* h.session.view).activity).toEqual({ state: "working", since: since + 180_000 });
  }),
);

it.effect("a failed turn needs the person from its recorded end, also after loading it again", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "Go" });
    const c = yield* h.opened;
    const prompt = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: prompt.turn,
      end: { outcome: "failed", said: "Service unavailable" },
    });
    const ended = yield* h.whenEntry((entry) => entry.kind === "turn");
    const view = yield* h.whenView((view) => !view.running);
    expect(view.activity).toEqual({ state: "failed", since: ended.at });
    const reopened = yield* sessionHarness({}, { written: h.disk.text });
    expect((yield* reopened.session.view).activity).toEqual({ state: "failed", since: ended.at });
    yield* h.session.close("The agent was deleted");
    expect((yield* h.session.view).activity).toBeUndefined();
  }),
);

it.effect(
  "structured background work stands waiting, with an activity time, and leaves when it ends",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const c = yield* h.opened;
      yield* h.whenView((view) => view.connection.state === "ready");
      yield* c.emit({ kind: "background", running: true });
      const view = yield* h.whenView((view) => view.background === true);
      // Its turn does nothing: it waits on the work it sent off.
      expect(view.activity).toEqual({ state: "waiting", since: yield* Clock.currentTimeMillis });
      yield* c.emit({ kind: "background", running: false });
      expect((yield* h.whenView((view) => !view.background)).activity).toBeUndefined();
    }),
);

it.effect(
  "main publishes names, engines, activity changes and removal for the same conversation",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      const view = yield* h.session.view;
      const kept = yield* makeKept();
      const owner = {
        kind: "quark",
        installation: "installation-one",
        key: "thread",
        record: "record-one",
      } as const;
      const about = { quark: { id: "code", title: "Code" }, name: "Fix navigation", place: "Code" };
      yield* kept.quarkView(owner, about, { ...view, activity: { state: "working", since: 12 } });
      expect(yield* SubscriptionRef.get(kept.activity)).toEqual([
        { owner, ...about, engine: "claude", activity: { state: "working", since: 12 } },
      ]);
      yield* kept.quarkView(
        owner,
        { ...about, name: "Navigation" },
        { ...view, engine: "codex", activity: { state: "failed", since: 40 } },
      );
      expect(yield* SubscriptionRef.get(kept.activity)).toMatchObject([
        { name: "Navigation", engine: "codex", activity: { state: "failed", since: 40 } },
      ]);
      yield* kept.quarkView(owner, about, view);
      expect(yield* SubscriptionRef.get(kept.activity)).toEqual([
        { owner, ...about, engine: "claude" },
      ]);
      yield* kept.forgetQuark(owner.installation);
      expect(yield* SubscriptionRef.get(kept.activity)).toEqual([]);
    }),
);
