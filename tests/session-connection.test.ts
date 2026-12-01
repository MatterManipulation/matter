import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import {
  EngineSignedOut,
  EngineStartFailed,
  type Use,
  usedFor,
} from "../src/agent/drivers/engine.ts";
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

it.effect("the start's deadline begins once what the engine readies first is ready", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const engine = yield* fakeEngine({ session: () => Effect.never });
    const session = yield* fixture({
      ...engine.driver,
      firstUse: {
        ready: Effect.succeed(false),
        prepare: () => Deferred.await(ready).pipe(Effect.as(true)),
      },
    });
    const opening = yield* session.use(usedFor("send")).pipe(Effect.forkScoped);
    yield* TestClock.adjust(SETUP_MS * 2);
    expect((yield* session.view).connection).toEqual({ state: "connecting" });
    yield* Deferred.succeed(ready, undefined);
    yield* Queue.take(engine.opened);
    expect((yield* session.view).connection).toEqual({ state: "connecting" });
    yield* TestClock.adjust(SETUP_MS - 1);
    expect((yield* session.view).connection.state).toBe("connecting");
    yield* TestClock.adjust(1);
    yield* Fiber.join(opening);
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

/** What an engine needs before its first use, as a test drives it: here
 * once readied; each readying heard, with the use it was for. */
const firstUseOf = Effect.fn("ConnectionTest.firstUse")(function* (
  options: { here?: boolean; signedOut?: () => boolean } = {},
) {
  const readied = yield* Queue.unbounded<unknown>();
  let here = options.here ?? false;
  return {
    readied,
    firstUse: {
      ready: Effect.sync(() => here),
      // As Claude's: here already, it readies nothing.
      prepare: (use: unknown) =>
        Effect.gen(function* () {
          if (here) return true;
          yield* Queue.offer(readied, use);
          if (options.signedOut?.())
            return yield* new EngineSignedOut({ message: "Nobody is signed in" });
          here = true;
          return true;
        }),
    },
  };
});

it.effect(
  "a start nobody used rests without what its engine needs first, readying nothing, and says nothing of a failure",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { readied, firstUse } = yield* firstUseOf();
      const session = yield* fixture({ ...engine.driver, firstUse });
      // A restore, a warm-up and Matter's own message open it: none is a use.
      yield* session.open();
      expect((yield* session.view).connection).toEqual({ state: "stopped" });
      yield* session.fromMatter({ kind: "matter", id: "report", text: "A report" });
      yield* session.open();
      expect((yield* session.view).connection).toEqual({ state: "stopped" });
      expect(yield* Queue.size(readied)).toBe(0);
      expect(yield* Queue.size(engine.opened)).toBe(0);
    }),
);

it.effect("with what it needs first here, a start nobody used connects, readying nothing", () =>
  Effect.gen(function* () {
    const engine = yield* fakeEngine({});
    const { readied, firstUse } = yield* firstUseOf({ here: true });
    const session = yield* fixture({ ...engine.driver, firstUse });
    yield* session.open();
    yield* Queue.take(engine.opened);
    expect((yield* session.view).connection).toEqual({ state: "ready" });
    expect(yield* Queue.size(readied)).toBe(0);
  }),
);

it.effect(
  "the person's send is the use: what the engine needs first is readied for it, then it connects and the message goes",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { readied, firstUse } = yield* firstUseOf();
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.open();
      expect((yield* session.view).connection).toEqual({ state: "stopped" });
      yield* session.send({ text: "Hello" });
      expect(yield* Queue.take(readied)).toEqual(usedFor("send"));
      const opened = yield* Queue.take(engine.opened);
      expect((yield* Queue.take(opened.prompts)).input).toContainEqual({
        kind: "text",
        text: "Hello",
      });
      // Readied once: the next start finds it here.
      yield* session.reconnect();
      yield* Queue.take(engine.opened);
      expect(yield* Queue.size(readied)).toBe(0);
    }),
);

/** What the engine needs before its first use, readied as Claude's is and
 * as a test says: who is signed in answered once `auth` is (signed out
 * while `signedOut`), then the work asked again for its use, then the
 * download, held at `gate` while it is set and failing while `fails`; each
 * readying asked heard with its use, each download counted. */
const readyingOf = Effect.fn("ConnectionTest.readying")(function* () {
  const asked = yield* Queue.unbounded<unknown>();
  const control = {
    here: false,
    signedOut: false,
    fails: false,
    downloads: 0,
    gate: undefined as Deferred.Deferred<void> | undefined,
    auth: undefined as Deferred.Deferred<void> | undefined,
  };
  const firstUse = {
    ready: Effect.sync(() => control.here),
    prepare: (use: Use, still: Effect.Effect<Use | undefined> = Effect.succeed(use)) =>
      Effect.gen(function* () {
        if (control.here) return true;
        yield* Queue.offer(asked, use);
        if (control.auth) yield* Deferred.await(control.auth);
        if (control.signedOut) return yield* new EngineSignedOut({ message: "Signed out" });
        if (!(yield* still)) return false;
        if (control.gate) yield* Deferred.await(control.gate);
        if (control.fails) return yield* new EngineStartFailed({ message: "The download stopped" });
        control.downloads += 1;
        control.here = true;
        return true;
      }),
  };
  return { asked, control, firstUse };
});
const said = (text: string) => ({ kind: "text", text });

it.effect(
  "a start interrupted while it readies, as a sign-in finishing restarts it, leaves the person's message carrying its use: the next start readies for it, and the message goes once",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.gate = yield* Deferred.make<void>();
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.send({ text: "Hello" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      const restarting = yield* session.restart("Signed in").pipe(Effect.forkScoped);
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      yield* Deferred.succeed(control.gate, undefined);
      yield* Fiber.join(restarting);
      const opened = yield* Queue.take(engine.opened);
      expect((yield* Queue.take(opened.prompts)).input).toContainEqual(said("Hello"));
      expect(control.downloads).toBe(1);
      expect(yield* Queue.size(opened.prompts)).toBe(0);
    }),
);

it.effect(
  "a message waiting for its engine to get ready is taken back whole without a Stop (Edit, Remove), and its start readies nothing for it",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.auth = yield* Deferred.make<void>();
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.send({ id: "m1", text: "Make me a habit tracker" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      const taken = yield* session.takeBack("m1");
      expect(taken).toMatchObject({ text: "Make me a habit tracker" });
      expect((yield* session.view).queued).toEqual([]);
      yield* Deferred.succeed(control.auth, undefined);
      yield* Effect.yieldNow;
      expect(control.downloads).toBe(0);
      expect(yield* Queue.size(engine.opened)).toBe(0);
    }),
);

it.effect(
  "a message stopped and taken back while Claude says who is signed in leaves the start nothing to ready: it rests, downloading nothing",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.auth = yield* Deferred.make<void>();
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.send({ id: "m1", text: "Hello" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      yield* session.stop();
      yield* session.takeBack("m1");
      yield* Deferred.succeed(control.auth, undefined);
      yield* Effect.yieldNow;
      expect(control.downloads).toBe(0);
      expect((yield* session.view).connection).toEqual({ state: "stopped" });
      expect(yield* Queue.size(engine.opened)).toBe(0);
    }),
);

it.effect(
  "two Sends sharing a readying that fails spend both uses: a passive open after readies nothing, till the person's next Send",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.gate = yield* Deferred.make<void>();
      control.fails = true;
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.send({ text: "One" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      yield* session.send({ text: "Two" });
      yield* Deferred.succeed(control.gate, undefined);
      yield* Effect.yieldNow;
      expect((yield* session.view).connection.state).toBe("failed");
      // A restore, a warm-up, Matter's own message: no use, no second try.
      yield* session.open();
      yield* session.fromMatter({ kind: "matter", id: "report", text: "A report" });
      yield* session.open();
      expect(yield* Queue.size(asked)).toBe(0);
      expect(yield* Queue.size(engine.opened)).toBe(0);
      // The person's next Send is a use: it readies, and what waited goes too.
      control.fails = false;
      control.gate = undefined;
      yield* session.send({ text: "Three" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      yield* Queue.take(engine.opened);
      expect(control.downloads).toBe(1);
    }),
);

it.effect(
  "a Send while signed out readies nothing; signed in, the restart readies once for the message it carries, and the message goes",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.signedOut = true;
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.send({ text: "Hello" });
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      yield* Effect.yieldNow;
      expect((yield* session.view).connection).toEqual({ state: "needsSignIn" });
      expect(control.downloads).toBe(0);
      control.signedOut = false;
      yield* session.restart("Signed in");
      expect(yield* Queue.take(asked)).toEqual(usedFor("send"));
      const opened = yield* Queue.take(engine.opened);
      expect((yield* Queue.take(opened.prompts)).input).toContainEqual(said("Hello"));
      expect(control.downloads).toBe(1);
    }),
);

it.effect(
  "a choice signed out readies nothing, and its use ends with it: a sign-in after rests",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const { asked, control, firstUse } = yield* readyingOf();
      control.signedOut = true;
      const session = yield* fixture({ ...engine.driver, firstUse });
      yield* session.use(usedFor("choose"));
      expect(yield* Queue.take(asked)).toEqual(usedFor("choose"));
      expect((yield* session.view).connection).toEqual({ state: "needsSignIn" });
      control.signedOut = false;
      yield* session.restart("Signed in");
      expect((yield* session.view).connection).toEqual({ state: "stopped" });
      expect(yield* Queue.size(asked)).toBe(0);
    }),
);

it.effect(
  "a readying that fails is that start's failure, in its own words, and the person's Reconnect is a use that tries again",
  () =>
    Effect.gen(function* () {
      const engine = yield* fakeEngine({});
      const tries = yield* Queue.unbounded<unknown>();
      let fails = true;
      const session = yield* fixture({
        ...engine.driver,
        firstUse: {
          ready: Effect.succeed(false),
          prepare: (use) =>
            Queue.offer(tries, use).pipe(
              Effect.andThen(
                fails
                  ? Effect.fail(
                      new EngineStartFailed({
                        message:
                          "Claude's download from registry.npmjs.org stopped before it was whole",
                      }),
                    )
                  : Effect.succeed(true),
              ),
            ),
        },
      });
      yield* session.send({ text: "Hello" });
      expect(yield* Queue.take(tries)).toEqual(usedFor("send"));
      yield* Effect.yieldNow;
      expect((yield* session.view).connection).toMatchObject({
        state: "failed",
        problem: {
          message: "Claude's download from registry.npmjs.org stopped before it was whole",
        },
      });
      // Opening again isn't a use: it rests, trying nothing.
      yield* session.open();
      expect(yield* Queue.size(tries)).toBe(0);
      fails = false;
      yield* session.reconnect();
      expect(yield* Queue.take(tries)).toEqual(usedFor("try-again"));
      yield* Queue.take(engine.opened);
    }),
);
