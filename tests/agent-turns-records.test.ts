import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { queuedEntry, STOP_SETTLE_MS } from "../src/agent/turns.ts";
import { invalidEntry } from "../src/home/transcript.ts";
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
  turnsOf,
  wait,
} from "./agent-turns-harness.ts";

test("a tool call or a new message id starts a new message", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "go" }, place)));
    yield* wait(turns.update(text("Looking", "m1"), port));
    yield* wait(turns.update(tool("t1", { title: "Search", status: "in_progress" }), port));
    yield* wait(turns.update(text("Found it", "m1"), port));
    yield* wait(turns.update(text("Next", "m2"), port));
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("agent").map((entry) => entry.text)).toEqual(["Looking", "Found it", "Next"]);
  }));

test("Stop cancels at once, drops late output, and ends a connection that won't settle", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts, state } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
    yield* wait(turns.update(tool("t1", { title: "Build", status: "in_progress" }), port));
    yield* wait(turns.stop());
    expect(state.cancelled).toBe(1);
    expect(chat.of("tool")).toMatchObject([{ status: "cancelled" }]);
    yield* wait(turns.update(text("late"), port));
    expect(chat.of("agent")).toEqual([]);
    yield* TestClock.adjust(STOP_SETTLE_MS - 1);
    expect(state.ended).toBe(false);
    yield* TestClock.adjust(1);
    expect(state.ended).toBe(true);
    yield* wait(turns.connectionEnded("stopped"));
    expect(chat.of("turn")).toMatchObject([{ outcome: "cancelled" }]);
    // Its turn started: the engine had its message.
    expect(chat.of("user")).toMatchObject([{ delivery: { state: "accepted" } }]);
    expect(prompts).toHaveLength(1);
  }));

test("Matter quitting interrupts the turn, with its tool calls, and what waits stays queued", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection({ steer: async () => ({ kind: "not-taken" }) });
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "long job" }, place)));
    yield* wait(turns.update(tool("t1", { title: "Build", status: "in_progress" }), port));
    yield* wait(turns.steer({ kind: "user", text: "then this" }));
    yield* acknowledged();
    yield* wait(turns.interrupt("Matter quit"));
    expect(chat.of("turn")).toMatchObject([{ outcome: "interrupted", reason: "Matter quit" }]);
    expect(chat.of("tool")).toMatchObject([{ status: "interrupted" }]);
    expect(chat.of("user").map((entry) => [entry.text, entry.delivery.state])).toEqual([
      ["long job", "accepted"],
      ["then this", "queued"],
    ]);
    expect(prompts).toHaveLength(1);
    expect(yield* turns.running).toBe(false);
  }));

test("a tool call outside any turn ends with the connection, or as Matter quits, never left running", () =>
  Effect.gen(function* () {
    for (const end of ["connectionEnded", "interrupt"] as const) {
      const chat = conversation();
      const { port, state } = connection();
      const turns = turnsOf(chat.sink, "s1", "claude");
      // The engine runs a cycle of its own, which no turn waits for.
      yield* wait(
        turns.update(tool("t9", { title: "Watch the build", status: "in_progress" }, null), port),
      );
      state.ended = true;
      yield* wait(
        end === "interrupt" ? turns.interrupt("Matter quit") : turns.connectionEnded("Reconnected"),
      );
      expect(chat.of("tool")).toMatchObject([
        { turn: null, status: end === "interrupt" ? "interrupted" : "cancelled" },
      ]);
    }
  }));

test("a connection's end leaves running a call outside any turn on the one that replaced it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const old = connection();
    const replacement = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    const watch = (call: string, title: string) =>
      tool(call, { title, status: "in_progress" }, null);
    yield* wait(turns.update(watch("t1", "Old watch"), old.port));
    old.state.ended = true;
    yield* wait(turns.update(watch("t2", "New watch"), replacement.port));
    // The old connection's end is heard only once its process has gone.
    yield* wait(turns.connectionEnded("Reconnected"));
    expect(chat.of("tool").map((tool) => [tool.title, tool.status])).toEqual([
      ["Old watch", "cancelled"],
      ["New watch", "in_progress"],
    ]);
  }));

test("a connection's end closes its call outside any turn while the one that replaced it runs a turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const old = connection();
    const replacement = connection({ steer: async () => ({ kind: "not-taken" }) });
    const turns = turnsOf(chat.sink, "s1", "claude");
    const watch = (call: string, title: string) =>
      tool(call, { title, status: "in_progress" }, null);
    yield* wait(turns.update(watch("t1", "Old watch"), old.port));
    old.state.ended = true;
    yield* wait(
      turns.start(replacement.port, queuedEntry({ kind: "user", text: "build it" }, place)),
    );
    yield* wait(
      turns.update(tool("t2", { title: "Build", status: "in_progress" }), replacement.port),
    );
    yield* wait(turns.steer({ kind: "user", text: "then this" }));
    yield* acknowledged();
    // The old connection's end is heard only once its process has gone.
    yield* wait(turns.connectionEnded("Reconnected"));
    expect(chat.of("tool").map((tool) => [tool.title, tool.status])).toEqual([
      ["Old watch", "cancelled"],
      ["Build", "in_progress"],
    ]);
    expect(yield* turns.running).toBe(true);
    expect(chat.of("turn")).toEqual([]);
    // What the replacement's engine wouldn't take still waits in the queue.
    replacement.prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("user").at(-1)).toMatchObject({
      text: "then this",
      delivery: { state: "queued", position: [1] },
    });
  }));

test("output with no turn running goes into the conversation in arrival order", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.update(text("Background task done", "m", null), port));
    expect(chat.of("agent")).toMatchObject([{ turn: null, text: "Background task done" }]);
  }));

test("updates apply in the order they came, however long a write takes", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "build" }, place)));
    yield* wait(turns.update(text("Building."), port));
    // The call's first report waits on writing the text before it; its failure arrives meanwhile.
    chat.hold();
    const started = yield* turns
      .update(tool("t1", { title: "npm run build", status: "in_progress" }), port)
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    const failed = yield* turns
      .update(tool("t1", { status: "failed" }), port)
      .pipe(Effect.forkIn(testScope, { startImmediately: true }));
    chat.release();
    yield* Fiber.join(started);
    yield* Fiber.join(failed);
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("tool")).toMatchObject([{ status: "failed" }]);
  }));

test("an update that comes after a call ended changes the call's record, never starts another", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "build" }, place)));
    yield* wait(turns.update(tool("t1", { title: "npm run build", status: "in_progress" }), port));
    yield* wait(turns.update(tool("t1", { status: "completed" }), port));
    yield* wait(turns.update(tool("t1", { output: "built" }), port));
    expect(chat.of("tool")).toMatchObject([
      { title: "npm run build", status: "completed", output: "built" },
    ]);
  }));

test("a call's pictures are kept before the record naming them is written, and stay through later reports", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "codex");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "draw a lighthouse" }, place)));
    yield* wait(
      turns.update(tool("t1", { title: "Generate an image", status: "in_progress" }), port),
    );
    yield* wait(
      turns.update(
        tool("t1", {
          status: "completed",
          images: [{ base64: "iVBORw0K" }, { base64: "unwritable" }, { path: "/work/b.png" }],
        }),
        port,
      ),
    );
    yield* wait(turns.update(tool("t1", { output: "Saved" }), port));
    const kept = [
      { id: "1".padStart(64, "0"), type: "image/png" },
      { id: "2".padStart(64, "0"), type: "image/png" },
    ];
    // The one the disk couldn't take is left out; the record names the rest.
    const written = chat.written.filter((entry) => entry.kind === "tool");
    expect(written.at(-1)).toMatchObject({ status: "completed", images: kept });
    expect(chat.of("tool")).toMatchObject([{ output: "Saved", images: kept }]);
    const [call] = chat.of("tool");
    expect(call && invalidEntry(call)).toBeUndefined();
  }));

test("thinking streams beside the words, each its own record, and the answer the engine marks is final", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "why?" }, place)));
    const thought = (delta: string): EngineEvent => ({
      kind: "thought",
      turn: "running",
      message: "r1",
      delta,
    });
    yield* wait(turns.update(thought("Checking the "), port));
    yield* wait(turns.update(text("Because", "a1"), port));
    yield* wait(turns.update(thought("lockfile"), port));
    yield* wait(
      turns.update(
        { kind: "text", turn: "running", message: "a1", delta: " of it.", final: true },
        port,
      ),
    );
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("thought").map((entry) => entry.text)).toEqual(["Checking the lockfile"]);
    expect(chat.of("agent")).toMatchObject([{ text: "Because of it.", final: true }]);
  }));

test("a subagent's work is recorded under its call, and its life outlasts the call and the turn", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "research it" }, place)));
    yield* wait(turns.update(tool("task", { title: "Research", status: "in_progress" }), port));
    yield* wait(
      turns.update(
        { kind: "subagent", call: "task", state: "running", description: "Research the lockfile" },
        port,
      ),
    );
    yield* wait(turns.update(text("Looking", "sub-1", "running"), port));
    yield* wait(
      turns.update(
        { kind: "text", turn: "running", message: "sub-1", delta: " closer", parent: "task" },
        port,
      ),
    );
    yield* wait(
      turns.update(
        {
          kind: "tool",
          turn: "running",
          call: "grep",
          parent: "task",
          report: { title: "Search" },
        },
        port,
      ),
    );
    // Backgrounded: its call returns and the turn ends while it still runs.
    yield* wait(turns.update(tool("task", { status: "completed" }), port));
    prompts[0]?.answer(done);
    yield* acknowledged();
    expect(chat.of("tool").find((entry) => entry.id === "s1:task")?.subagent?.state).toBe(
      "running",
    );
    expect(chat.of("tool").find((entry) => entry.id === "s1:grep")).toMatchObject({
      parent: "s1:task",
    });
    expect(chat.of("agent").find((entry) => entry.text === " closer")).toMatchObject({
      parent: "s1:task",
    });
    yield* wait(
      turns.update({ kind: "subagent", call: "task", state: "done", summary: "Found it" }, port),
    );
    expect(chat.of("tool").find((entry) => entry.id === "s1:task")?.subagent).toMatchObject({
      state: "done",
      summary: "Found it",
      description: "Research the lockfile",
    });
  }));

test("a background subagent's work stays the turn's that started it, and a later turn's Stop doesn't drop it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "research it" }, place)));
    yield* acknowledged();
    const first = yield* turns.turn;
    yield* wait(turns.update(tool("task", { title: "Research", status: "completed" }), port));
    yield* wait(turns.update({ kind: "subagent", call: "task", state: "running" }, port));
    yield* wait(
      turns.update(
        { kind: "tool", turn: "running", call: "read", parent: "task", report: { title: "Read" } },
        port,
      ),
    );
    prompts[0]?.answer(done);
    yield* acknowledged();
    // The turn's end leaves the call of the subagent still running open.
    expect(chat.of("tool").find((entry) => entry.id === "s1:read")?.status).toBe("pending");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "meanwhile" }, place)));
    yield* acknowledged();
    yield* wait(turns.stop());
    yield* wait(
      turns.update(
        { kind: "text", turn: first ?? null, message: "sub-1", delta: "Found it", parent: "task" },
        port,
      ),
    );
    yield* wait(
      turns.update(
        {
          kind: "tool",
          turn: first ?? null,
          call: "grep",
          parent: "task",
          report: { title: "Grep" },
        },
        port,
      ),
    );
    expect(chat.of("agent")).toMatchObject([{ text: "Found it", turn: first, parent: "s1:task" }]);
    // Its call stays open past the stopped turn, and ends with the subagent.
    prompts[1]?.answer({ outcome: "cancelled" });
    yield* acknowledged();
    expect(chat.of("tool").find((entry) => entry.id === "s1:grep")).toMatchObject({
      turn: first,
      status: "pending",
    });
    yield* wait(turns.update({ kind: "subagent", call: "task", state: "done" }, port));
    expect(chat.of("tool").find((entry) => entry.id === "s1:grep")?.status).toBe("completed");
  }));

test("a subagent's end is kept however long its line, and a report it hands back is its call's result", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "research it" }, place)));
    yield* wait(turns.update(tool("task", { title: "Research", status: "completed" }), port));
    const long = "word ".repeat(400);
    yield* wait(
      turns.update({ kind: "subagent", call: "task", state: "running", summary: long }, port),
    );
    yield* TestClock.adjust(12_000);
    const report = `Found it.\n\n${long}`;
    yield* wait(turns.update({ kind: "subagent", call: "task", state: "done", report }, port));
    const call = chat.of("tool").find((entry) => entry.id === "s1:task");
    expect(call && invalidEntry(call)).toBeUndefined();
    expect(call).toMatchObject({ output: report, subagent: { state: "done", endedAt: 12_000 } });
  }));

test("a subagent's words aren't cut by a turn starting or ending around them, and end with it", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port, prompts } = connection();
    const turns = turnsOf(chat.sink, "s1", "claude");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "research it" }, place)));
    yield* acknowledged();
    const first = (yield* turns.turn) ?? null;
    yield* wait(turns.update(tool("task", { title: "Research", status: "completed" }), port));
    yield* wait(turns.update({ kind: "subagent", call: "task", state: "running" }, port));
    const say = (delta: string) =>
      turns.update({ kind: "text", turn: first, parent: "task", message: "m1", delta }, port);
    const words = () =>
      chat
        .of("agent")
        .filter((entry) => entry.parent === "s1:task")
        .map((entry) => entry.text);
    yield* wait(say("Half of "));
    prompts[0]?.answer(done);
    yield* acknowledged();
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "and more" }, place)));
    yield* acknowledged();
    yield* wait(say("a sentence."));
    yield* wait(turns.update({ kind: "subagent", call: "task", state: "done" }, port));
    expect(words()).toEqual(["Half of a sentence."]);
    yield* wait(say(" Too late."));
    expect(words()).toEqual(["Half of a sentence."]);
  }));

test("a command's output streams into its call, and only counts past the cap", () =>
  Effect.gen(function* () {
    const chat = conversation();
    const { port } = connection();
    const turns = turnsOf(chat.sink, "s1", "codex");
    yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "build" }, place)));
    yield* wait(turns.update(tool("c1", { title: "npm run build", status: "in_progress" }), port));
    yield* wait(
      turns.update(
        { kind: "tool-output", turn: "running", call: "c1", chunk: "compiling\n" },
        port,
      ),
    );
    yield* wait(
      turns.update({ kind: "tool-output", turn: "running", call: "c1", chunk: "done\n" }, port),
    );
    expect(chat.of("tool")).toMatchObject([{ output: "compiling\ndone\n", outputChars: 15 }]);
    yield* wait(
      turns.update(
        { kind: "tool-output", turn: "running", call: "c1", chunk: "x".repeat(20_000) },
        port,
      ),
    );
    yield* wait(
      turns.update({ kind: "tool-output", turn: "running", call: "c1", chunk: "more" }, port),
    );
    const [call] = chat.of("tool");
    expect(call?.outputChars).toBe(15 + 20_000 + 4);
    expect(call?.output?.endsWith("more")).toBe(false);
  }));
