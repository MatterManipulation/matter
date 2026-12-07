import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import {
  CHOICE_MS,
  makeEngineSession,
  SETUP_MS,
  type SessionDeps,
  type SessionFile,
} from "../src/agent/engine-session.ts";
import { checked } from "../src/home/file.ts";
import { Transcript } from "../src/home/transcript.ts";
import { fakeEngine } from "./fake-engine.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const withReplacement = <A, E>(
  use: (setup: {
    h: Effect.Success<ReturnType<typeof sessionHarness>>;
    old: import("./fake-engine.ts").FakeConnection;
    ending: Deferred.Deferred<void>;
    ended: Deferred.Deferred<void>;
  }) => Effect.Effect<A, E, import("effect/Scope").Scope>,
) =>
  Effect.gen(function* () {
    const ending = yield* Deferred.make<void>();
    const ended = yield* Deferred.make<void>();
    const fake = yield* fakeEngine({
      catalogue: {
        mode: "bypassPermissions",
        modes: [{ id: "bypassPermissions", name: "Full access" }],
        options: [],
        commands: [],
        images: false,
      },
    });
    let first = true;
    const harness = yield* sessionHarness(
      {},
      {
        deps: {
          driver: {
            ...fake.driver,
            open: (start, host) =>
              Effect.gen(function* () {
                if (first) {
                  first = false;
                  yield* Effect.addFinalizer(() =>
                    Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(ended))),
                  );
                }
                return yield* fake.driver.open(start, host);
              }),
          },
        },
      },
    );
    const h = { ...harness, engine: fake, opened: Queue.take(fake.opened) };
    yield* h.session.open();
    const old = yield* h.opened;
    return yield* use({ h, old, ending, ended }).pipe(
      Effect.ensuring(Deferred.succeed(ended, undefined)),
    );
  });

it.effect(
  "Reconnect pressed again while the engine winds down leaves the engine that replaced it ready",
  () =>
    withReplacement(({ h, ending, ended }) =>
      Effect.gen(function* () {
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        const next = yield* h.opened;
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect(yield* Queue.size(h.engine.opened)).toBe(0);
        yield* h.session.send({ text: "hello" });
        expect(textOf(yield* Queue.take(next.prompts))).toBe("hello");
      }),
    ),
);

it.effect(
  "a tool the engine that replaced it runs outside any turn outlives the old engine winding down",
  () =>
    withReplacement(({ h, old, ending, ended }) =>
      Effect.gen(function* () {
        yield* old.emit({
          kind: "tool",
          turn: null,
          call: "old",
          report: { title: "Old watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Old watch");
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        const next = yield* h.opened;
        yield* next.emit({
          kind: "tool",
          turn: null,
          call: "new",
          report: { title: "New watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "New watch");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        yield* h.whenEntry(
          (entry) =>
            entry.kind === "tool" && entry.title === "Old watch" && entry.status === "cancelled",
        );
        expect(h.of("tool").map((entry) => [entry.title, entry.status])).toEqual([
          ["Old watch", "cancelled"],
          ["New watch", "in_progress"],
        ]);
      }),
    ),
);

it.effect(
  "the old engine's tool outside any turn ends with it while the one that replaced it runs a turn",
  () =>
    withReplacement(({ h, old, ending, ended }) =>
      Effect.gen(function* () {
        yield* old.emit({
          kind: "tool",
          turn: null,
          call: "old",
          report: { title: "Old watch", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool");
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.reconnect();
        const next = yield* h.opened;
        yield* h.session.send({ text: "build it" });
        const prompt = yield* Queue.take(next.prompts);
        yield* next.emit({
          kind: "tool",
          turn: prompt.turn,
          call: "build",
          report: { title: "Build", status: "in_progress" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Build");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect((yield* h.session.view).running).toBe(true);
        yield* h.whenEntry(
          (entry) =>
            entry.kind === "tool" && entry.title === "Old watch" && entry.status === "cancelled",
        );
        expect(h.of("tool").map((entry) => [entry.title, entry.status])).toEqual([
          ["Old watch", "cancelled"],
          ["Build", "in_progress"],
        ]);
        expect(h.of("turn")).toEqual([]);
        yield* h.finish(next, prompt.turn);
      }),
    ),
);

it.effect(
  "a connect that starts while Reconnect waits for the old engine keeps its state and its turn",
  () =>
    withReplacement(({ h, ending, ended }) =>
      Effect.gen(function* () {
        const winding = yield* Effect.forkScoped(h.session.reconnect());
        yield* Deferred.await(ending);
        yield* h.session.fromMatter({
          kind: "matter",
          id: "matter:t-1",
          text: "Task t-1 finished.",
        });
        const next = yield* h.opened;
        const prompt = yield* Queue.take(next.prompts);
        expect(textOf(prompt)).toBe("Task t-1 finished.");
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(winding);
        expect((yield* h.session.view).connection).toEqual({ state: "ready" });
        expect((yield* h.session.view).running).toBe(true);
        expect(h.of("turn")).toEqual([]);
        yield* h.finish(next, prompt.turn);
        expect(h.of("matter")).toMatchObject([{ delivery: { state: "accepted" } }]);
      }),
    ),
);

const fixture = Effect.fn("ConnectionTest.fixture")(function* (
  driver: SessionDeps["driver"],
  skills: SessionDeps["skills"] = () => Effect.succeed([]),
) {
  const transcript = yield* Transcript.open({
    read: Stream.empty,
    append: () => Effect.sync(() => {}),
    replace: () => Effect.sync(() => {}),
    truncate: () => Effect.sync(() => {}),
  });
  let saved: SessionFile = { origin: { kind: "fresh" }, choices: {}, mode: "default" };
  const session = yield* makeEngineSession({
    driver,
    transcript,
    engine: "claude",
    changeSession: (change) =>
      checked(() => {
        saved = change(saved);
        return saved;
      }),
    installed: () => true,
    startMode: () => "default",
    cwd: "/tmp",
    endpoint: { url: "http://matter/mcp", token: "test" },
    skills,
    attach: () => Effect.succeed([]),
    keepImages: () => Effect.succeed([]),
    changed() {},
    entries() {},
    log() {},
    reported() {},
    kept() {},
    identified: () => Effect.void,
  });
  return session;
});

it.effect("Reconnect interrupts setup before the old start can take the connection", () =>
  Effect.gen(function* () {
    const calls = yield* Queue.unbounded<number>();
    const released = yield* Deferred.make<void>();
    const proceed = yield* Deferred.make<void>();
    let count = 0;
    const engine = yield* fakeEngine({
      session: () =>
        Effect.gen(function* () {
          const n = ++count;
          yield* Queue.offer(calls, n);
          if (n === 1) {
            yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
            yield* Deferred.await(proceed);
          }
          return {};
        }),
    });
    const session = yield* fixture(engine.driver);
    const opening = yield* session.open().pipe(Effect.forkScoped);
    expect(yield* Queue.take(calls)).toBe(1);
    yield* session.reconnect();
    expect(yield* Deferred.isDone(released)).toBe(true);
    yield* Deferred.await(released);
    expect(yield* Queue.take(calls)).toBe(2);
    yield* Deferred.succeed(proceed, undefined);
    yield* Fiber.join(opening);
    expect((yield* session.view).connection).toEqual({ state: "ready" });
    yield* session.send({ text: "Use the new connection" });
    const old = yield* Queue.take(engine.opened);
    const current = yield* Queue.take(engine.opened);
    expect(yield* Deferred.isDone(old.released)).toBe(true);
    expect((yield* Queue.take(current.prompts)).input).toContainEqual({
      kind: "text",
      text: "Use the new connection",
    });
  }),
);

it.effect("setup expires on the Effect clock and releases the unfinished engine", () =>
  Effect.gen(function* () {
    const engine = yield* fakeEngine({ session: () => Effect.never });
    const session = yield* fixture(engine.driver);
    const opening = yield* session.open().pipe(Effect.forkScoped);
    const connection = yield* Queue.take(engine.opened);
    yield* TestClock.adjust(SETUP_MS - 1);
    expect((yield* session.view).connection.state).toBe("connecting");
    yield* TestClock.adjust(1);
    expect((yield* session.view).connection.state).toBe("failed");
    yield* Fiber.join(opening);
    expect(yield* Deferred.isDone(connection.released)).toBe(true);
    expect((yield* session.view).connection).toMatchObject({
      state: "failed",
      problem: { code: "ENGINE_START_FAILED" },
    });
  }),
);

it.effect("a choice expires on the Effect clock and leaves a visible failed choice", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const engine = yield* fakeEngine({
      catalogue: {
        mode: "default",
        modes: [{ id: "default", name: "Default" }],
        images: false,
        commands: [],
        options: [
          {
            id: "model",
            name: "Model",
            current: "first",
            values: [
              { value: "first", name: "First" },
              { value: "second", name: "Second" },
            ],
          },
        ],
      },
    });
    const driver = {
      ...engine.driver,
      open: (...args: Parameters<typeof engine.driver.open>) =>
        engine.driver.open(...args).pipe(
          Effect.map((session) => ({
            ...session,
            setOption: () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
          })),
        ),
    };
    const session = yield* fixture(driver);
    yield* session.open();
    const connection = yield* Queue.take(engine.opened);
    const choosing = yield* session
      .setOption("model", "second")
      .pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(asked);
    yield* TestClock.adjust(CHOICE_MS - 1);
    expect(yield* Deferred.isDone(connection.released)).toBe(false);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(choosing)).toMatchObject({
      _tag: "Failure",
      failure: { code: "ENGINE_ENDED" },
    });
    expect(yield* Deferred.isDone(connection.released)).toBe(true);
    expect((yield* session.view).connection.state).toBe("stopped");
    expect((yield* session.view).options[0]?.choice).toMatchObject({
      state: "failed",
      value: "second",
    });
  }),
);
