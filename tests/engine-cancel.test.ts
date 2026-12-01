import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { EngineSignedOut } from "../src/agent/drivers/engine.ts";
import { type InstallProgress, makeEngine } from "../src/agent/engine.ts";

/** An engine not on this computer yet, whose install gives version 1. */
const absent = {
  install: () => Effect.succeed("1"),
  identity: Effect.succeed({ signedIn: false }),
  changed: () => {},
  reconnect: Effect.void,
  log: () => {},
};
const installed = { ...absent, version: "1" };

it.effect(
  "a sign-in reads idle as Cancel is pressed, before its command has finished ending, and ending the engine ends the command too",
  () =>
    Effect.gen(function* () {
      for (const action of ["cancel", "dispose"] as const) {
        const running = yield* Deferred.make<void>();
        const stopping = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        const engine = yield* makeEngine({
          shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          ...installed,
          engine: "claude",
          signIn: {
            acceptsCode: true,
            // As runEngineCommand: the command lives in the sign-in's scope, whose end stops it.
            start: Effect.acquireRelease(
              Deferred.succeed(running, undefined).pipe(
                Effect.as({
                  output: Stream.never,
                  write: () => Effect.void,
                  exited: Effect.never,
                }),
              ),
              () =>
                Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Deferred.await(stopped))),
            ),
          },
        });
        const signing = yield* engine.signIn().pipe(Effect.forkScoped);
        yield* Deferred.await(running);
        const ending = yield* (action === "cancel" ? engine.cancelSignIn() : engine.dispose).pipe(
          Effect.forkScoped,
        );
        yield* Deferred.await(stopping);
        // Its command is still ending: Cancel already reads idle.
        if (action === "cancel") expect(engine.view.signIn).toEqual({ state: "idle" });
        yield* Deferred.succeed(stopped, undefined);
        yield* Fiber.join(ending);
        yield* Fiber.join(signing);
      }
    }),
);

it.effect(
  "Cancel ends an install where it is and leaves the engine as it was; one that finished first stays installed",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const engine = yield* makeEngine({
        shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        ...absent,
        engine: "claude",
        install: (progress: (update: InstallProgress) => void) =>
          Effect.sync(() => progress({ state: "installing", line: "Downloading" })).pipe(
            Effect.andThen(Deferred.succeed(started, undefined)),
            Effect.andThen(Deferred.await(finish)),
            Effect.onInterrupt(() => Deferred.succeed(released, undefined)),
            Effect.as("1"),
          ),
      });
      const installing = yield* engine.installEngine().pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* engine.cancelInstall();
      yield* Fiber.join(installing);
      expect(yield* Deferred.isDone(released)).toBe(true);
      expect(engine.view.install).toEqual({ state: "absent" });
      // Asked again, it installs to the end, and a Cancel that comes after changes nothing.
      const again = yield* engine.installEngine().pipe(Effect.forkScoped);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(again);
      yield* engine.cancelInstall();
      expect(engine.view.install).toEqual({ state: "installed", version: "1" });
    }),
);

it.effect(
  "an engine is asked who is signed in only when something asks and when its own sign-in ends, never as it loads or installs",
  () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<void>();
      const exit = yield* Deferred.make<number | null>();
      const engine = yield* makeEngine({
        shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        ...absent,
        engine: "claude",
        identity: Queue.offer(asked, undefined).pipe(
          Effect.as({ signedIn: true, label: "ada@example.com" }),
        ),
        signIn: {
          acceptsCode: false,
          start: Effect.succeed({
            output: Stream.empty,
            write: () => Effect.void,
            exited: Deferred.await(exit),
          }),
        },
      });
      yield* engine.installEngine();
      expect(engine.view.install).toEqual({ state: "installed", version: "1" });
      expect(yield* Queue.size(asked)).toBe(0);
      expect(engine.view.identity).toBeUndefined();
      // Settings or a picker shows it.
      yield* engine.identify;
      yield* Queue.take(asked);
      // Its own sign-in ended: whoever signed in is read again.
      yield* Deferred.succeed(exit, 0);
      yield* engine.signIn();
      yield* Queue.take(asked);
      expect(yield* Queue.size(asked)).toBe(0);
    }),
);

it.effect(
  "a probe's signed-out answer supersedes an older identity read, which ends by itself unapplied, and a live session can sign in",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const reconnected = yield* Queue.unbounded<void>();
      let cutOff = false;
      let reads = 0;
      const engine = yield* makeEngine({
        shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        ...installed,
        engine: "claude",
        identity: Effect.suspend(() =>
          reads++ === 0
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(answer)),
                Effect.as({ signedIn: true, label: "older@example.com" }),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    cutOff = true;
                  }),
                ),
              )
            : Effect.succeed({ signedIn: false, label: "asked since" }),
        ),
        reconnect: Queue.offer(reconnected, undefined).pipe(Effect.asVoid),
      });
      const reading = yield* engine.identify.pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* engine.identified({ signedIn: false });
      expect(cutOff).toBe(false);
      expect(reading.pollUnsafe()).toBeUndefined();
      // One asked for since is a read of its own, not the superseded one.
      yield* engine.identify;
      expect(engine.view.identity).toEqual({ signedIn: false, label: "asked since" });
      yield* engine.identified({ signedIn: false });
      yield* Deferred.succeed(answer, undefined);
      yield* Fiber.join(reading);
      expect(engine.view.identity).toEqual({ signedIn: false });
      expect(yield* Queue.size(reconnected)).toBe(0);
      yield* engine.identified({ signedIn: true });
      expect(engine.view.identity).toEqual({ signedIn: true });
    }),
);

it.effect("an identity read that fails signed out is the same identity answer", () =>
  Effect.gen(function* () {
    const engine = yield* makeEngine({
      shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
      get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
      ...installed,
      engine: "codex",
      identity: Effect.fail(new EngineSignedOut({ message: "Nobody signed in" })),
    });
    yield* engine.identify;
    expect(engine.view.identity).toEqual({ signedIn: false });
  }),
);

it.effect("concurrent checks learn an outside sign-in once and reconnect once", () =>
  Effect.gen(function* () {
    let signedIn = false;
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const reconnected = yield* Queue.unbounded<void>();
    const engine = yield* makeEngine({
      shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
      get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
      ...installed,
      engine: "pi",
      identity: Effect.suspend(
        (): Effect.Effect<{ signedIn: boolean }> =>
          signedIn
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.as({ signedIn: true }),
              )
            : Effect.succeed({ signedIn: false }),
      ),
      reconnect: Queue.offer(reconnected, undefined).pipe(Effect.asVoid),
    });
    yield* engine.identify;
    signedIn = true;
    const one = yield* engine.identify.pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    const two = yield* engine.identify.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(one);
    yield* Fiber.join(two);
    yield* Queue.take(reconnected);
    expect(yield* Queue.size(reconnected)).toBe(0);
    expect(engine.view.identity).toEqual({ signedIn: true });
  }),
);

it.effect(
  "a completed sign-in reads a fresh identity before reconnecting, superseding a check still running",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const reconnected = yield* Queue.unbounded<void>();
      let reads = 0;
      const engine = yield* makeEngine({
        shown: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        ...installed,
        engine: "claude",
        identity: Effect.suspend(() =>
          reads++ === 0
            ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.succeed({ signedIn: true }),
        ),
        signIn: {
          acceptsCode: false,
          start: Effect.succeed({
            output: Stream.empty,
            write: () => Effect.void,
            exited: Effect.succeed(0),
          }),
        },
        reconnect: Effect.suspend(() => {
          expect(engine.view.identity).toEqual({ signedIn: true });
          return Queue.offer(reconnected, undefined).pipe(Effect.asVoid);
        }),
      });
      const older = yield* engine.identify.pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* engine.signIn();
      yield* Fiber.join(older);
      yield* Queue.take(reconnected);
      expect(yield* Queue.size(reconnected)).toBe(0);
      expect(engine.view.signIn).toEqual({ state: "idle" });
    }),
);
