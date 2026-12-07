import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import { EngineRefused, type Prompt } from "../src/agent/drivers/engine.ts";
import { publicState } from "../src/agent/public-agent.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const commands = (...calls: string[]) => ({
  kind: "commands" as const,
  commands: calls.map((call) => ({ call, command: `run ${call}` })),
});

const catalogue = {
  mode: "bypassPermissions",
  modes: [{ id: "bypassPermissions", name: "Full access" }],
  options: [],
  commands: [],
  images: true,
};

const gate = Effect.gen(function* () {
  const entered = yield* Queue.unbounded<void>();
  const done = Promise.withResolvers<void>();
  const release = Effect.sync(() => done.resolve());
  yield* Effect.addFinalizer(() => release);
  return {
    entered: Queue.take(entered),
    release,
    hold: async () => {
      Queue.offerUnsafe(entered, undefined);
      await done.promise;
    },
  };
});

it.effect(
  "a schedule arriving during a turn waits for an answer of its own; the person's message and Matter's report may steer",
  () =>
    Effect.gen(function* () {
      const steers = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              Queue.offer(steers, textOf(p)).pipe(Effect.as({ kind: "joined" as const })),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.send({ text: "use pnpm" });
      expect(yield* Queue.take(steers)).toBe("use pnpm");
      yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      expect(yield* Queue.take(steers)).toBe("Task t-1 finished.");
      yield* h.session.scheduled({
        text: "What's on today?",
        schedule: { id: "s-1", occurrence: "s-1@1" },
      });
      expect(yield* Queue.size(steers)).toBe(0);
      expect((yield* h.session.view).queued.map((message) => message.id)).toEqual(["s-1@1"]);
      yield* h.finish(c, p.turn);
      const scheduled = yield* Queue.take(c.prompts);
      expect(textOf(scheduled)).toContain("What's on today?");
      expect(scheduled.turn).not.toBe(p.turn);
      yield* h.finish(c, scheduled.turn);
      expect((yield* h.session.view).queued).toEqual([]);
      expect([...h.of("user"), ...h.of("matter")].map((e) => e.delivery)).toEqual([
        { state: "accepted", turn: p.turn },
        { state: "accepted", turn: p.turn, steered: true },
        { state: "accepted", turn: scheduled.turn },
        { state: "accepted", turn: p.turn, steered: true },
      ]);
    }),
);
it.effect(
  "the first box to take back what Stop gave back has its words, and only it: another, or one asking again, is refused",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "later" });
      yield* h.session.stop();
      const results = yield* Effect.all(
        [
          h.session.takeBack("u-1").pipe(Effect.result),
          h.session.takeBack("u-1").pipe(Effect.result),
        ],
        { concurrency: 2 },
      );
      expect(results).toMatchObject([
        { _tag: "Success" },
        { _tag: "Failure", failure: { code: "MESSAGE_NOT_RETURNING" } },
      ]);
      expect(h.of("user")[0]?.delivery).toEqual({ state: "dropped" });
      expect(yield* h.session.takeBack("u-1").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "MESSAGE_NOT_RETURNING" },
      });
    }),
);
it.effect(
  "a box copies back one of the person's messages whole, which stays as it was; nothing else is theirs to copy",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "later" });
      const before = h.of("user")[0];
      expect(yield* h.session.copyBack("u-1")).toEqual({ text: "later" });
      expect(h.of("user")[0]).toEqual(before);
      yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      for (const id of ["matter:t-1", "nowhere"])
        expect(yield* h.session.copyBack(id).pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: { code: "MESSAGE_NOT_FOUND" },
        });
    }),
);
it.effect(
  "a schedule's run the conversation can't write is refused, and the next lands once Try again writes",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      h.disk.refusing = true;
      const run = { text: "Check in", schedule: { id: "s-2", occurrence: "s-2@1" } };
      expect(yield* h.session.scheduled(run).pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "SCHEDULE_RUN_UNWRITTEN" },
      });
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      expect(h.transcript.get("s-2@1")).toBeUndefined();
      yield* h.session.scheduled({ ...run, schedule: { id: "s-2", occurrence: "s-2@2" } });
      expect(h.transcript.get("s-2@2")).toBeDefined();
      expect(h.transcript.get("s-2@1")).toBeUndefined();
    }),
);

it.effect(
  "the conversation shows each background command its engine says runs, timed from its call, until it ends or the connection does; the person's Stop of one stops it and tells its agent",
  () =>
    Effect.gen(function* () {
      const stops = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            stopCommand: (call) =>
              Queue.offer(stops, call).pipe(Effect.as({ stopped: call !== "gone" })),
          }),
      });
      yield* h.session.send({ text: "Start the server" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "serve",
        report: { title: "Start the server", toolKind: "execute", status: "completed" },
      });
      const called = yield* h.whenEntry((e) => e.kind === "tool");
      yield* h.finish(c, p.turn);
      const serve = toolEntryId("fake-1", "serve");
      yield* c.emit(commands("serve", "watch"));
      const shown = yield* h.whenView((view) => view.backgroundCommands !== undefined);
      expect(shown.backgroundCommands).toEqual([
        { call: serve, command: "run serve", since: called.at },
        { call: toolEntryId("fake-1", "watch"), command: "run watch", since: expect.any(Number) },
      ]);
      expect(publicState(shown, true).backgroundCommands).toEqual(shown.backgroundCommands);
      // Each keeps its time while the list changes round it.
      const watchSince = shown.backgroundCommands?.[1]?.since;
      yield* c.emit(commands("watch"));
      yield* h.whenView((view) => view.backgroundCommands?.length === 1);
      expect((yield* h.session.view).backgroundCommands?.[0]?.since).toBe(watchSince);
      yield* c.emit(commands("serve"));
      yield* h.whenView((view) => view.backgroundCommands?.[0]?.call === serve);
      yield* h.session.stopCommand(serve);
      expect(yield* Queue.take(stops)).toBe("serve");
      const told = yield* Queue.take(c.prompts);
      expect(textOf(told)).toContain("The person stopped your background command: run serve");
      yield* h.finish(c, told.turn);
      // One that ended as the person pressed stopped nothing: its agent hears nothing of a stop.
      yield* c.emit(commands("gone"));
      const gone = toolEntryId("fake-1", "gone");
      yield* h.whenView((view) => view.backgroundCommands?.[0]?.call === gone);
      yield* h.session.stopCommand(gone);
      expect(yield* Queue.take(stops)).toBe("gone");
      yield* h.session.send({ text: "And now?" });
      expect(textOf(yield* Queue.take(c.prompts))).toBe("And now?");
      yield* c.emit(commands());
      yield* h.whenView((view) => view.backgroundCommands === undefined);
      const refused = yield* Effect.flip(h.session.stopCommand(serve));
      expect(refused._tag).toBe("COMMAND_NOT_STOPPABLE");
      // The connection's end ends what it said runs.
      yield* c.emit(commands("serve"));
      yield* h.whenView((view) => view.backgroundCommands !== undefined);
      yield* c.end("Claude Code exited");
      yield* h.whenView((view) => view.backgroundCommands === undefined);
    }),
);

it.effect(
  "the engine's commands are offered, and one typed mid-turn runs as a turn of its own after it",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        catalogue: {
          ...catalogue,
          commands: [{ name: "compact", description: "Compact the conversation" }],
        },
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Queue.offer(steered, textOf(input)).pipe(
                Effect.as({
                  kind:
                    textOf(input) === "after that" ? ("not-taken" as const) : ("joined" as const),
                }),
              ),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      let p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("build it");
      expect((yield* h.session.view).commands).toEqual([
        { name: "compact", description: "Compact the conversation" },
      ]);
      for (const text of ["/compact", " /Compact", "please /compact too", "after that"])
        yield* h.session.send({ text });
      expect(yield* Queue.take(steered)).toBe("please /compact too");
      expect(yield* Queue.take(steered)).toBe("after that");
      for (const text of ["/compact", " /Compact", "after that"]) {
        yield* h.finish(c, p.turn);
        p = yield* Queue.take(c.prompts);
        expect(textOf(p)).toBe(text);
      }
      yield* h.finish(c, p.turn);
      expect(h.of("turn").map((t) => t.outcome)).toEqual([
        "completed",
        "completed",
        "completed",
        "completed",
      ]);
    }),
);

it.effect(
  "two messages steered into a turn that both come back not taken wait in the order they were sent",
  () =>
    Effect.gen(function* () {
      const firstHeld = yield* Deferred.make<void>();
      const asked = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              Effect.gen(function* () {
                const text = textOf(p);
                yield* Queue.offer(asked, text);
                // The first waits on the engine; the second comes back at once.
                if (text === "first") yield* Deferred.await(firstHeld);
                return { kind: "not-taken" as const };
              }),
          }),
      });
      yield* h.session.send({ text: "go" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.send({ text: "first" });
      expect(yield* Queue.take(asked)).toBe("first");
      yield* h.session.send({ text: "second" });
      expect(yield* Queue.take(asked)).toBe("second");
      yield* h.whenView((v) => v.queued.length === 1);
      yield* Deferred.succeed(firstHeld, undefined);
      yield* h.whenView((v) => v.queued.length === 2);
      expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["first", "second"]);
      yield* h.finish(c, p.turn);
      expect(textOf(yield* Queue.take(c.prompts))).toBe("first");
    }),
);

it.effect("a turn the engine begins as it opens runs once it has, with what it did meanwhile", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: (c) =>
        Effect.gen(function* () {
          yield* c.emit({ kind: "turn-started", turn: "engine-turn" });
          yield* c.emit({ kind: "text", turn: "engine-turn", message: "m", delta: "Early" });
          return {};
        }),
    });
    yield* h.session.open();
    const c = yield* h.opened;
    yield* h.whenEntry((e) => e.kind === "agent" && e.text === "Early");
    expect((yield* h.session.view).running).toBe(true);
    yield* h.finish(c, "engine-turn");
    expect(h.of("turn")).toMatchObject([{ id: "engine-turn", outcome: "completed" }]);
  }),
);

it.effect("an agent at rest keeps its engine while it works in the background", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const c = yield* h.opened;
    yield* c.emit({ kind: "background", running: true });
    // The following notice acknowledges the preceding background event in the stream.
    yield* c.emit({ kind: "notice", text: "Background started", severity: "info" });
    yield* h.whenEntry((e) => e.kind === "note" && e.text === "Background started");
    yield* h.session.rest();
    expect(yield* Deferred.isDone(c.released)).toBe(false);
    yield* c.emit({ kind: "background", running: false });
    yield* c.emit({ kind: "notice", text: "Background ended", severity: "info" });
    yield* h.whenEntry((e) => e.kind === "note" && e.text === "Background ended");
    yield* h.session.rest();
    expect(yield* Deferred.isDone(c.released)).toBe(true);
  }),
);

it.effect(
  "Stop while a turn's start is still being written gives its message back once that start is written, and no turn ends",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "hello" });
      yield* h.setup.installEngine();
      const writing = yield* gate;
      h.disk.beforeAppend = (text) =>
        text.includes('"state":"sending"') ? writing.hold() : Promise.resolve();
      const opening = yield* Effect.forkScoped(h.session.open());
      yield* writing.entered;
      const stopped = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* writing.release;
      yield* Fiber.join(opening);
      yield* Fiber.join(stopped);
      yield* h.whenEntry(
        (entry) =>
          entry.id === "u-1" && entry.kind === "user" && entry.delivery.state === "returning",
      );
      expect(h.of("turn")).toEqual([]);
      const states = h.disk.text
        .split("\n")
        .filter((line) => line.includes('"id":"u-1"'))
        .map((line) => JSON.parse(line).delivery.state);
      expect(states).toEqual(["queued", "sending", "returning"]);
    }),
);

it.effect(
  "Stops and a message between them run in the order they came: each Stop takes back what waits then, and nothing starts as the engine comes up",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "first waiting" });
      yield* h.session.send({ id: "u-2", text: "second waiting" });
      const first = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      const incoming = yield* Effect.forkScoped(
        h.session.send({ id: "u-3", text: "arrived between Stops" }),
        { startImmediately: true },
      );
      const last = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* h.setup.installEngine();
      yield* Effect.all(
        [Fiber.join(first), Fiber.join(incoming), Fiber.join(last), h.session.open()],
        { concurrency: 4 },
      );
      const deliveries = h.disk.text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .flatMap((entry) =>
          entry.kind === "user" && entry.id === "u-3" ? [entry.delivery.state] : [],
        );
      expect(deliveries).toEqual(["queued", "returning"]);
      const connection = yield* h.opened;
      expect(yield* Queue.size(connection.prompts)).toBe(0);
    }),
);

it.effect(
  "Stop while a message is being taken for a turn keeps it from going, as it would one still waiting",
  () =>
    Effect.gen(function* () {
      const written = `${[
        {
          kind: "user",
          id: "u0",
          at: 1,
          text: "Plan a trip",
          delivery: { state: "accepted", turn: "t0" },
        },
        { kind: "agent", id: "a0", at: 2, text: "Lisbon.", engine: "codex", turn: "t0" },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`;
      const h = yield* sessionHarness({}, { access: null, written });
      yield* h.session.send({ id: "u1", text: "go" });
      yield* h.whenView((view) => view.connection.state === "needsAccess");
      const writing = yield* gate;
      h.disk.beforeAppend = writing.hold;
      h.choose("own");
      const opening = yield* Effect.forkScoped(h.session.open());
      yield* writing.entered;
      const stopping = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* writing.release;
      yield* Fiber.join(opening);
      yield* Fiber.join(stopping);
      const connection = yield* h.opened;
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect(h.transcript.get("u1")).toMatchObject({ delivery: { state: "returning" } });
    }),
);

it.effect(
  "Stop while the engine takes its time to start the turn gives the message back once, leaves nothing running, and the next message starts at once",
  () =>
    Effect.gen(function* () {
      // An engine that starts a turn only when the test lets it, and takes back
      // a prompt not yet started when asked to stop (`DriverSession.prompt`).
      const asked = yield* Queue.unbounded<Deferred.Deferred<boolean>>();
      const began = yield* Queue.unbounded<Prompt>();
      const h = yield* sessionHarness({
        session: (connection) =>
          Effect.gen(function* () {
            const waiting = yield* Ref.make<Deferred.Deferred<boolean> | undefined>(undefined);
            return {
              prompt: (input) =>
                Effect.gen(function* () {
                  const go = yield* Deferred.make<boolean>();
                  yield* Ref.set(waiting, go);
                  yield* Queue.offer(asked, go);
                  if (!(yield* Deferred.await(go)))
                    return yield* new EngineRefused({ message: "Stopped before it started" });
                  yield* connection.emit({ kind: "turn-started", turn: input.turn });
                  yield* Queue.offer(began, input);
                }),
              interrupt: Effect.gen(function* () {
                const go = yield* Ref.get(waiting);
                if (go && !(yield* Deferred.isDone(go))) yield* Deferred.succeed(go, false);
              }),
            };
          }),
      });
      yield* h.session.send({ id: "u-1", text: "write an essay" });
      const connection = yield* h.opened;
      yield* Queue.take(asked);
      yield* h.session.stop();
      yield* h.whenEntry(
        (entry) =>
          entry.id === "u-1" && entry.kind === "user" && entry.delivery.state === "returning",
      );
      yield* h.whenView((view) => !view.running);
      expect(h.of("turn")).toEqual([]);
      const states = h.disk.text
        .split("\n")
        .filter((line) => line.includes('"id":"u-1"'))
        .map((line) => JSON.parse(line).delivery.state);
      expect(states.filter((state) => state === "returning")).toHaveLength(1);
      // The next message goes to the engine at once, nothing held before it.
      yield* h.session.send({ id: "u-2", text: "something else" });
      const next = yield* Queue.take(asked);
      yield* Deferred.succeed(next, true);
      const prompt = yield* Queue.take(began);
      expect(textOf(prompt)).toBe("something else");
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect("a stopped turn reads as stopping until its end is written", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "long job" });
    const connection = yield* h.opened;
    yield* Queue.take(connection.prompts);
    const writing = yield* gate;
    h.disk.beforeAppend = (text) =>
      text.includes('"kind":"turn"') ? writing.hold() : Promise.resolve();
    const stopped = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
    yield* writing.entered;
    expect(yield* h.session.view).toMatchObject({ running: true, stopping: true });
    yield* writing.release;
    yield* Fiber.join(stopped);
    yield* h.whenEntry((entry) => entry.kind === "turn");
    expect(yield* h.session.view).toMatchObject({ running: false });
    expect((yield* h.session.view).stopping).toBeUndefined();
  }),
);
