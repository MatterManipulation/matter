import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import type { SteerOutcome } from "../src/agent/drivers/engine.ts";
import { queuedEntry } from "../src/agent/turns.ts";
import {
  acknowledged,
  connection,
  conversation,
  done,
  place,
  test,
  testScope,
  text,
  tool,
  turnOf,
  turnsOf,
  wait,
} from "./agent-turns-harness.ts";

test("a message typed mid-turn is steered in, or waits in the queue for its own turn when the engine says so", () =>
  Effect.gen(function* () {
    let result: SteerOutcome = { kind: "joined" };
    let reply = Promise.resolve();
    let replied = () => {};
    const chat = conversation();
    const { port, prompts, state } = connection({
      steer: async () => {
        await reply;
        return result;
      },
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    // Taken once written; the engine's reply settles it after.
    reply = new Promise((resolve) => {
      replied = resolve;
    });
    yield* wait(turns.steer({ kind: "user", text: "also this" }));
    expect(chat.of("user").at(-1)).toMatchObject({
      text: "also this",
      delivery: { state: "sending" },
    });
    replied();
    yield* acknowledged();
    expect(chat.of("user").map((entry) => [entry.text, entry.delivery.state])).toEqual([
      ["first", "accepted"],
      ["also this", "accepted"],
    ]);
    // The engine has no turn running: the message was never sent, and waits
    // in the queue for a turn of its own, as one record.
    result = { kind: "not-taken" };
    yield* wait(turns.steer({ kind: "user", text: "then this" }));
    yield* acknowledged();
    expect(prompts).toHaveLength(1);
    const [, , next] = chat.of("user");
    // In the place it took as it was sent: each steer takes one, "also this" the first.
    expect(next).toMatchObject({
      text: "then this",
      delivery: { state: "queued", position: [2] },
    });
    // The engine went quiet before it said: unknown, never guessed.
    result = { kind: "unknown" };
    yield* wait(turns.steer({ kind: "user", text: "one more" }));
    yield* acknowledged();
    expect(state.ended).toBe(false);
    expect(chat.of("user").at(-1)).toMatchObject({
      text: "one more",
      delivery: { state: "unknown" },
    });
  }));

test("a steer the engine runs as a turn of its own after the one it was sent into starts that turn, and the queue waits for it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection({ steer: async () => ({ kind: "later" }) });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    yield* wait(turns.steer({ kind: "user", text: "then this" }));
    yield* acknowledged();
    prompts[0]?.answer(done);
    yield* acknowledged();
    // The engine still has it, to run next: nothing from the queue starts first.
    expect(yield* turns.running).toBe(false);
    expect(yield* turns.busy).toBe(true);
    const steered = chat.of("user").find((entry) => entry.text === "then this");
    yield* wait(turns.update({ kind: "turn-started", turn: "t2", message: steered?.id }, port));
    const own = chat.of("user").find((entry) => entry.text === "then this");
    expect(own?.delivery).toEqual({ state: "accepted", turn: "t2" });
    expect(chat.of("start").map((entry) => entry.turn)).toEqual([turnOf(chat.of("user")[0]), "t2"]);
    yield* wait(turns.update({ kind: "turn-ended", turn: "t2", end: done }, port));
    expect(yield* turns.busy).toBe(false);
    expect(chat.of("turn").map((entry) => entry.outcome)).toEqual(["completed", "completed"]);
    expect(prompts).toHaveLength(1);
  }));

test("Stop stops a turn the engine began itself, and a message typed meanwhile is steered into it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, state } = connection({ steer: async () => ({ kind: "joined" }) });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.update({ kind: "turn-started", turn: "e1" }, port));
    expect(yield* wait(turns.steer({ kind: "user", text: "also this" }))).toBe(true);
    yield* acknowledged();
    expect(chat.of("user")).toMatchObject([{ text: "also this", delivery: { state: "accepted" } }]);
    yield* wait(turns.stop());
    expect(state.cancelled).toBe(1);
    yield* wait(
      turns.update({ kind: "turn-ended", turn: "e1", end: { outcome: "cancelled" } }, port),
    );
    expect(chat.of("turn")).toMatchObject([{ id: "e1", outcome: "cancelled" }]);
  }));

test("a steer the engine answers after the turn ended still waits for its own turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    let reply!: (result: SteerOutcome) => void;
    const { port, prompts } = connection({
      steer: () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    const steering = yield* turns
      .steer({ kind: "user", text: "then this" })
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    yield* acknowledged();
    // The turn ends while the steer is in flight; only then does the engine say it had no turn.
    prompts[0]?.answer(done);
    yield* acknowledged();
    reply({ kind: "not-taken" });
    yield* Fiber.join(steering);
    yield* acknowledged();
    expect(prompts.map((prompt) => prompt.text)).toEqual(["first"]);
    // It wasn't taken into the first turn, so it isn't marked as received there.
    expect(chat.of("user").find((entry) => entry.text === "then this")?.delivery.state).toBe(
      "queued",
    );
  }));

test("Stop never loses a steer the engine didn't read: the person's goes back to their box, one that came for them starts the next turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const replies: ((result: SteerOutcome) => void)[] = [];
    const { port, prompts } = connection({
      steer: () =>
        new Promise((resolve) => {
          replies.push(resolve);
        }),
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    const steering = [
      turns.steer({ kind: "user", text: "then this" }),
      turns.steer({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." }),
      turns.steer({
        kind: "user",
        id: "s-1@1",
        text: "What's on today?",
        schedule: { id: "s-1", occurrence: "s-1@1" },
      }),
    ];
    yield* Effect.all(steering, { concurrency: 1 });
    yield* acknowledged();
    yield* wait(turns.stop());
    // The engine's interrupt took them back unread.
    for (const reply of replies) reply({ kind: "not-taken" });

    yield* acknowledged();
    prompts[0]?.answer({ outcome: "cancelled" });
    yield* acknowledged();
    expect(
      [...chat.of("user"), ...chat.of("matter")].map((entry) => [entry.text, entry.delivery.state]),
    ).toEqual([
      ["first", "accepted"],
      ["then this", "returning"],
      ["What's on today?", "queued"],
      ["Task t-1 finished.", "queued"],
    ]);
  }));
test("a steer still waiting for its reply when Matter quits starts nothing, whatever the reply", () =>
  Effect.gen(function* () {
    const chat = conversation();
    let reply!: (result: SteerOutcome) => void;
    const { port, prompts } = connection({
      steer: () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    const steering = yield* turns
      .steer({ kind: "user", text: "then this" })
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    yield* acknowledged();
    yield* wait(turns.interrupt("Matter quit"));
    expect(chat.of("user").at(-1)).toMatchObject({
      text: "then this",
      delivery: { state: "unknown" },
    });
    // The engine answers once Matter has let the turn go: it had no turn to take it into.
    reply({ kind: "not-taken" });
    yield* Fiber.join(steering);
    yield* acknowledged();
    expect(prompts.map((prompt) => prompt.text)).toEqual(["first"]);
    expect(yield* turns.running).toBe(false);
    expect(chat.of("user").map((entry) => [entry.text, entry.delivery.state])).toEqual([
      ["first", "accepted"],
      ["then this", "unknown"],
    ]);
  }));

test("a message typed while the turn is stopping isn't steered into it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const steered: string[] = [];
    const { port, prompts } = connection({
      steer: async (text) => {
        steered.push(text);
        return { kind: "joined" };
      },
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
    yield* wait(turns.stop());
    expect(yield* wait(turns.steer({ kind: "user", text: "do this instead" }))).toBe(false);
    expect(steered).toEqual([]);
    prompts[0]?.answer({ outcome: "cancelled" });
    yield* acknowledged();
    expect(prompts.map((prompt) => prompt.text)).toEqual(["long job"]);
  }));

test("a steer whose turn ends while its attachments are read never goes into the next turn: it waits for its own", () =>
  Effect.gen(function* () {
    const shot = {
      id: "7c6b1d1e-0000-4000-8000-000000000006",
      name: "shot.png",
      kind: "image" as const,
      type: "image/png",
      size: 3,
    };
    let read!: () => void;
    const steered: string[] = [];
    const c = conversation();
    const { port, prompts } = connection({
      steer: async (text) => {
        steered.push(text);
        return { kind: "joined" };
      },
      attach: async (attachments) => {
        await new Promise<void>((resolve) => {
          read = resolve;
        });
        return attachments.map((a) => ({ kind: "text" as const, text: `[${a.name}]` }));
      },
    });
    const turns = turnsOf(c.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    expect(
      yield* wait(turns.steer({ kind: "user", id: "late", text: "look", attachments: [shot] })),
    ).toBe(true);
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(c.of("turn")).toHaveLength(1);
    read();
    yield* acknowledged();
    expect(c.of("user").find((entry) => entry.id === "late")?.delivery.state).toBe("queued");
    expect(steered).toEqual([]);
  }));

test("Send now stops the turn and sends what waited when it was pressed as the next turn, in order, whatever the engine says became of it in the race", () =>
  Effect.gen(function* () {
    for (const late of ["not-taken", "joined", "unknown"] as const) {
      const answers: ((outcome: SteerOutcome) => void)[] = [];
      const chat = conversation();
      const { port, prompts } = connection({
        // Held in the engine's queue for its next step, as Claude holds one.
        steer: (_text, held) =>
          new Promise<SteerOutcome>((resolve) => {
            held();
            answers.push(resolve);
          }),
      });
      const turns = turnsOf(chat.sink, "s1", "claude");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "run the tests" }, place)));
      yield* wait(turns.update(tool("c1", { title: "npm test", status: "in_progress" }), port));
      yield* wait(turns.steer({ kind: "user", id: "first", text: "skip the slow ones" }));
      yield* wait(turns.steer({ kind: "user", id: "second", text: "and the flaky one" }));
      yield* acknowledged();
      // What the view heard: each as it was held, then nothing once stopped.
      expect(chat.sendNow).toEqual([["first"], ["first", "second"]]);
      expect(yield* wait(turns.sendNow(["first", "second"]))).toBe(true);
      expect(chat.sendNow.at(-1)).toEqual([]);
      // The stopped turn ends before the engine says what became of them.
      prompts[0]?.answer({ outcome: "cancelled" });
      yield* acknowledged();
      expect(chat.of("turn")).toEqual([expect.objectContaining({ outcome: "cancelled" })]);
      // Recorded as Send now's, for whoever hears of its end (a helper's parent).
      expect(chat.of("turn")[0]).toHaveProperty("sentNow", true);
      const queued = (id: string) => {
        const message = chat.entries.get(id);
        return message?.kind === "user" && message.delivery.state === "queued"
          ? message.delivery.position
          : undefined;
      };
      expect(queued("first")).toBeUndefined();
      for (const answer of answers) answer({ kind: late });
      yield* acknowledged();
      // Waiting when pressed, both go first in the queue, in the order sent, as
      // the same records, even one the engine took in the race with the stop.
      expect([queued("first"), queued("second")]).toEqual([
        [0, 0],
        [0, 1],
      ]);
      expect(chat.of("matter")).toEqual([]);
    }
  }));

test("a second Send now while the turn stops, as from another view, keeps what the first sends", () =>
  Effect.gen(function* () {
    const answers: ((outcome: SteerOutcome) => void)[] = [];
    const chat = conversation();
    const { port, prompts } = connection({
      steer: (_text, held) =>
        new Promise<SteerOutcome>((resolve) => {
          held();
          answers.push(resolve);
        }),
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "run the tests" }, place)));
    yield* wait(turns.update(tool("c1", { title: "npm test", status: "in_progress" }), port));
    yield* wait(turns.steer({ kind: "user", id: "first", text: "skip the slow ones" }));
    yield* wait(turns.steer({ kind: "user", id: "second", text: "and the flaky one" }));
    yield* acknowledged();
    expect(yield* wait(turns.sendNow(["first", "second"]))).toBe(true);
    // The other view saw none waiting any more by then.
    expect(yield* wait(turns.sendNow(["first"]))).toBe(true);
    prompts[0]?.answer({ outcome: "cancelled" });
    for (const answer of answers) answer({ kind: "not-taken" });
    yield* acknowledged();
    const queued = (id: string) => {
      const message = chat.entries.get(id);
      return message?.kind === "user" && message.delivery.state === "queued"
        ? message.delivery.position
        : undefined;
    };
    expect([queued("first"), queued("second")]).toEqual([
      [0, 0],
      [0, 1],
    ]);
  }));

test("Send now sends nothing the agent has gone on from, nor what the engine took before the press, nor one whose acknowledgement is still on its way: none waits", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection({
      steer: (_text, held) =>
        new Promise<SteerOutcome>(() => {
          held();
        }),
    });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "run the tests" }, place)));
    yield* wait(turns.update(tool("c1", { title: "npm test", status: "in_progress" }), port));
    yield* wait(turns.steer({ kind: "user", id: "steer", text: "skip the slow ones" }));
    // The agent's words before the call ends are its answer from before.
    yield* wait(turns.update(text("Running…"), port));
    expect(chat.sendNow.at(-1)).toEqual(["steer"]);
    yield* wait(turns.update(tool("c1", { title: "npm test", status: "completed" }), port));
    yield* wait(turns.update(text("Skipping them.", "m2"), port));
    expect(chat.sendNow.at(-1)).toEqual([]);
    // A press now only stops: nothing waits to send.
    expect(yield* wait(turns.sendNow(["steer"]))).toBe(true);
    expect(yield* turns.stopping).toBe(true);
    expect(chat.entries.get("steer")).toMatchObject({ delivery: { state: "sending" } });

    // Codex takes a steer at once: delivered before any press, it never waits.
    const codex = conversation();
    const taken = connection({ steer: async () => ({ kind: "joined" }) });
    const running = turnsOf(codex.sink, "s1", "codex");
    yield* wait(
      running.start(taken.port, queuedEntry({ kind: "user", text: "run the tests" }, place)),
    );
    yield* wait(
      running.update(tool("c1", { title: "npm test", status: "in_progress" }), taken.port),
    );
    yield* wait(running.steer({ kind: "user", id: "taken", text: "skip the slow ones" }));
    yield* acknowledged();
    expect(codex.entries.get("taken")).toMatchObject({ delivery: { state: "accepted" } });
    // While its acknowledgement was on its way, and after, it never waited.
    expect(codex.sendNow.flat()).toEqual([]);
    // One whose acknowledgement never comes doesn't wait either.
    const pending = conversation();
    const unanswered = connection({ steer: () => new Promise<SteerOutcome>(() => {}) });
    const asking = turnsOf(pending.sink, "s1", "codex");
    yield* wait(
      asking.start(unanswered.port, queuedEntry({ kind: "user", text: "run the tests" }, place)),
    );
    yield* wait(asking.steer({ kind: "user", id: "asked", text: "skip the slow ones" }));
    yield* acknowledged();
    expect(pending.sendNow.flat()).toEqual([]);
  }));
