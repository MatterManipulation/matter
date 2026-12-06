import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { MissingAttachment, UnreadableAttachment } from "../src/agent/attachment-blocks.ts";
import { EngineEnded, EngineRefused, EngineUnreadable } from "../src/agent/drivers/engine.ts";
import { queuedEntry, STOP_SETTLE_MS } from "../src/agent/turns.ts";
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

test("a turn writes its message before sending it, streams verbatim, and settles once", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    expect(
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place))),
    ).toBe(true);
    expect(chat.written[0]).toMatchObject({
      kind: "user",
      text: "hello",
      delivery: { state: "sending" },
    });
    expect(prompts.map((prompt) => prompt.text)).toEqual(["hello"]);
    yield* wait(turns.update(text("Hel"), port));
    yield* wait(turns.update(text("lo, wor"), port));
    yield* wait(turns.update(text("ld"), port));
    yield* wait(turns.update(tool("t1", { title: "Read file" }), port));
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("agent").map((entry) => entry.text)).toEqual(["Hello, world"]);
    // A call that never reported a status counts as completed at a clean end.
    expect(chat.of("tool")).toMatchObject([{ id: "s1:t1", status: "completed" }]);
    expect(chat.of("user")).toMatchObject([{ delivery: { state: "accepted" } }]);
    expect(chat.of("turn")).toMatchObject([{ outcome: "completed" }]);
    expect(yield* turns.running).toBe(false);
  }));

test("an answer and the connection ending at once settle the turn once", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts, state } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
    prompts[0]?.answer(done);
    state.ended = true;
    yield* wait(turns.connectionEnded("Claude stopped"));
    yield* acknowledged();
    expect(chat.written.filter((entry) => entry.kind === "turn")).toHaveLength(1);
  }));

test("a message that couldn't be written is never sent", () =>
  Effect.gen(function* () {
    const chat = conversation({ failWrites: true });
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    expect(
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place))),
    ).toBe(false);
    expect(prompts).toEqual([]);
    expect(yield* turns.running).toBe(false);
  }));

test("what the engine received is accepted, rejected or unknown, never guessed", () =>
  Effect.gen(function* () {
    // A turn the engine ran and cancelled had its prompt.
    {
      const chat = conversation();
      const { port, prompts } = connection();
      const turns = turnsOf(chat.sink, "s1", "claude");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
      prompts[0]?.answer({ outcome: "cancelled" });
      yield* acknowledged();
      expect(chat.of("user")).toMatchObject([{ delivery: { state: "accepted" } }]);
      expect(chat.of("turn")).toMatchObject([{ outcome: "cancelled" }]);
    }
    // One it never started has no turn to end: the message says what became of it.
    for (const [failure, delivery] of [
      [
        new EngineRefused({
          message: "Codex didn't take this message",
          detail: { report: "turn/start: no such thread" },
        }),
        { state: "rejected", reason: "Codex didn't take this message" },
      ],
      [new EngineEnded({ message: "The engine's connection closed" }), { state: "unknown" }],
      [
        new EngineUnreadable({ message: "It answered what Matter can't read" }),
        { state: "unknown" },
      ],
    ] as const) {
      const chat = conversation();
      const { port, prompts } = connection({ holds: true });
      const turns = turnsOf(chat.sink, "s1", "claude");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
      prompts[0]?.fail(failure);
      yield* acknowledged();
      expect(chat.of("user")).toMatchObject([{ delivery }]);
      expect(chat.of("turn")).toEqual([]);
    }
    // A refusal that comes once its connection has ended says nothing sure:
    // whether the engine took it is unknown.
    {
      const chat = conversation();
      const { port, state, prompts } = connection({ holds: true });
      const turns = turnsOf(chat.sink, "s1", "claude");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
      state.ended = true;
      prompts[0]?.fail(new EngineRefused({ message: "Codex didn't take this message" }));
      yield* acknowledged();
      expect(chat.of("user")).toMatchObject([
        { delivery: { state: "unknown", turn: prompts[0]?.turn } },
      ]);
    }
    // The connection ending before the engine started it: unknown, under the
    // turn it would have been, which never started.
    const chat = conversation();
    const { port, state, prompts } = connection({ holds: true });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
    state.ended = true;
    yield* wait(turns.connectionEnded("Claude stopped: exit 1"));
    expect(chat.of("user")).toMatchObject([
      { delivery: { state: "unknown", turn: prompts[0]?.turn } },
    ]);
    expect(chat.of("turn")).toEqual([]);
  }));

test("a turn the engine begins itself runs as any: shown running, its start and end written, its work its own", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.update({ kind: "turn-started", turn: "e1" }, port));
    expect(yield* turns.running).toBe(true);
    expect(chat.running).toEqual([true]);
    expect(chat.of("start")).toMatchObject([{ turn: "e1" }]);
    yield* wait(turns.update(text("Done.", "m", "e1"), port));
    expect(chat.of("agent")).toMatchObject([{ text: "Done.", turn: "e1" }]);
    yield* wait(turns.update({ kind: "turn-ended", turn: "e1", end: done }, port));
    expect(yield* turns.running).toBe(false);
    expect(chat.of("turn")).toMatchObject([{ id: "e1", outcome: "completed" }]);
    expect(chat.running).toEqual([true, false]);
  }));

test("a turn the engine begins while Matter's message is on its way runs first, and Matter's starts after it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection({ holds: true });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "next" }, place)));
    yield* wait(turns.update({ kind: "turn-started", turn: "e1" }, port));
    yield* wait(turns.update(text("Done.", "m", "e1"), port));
    expect(chat.of("agent")).toMatchObject([{ text: "Done.", turn: "e1" }]);
    yield* wait(turns.update({ kind: "turn-ended", turn: "e1", end: done }, port));
    // Matter's is still on its way.
    expect(yield* turns.running).toBe(true);
    prompts[0]?.answer(done);
    yield* acknowledged();
    const mine = turnOf(chat.of("user")[0]);
    expect(chat.of("turn").map((entry) => entry.id)).toEqual(["e1", mine]);
    expect(chat.of("user")[0]).toMatchObject({ delivery: { state: "accepted" } });
  }));

test("a turn being stopped takes nothing into it, and settles as stopped when Matter quits or its connection ends", () =>
  Effect.gen(function* () {
    for (const end of ["interrupt", "connectionEnded"] as const) {
      const chat = conversation();
      const { port, prompts, state } = connection({ steer: async () => ({ kind: "joined" }) });
      const turns = turnsOf(chat.sink, "s1", "claude");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
      yield* wait(turns.stop());
      // Not taken: it is the caller's to queue.
      expect(yield* wait(turns.steer({ kind: "user", text: "then this" }))).toBe(false);
      state.ended = end === "connectionEnded";
      yield* wait(
        end === "interrupt" ? turns.interrupt("Matter quit") : turns.connectionEnded("gone"),
      );
      expect(prompts).toHaveLength(1);
      expect(chat.of("turn")).toMatchObject([{ outcome: "cancelled" }]);
      expect(chat.of("user").map((entry) => entry.text)).toEqual(["long job"]);
    }
  }));

test("a connection's end settles no turn on the connection that replaced it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const old = connection();
    const replacement = connection({ steer: async () => ({ kind: "not-taken" }) });
    const turns = turnsOf(chat.sink, "s2", "claude");
    old.state.ended = true;
    yield* wait(
      turns.start(replacement.port, queuedEntry({ kind: "user", text: "on the new one" }, place)),
    );
    yield* wait(turns.steer({ kind: "user", text: "then this" }));
    yield* acknowledged();
    // The old connection's end is heard only once its process has gone.
    yield* wait(turns.connectionEnded("Reconnected"));
    expect(yield* turns.running).toBe(true);
    expect(chat.of("turn")).toEqual([]);
    replacement.prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("turn")).toMatchObject([{ outcome: "completed" }]);
    expect(chat.of("user").at(-1)).toMatchObject({
      text: "then this",
      delivery: { state: "queued", position: [1] },
    });
  }));

test("Matter's message the engine wouldn't take waits in the queue again, by one record", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection({ steer: async () => ({ kind: "not-taken" }) });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
    expect(yield* wait(turns.steer({ kind: "matter", id: "m-1", text: "Task done." }))).toBe(true);
    yield* acknowledged();
    // Its last record is the one a crash would leave: queued, never sent.
    expect(chat.written.filter((entry) => entry.id === "m-1").at(-1)).toMatchObject({
      delivery: { state: "queued", position: [1] },
    });
    // Being stopped, the turn takes none of Matter's: it isn't written here at all.
    yield* wait(turns.stop());
    expect(yield* wait(turns.steer({ kind: "matter", id: "m-2", text: "Another." }))).toBe(false);
    prompts[0]?.answer({ outcome: "cancelled" });
    yield* acknowledged();
    expect(prompts.map((prompt) => prompt.text)).toEqual(["long job"]);
    expect(chat.of("matter").map((entry) => entry.id)).toEqual(["m-1"]);
  }));

test("two sends at once start one turn: the second, after the first in order, finds it taken", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    chat.hold();
    const first = yield* turns
      .start(port, queuedEntry({ kind: "user", text: "one" }, place))
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    const second = yield* turns
      .start(port, queuedEntry({ kind: "user", text: "two" }, place))
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    chat.release();
    expect(yield* Fiber.join(first)).toBe(true);
    expect((yield* Fiber.await(second))._tag).toBe("Failure");
    yield* acknowledged();
    expect(prompts.map((prompt) => prompt.text)).toEqual(["one"]);
  }));

test("Stop wins over an answer that crosses it, and its timer never outlives its turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts, state } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
    yield* wait(turns.update(tool("t1", { title: "Build", status: "in_progress" }), port));
    chat.hold();
    const stopping = yield* turns.stop().pipe(Effect.forkIn(testScope, { startImmediately: true }));
    prompts[0]?.answer(done);
    chat.release();
    yield* Fiber.join(stopping);
    yield* acknowledged();
    expect(chat.of("turn")).toMatchObject([{ outcome: "cancelled" }]);
    yield* TestClock.adjust(STOP_SETTLE_MS);
    expect(state.killed).toBeUndefined();
  }));

test("a message its engine refuses reads as running until its refusal is written", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection({ holds: true });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
    prompts[0]?.fail(new EngineRefused({ message: "The engine broke" }));
    yield* acknowledged();
    expect(chat.of("user")).toMatchObject([
      { delivery: { state: "rejected", reason: "The engine broke" } },
    ]);
    const end = chat.heard.findIndex(
      (each) =>
        typeof each !== "boolean" && each.kind === "user" && each.delivery.state === "rejected",
    );
    expect(end).toBeGreaterThan(-1);
    // Nothing hears it at rest before the end it has.
    expect(chat.heard.indexOf(false, chat.heard.lastIndexOf(true))).toBeGreaterThan(end);
    expect(yield* turns.running).toBe(false);
  }));

test("Stop while a message is still being written: it never goes, and no turn ends", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    chat.hold();
    const started = yield* turns
      .start(port, queuedEntry({ kind: "user", text: "hello" }, place))
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    // Its start is taken, its message's write waiting on the disk.
    yield* TestClock.adjust(0);
    expect(yield* turns.running).toBe(true);
    const stopped = yield* turns.stop().pipe(Effect.forkIn(testScope, { startImmediately: true }));
    chat.release();
    yield* Fiber.join(started);
    yield* Fiber.join(stopped);
    yield* acknowledged();
    expect(prompts).toEqual([]);
    expect(chat.of("user")).toMatchObject([{ text: "hello", delivery: { state: "returning" } }]);
    expect(chat.of("turn")).toEqual([]);
    expect(chat.running.at(-1)).toBe(false);
  }));

test("a turn given back unsent, its message unwritten, isn't shown as running", () =>
  Effect.gen(function* () {
    const chat = conversation({ failWrites: true });
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    expect(
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place))),
    ).toBe(false);
    expect(chat.running).toEqual([true, false]);
  }));

test("a message's attachments go after its words, as its connection takes them; a missing copy refuses the message", () =>
  Effect.gen(function* () {
    const shot = {
      id: "7c6b1d1e-0000-4000-8000-000000000005",
      name: "shot.png",
      kind: "image" as const,
      type: "image/png",
      size: 3,
    };
    const c = conversation();
    const { port, prompts } = connection({
      attach: async (attachments) =>
        attachments.map((a) => ({ kind: "text" as const, text: `[${a.name}]` })),
    });
    const turns = turnsOf(c.sink, "s1", "claude");
    yield* wait(
      turns.start(
        port,
        queuedEntry({ kind: "user", text: "what is this?", attachments: [shot] }, place),
      ),
    );
    expect(prompts.map((prompt) => prompt.text)).toEqual(["what is this?[shot.png]"]);
    // The record keeps them.
    expect(c.of("user")[0]?.attachments).toEqual([shot]);
    prompts[0]?.answer(done);
    yield* acknowledged();

    const gone = connection({
      attach: async () => Promise.reject(new MissingAttachment({ file: shot.name })),
    });
    const lost = turnsOf(c.sink, "s2", "claude");
    yield* wait(
      lost.start(gone.port, queuedEntry({ kind: "user", text: "", attachments: [shot] }, place)),
    );
    expect(gone.prompts).toEqual([]);
    expect(c.of("user").at(-1)?.delivery).toEqual({
      state: "rejected",
      reason: new MissingAttachment({ file: shot.name }).message,
    });
    expect(c.of("turn")).toHaveLength(1);
    // A copy that can't be read: the person's line on the message, what the system said in the log.
    const path = "/home/me/.matter/agent/attachments/7c6b.png";
    const unreadable = connection({
      attach: async () =>
        Promise.reject(
          new UnreadableAttachment({
            report: `${path}: EACCES: permission denied, open '${path}'`,
          }),
        ),
    });
    const refused = turnsOf(c.sink, "s3", "claude");
    yield* wait(
      refused.start(
        unreadable.port,
        queuedEntry({ kind: "user", text: "", attachments: [shot] }, place),
      ),
    );
    expect(c.of("user").at(-1)?.delivery).toEqual({
      state: "rejected",
      reason: "The attachments couldn't be read.",
    });
    expect(c.logs.some((line) => line.includes(path))).toBe(true);
  }));

test("a turn the plan's usage limit failed keeps when it resets, and a finished turn where a fork cuts", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
    prompts[0]?.answer({ outcome: "completed", checkpoint: "m-7" });
    yield* acknowledged();
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "again" }, place)));
    prompts[1]?.answer({ outcome: "failed", cause: "usageLimit", resetsAt: 1_790_000_000_000 });
    yield* acknowledged();
    // Only a usage limit asks when it resets; another failure keeps its cause alone.
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "and again" }, place)));
    prompts[2]?.answer({ outcome: "failed", cause: "rateLimited" });
    yield* acknowledged();
    expect(chat.of("turn")).toMatchObject([
      { outcome: "completed", checkpoint: { engine: "claude", session: "s1", at: "m-7" } },
      { outcome: "failed", cause: { kind: "usageLimit", resetsAt: 1_790_000_000_000 } },
      { outcome: "failed", cause: { kind: "rateLimited" } },
    ]);
    expect(chat.of("turn")[2]).not.toHaveProperty("resetsAt");
    expect(chat.of("turn")[1]).not.toHaveProperty("checkpoint");
    // Its owner hears the usage limit's turn alone, once its end is written.
    expect(chat.limited).toEqual([chat.of("turn")[1]?.id]);
  }));

test("what an ended turn's engine still says is dropped, never written under the turn running now", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "first" }, place)));
    yield* acknowledged();
    const first = yield* turns.turn;
    prompts[0]?.answer(done);
    yield* acknowledged();
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "second" }, place)));
    yield* acknowledged();
    yield* wait(turns.update(text("late", "m1", first ?? null), port));
    yield* wait(turns.update(text("now", "m2"), port));
    prompts[1]?.answer(done);
    yield* acknowledged();
    expect(chat.of("agent").map((entry) => [entry.text, entry.turn])).toEqual([
      ["now", chat.of("turn")[1]?.id],
    ]);
  }));

test("Stop reaches a turn still on its way: it reads as being stopped before its engine starts it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection({ holds: true });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "hello" }, place)));
    expect(yield* turns.stopping).toBe(false);
    yield* turns.stop();
    expect(yield* turns.stopping).toBe(true);
  }));
