import { it } from "@effect/vitest";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { claudeDriver } from "../src/agent/drivers/claude.ts";
import { type Ended, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { computer } from "./engine-computer.ts";
import { fakeHost, unusedClaudeSdk } from "./fake-engine.ts";

const PERSON = { loggedIn: true, email: "person@example.com" };
const SIGNED_IN = { signedIn: true, label: "person@example.com" };
const NOT_SAID = {
  _tag: "ENGINE_UNREADABLE",
  message: "Claude Code didn't say who is signed in",
};

/** One `claude auth status` as the launcher hands it over: it prints and
 * exits only when the test says. */
const makeProcess = Effect.gen(function* () {
  const process = yield* makeSlowProcess;
  yield* Deferred.succeed(process.closing, undefined);
  return process;
});

/** The same, whose scope's end takes until the test says. */
const makeSlowProcess = Effect.gen(function* () {
  const printed = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const exit = yield* Deferred.make<Ended>();
  return {
    printed,
    exit,
    launched: yield* Deferred.make<void>(),
    /** Its exit is waited for. */
    awaited: yield* Deferred.make<void>(),
    /** The launch's scope ends it. */
    ended: yield* Deferred.make<void>(),
    /** That end takes until this is done, as the launcher's grace does. */
    closing: yield* Deferred.make<void>(),
    /** Its output is no longer read, so what it prints next meets a closed pipe. */
    unread: false,
    says: (status: object) =>
      Queue.offer(printed, Buffer.from(JSON.stringify(status))).pipe(
        Effect.andThen(Queue.end(printed)),
      ),
    prints: (text: string) =>
      Queue.offer(printed, Buffer.from(text)).pipe(Effect.andThen(Queue.end(printed))),
    exits: Deferred.succeed(exit, { code: 0, signal: null }),
  };
});
type Process = Effect.Success<typeof makeSlowProcess>;

/** A launcher of `processes`, in order, and the most of them that ran at once. */
const launching = (processes: readonly Process[]) => {
  const left = [...processes];
  const started: Process[] = [];
  const seen = { atOnce: 0 };
  const launcher = EngineLauncher.of({
    launch: () =>
      Effect.gen(function* () {
        const process = left.shift();
        if (!process) return yield* Effect.die("one process too many");
        started.push(process);
        const alive = yield* Effect.filter(started, (each) =>
          Effect.zipWith(
            Deferred.isDone(each.exit),
            Deferred.isDone(each.ended),
            (exited, ended) => !exited && !ended,
          ),
        );
        seen.atOnce = Math.max(seen.atOnce, alive.length);
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(process.ended, undefined).pipe(
            Effect.andThen(Deferred.await(process.closing)),
          ),
        );
        yield* Deferred.succeed(process.launched, undefined);
        return {
          output: Stream.fromQueue(process.printed).pipe(
            Stream.ensuring(
              Effect.sync(() => {
                process.unread = true;
              }),
            ),
          ),
          write: () => Effect.void,
          exited: Deferred.succeed(process.awaited, undefined).pipe(
            Effect.andThen(Deferred.await(process.exit)),
          ),
          track: Effect.void,
        };
      }),
  });
  return { launcher, seen };
};

/** A Claude driver's read of who is signed in, over `processes`. */
const reading = Effect.fn(function* (processes: readonly Process[]) {
  const driver = yield* claudeDriver({
    executable: "/claude",
    version: "2.1.319",
    env: {},
    identifying: yield* Semaphore.make(1),
    sdk: unusedClaudeSdk,
  }).pipe(Effect.provideService(EngineLauncher, launching(processes).launcher));
  return driver.identity;
});

/** Whether Matter ended it, once Matter either waits for its exit or ends it. */
const endedOrAwaited = (process: Process) =>
  Deferred.await(process.awaited).pipe(
    Effect.raceFirst(Deferred.await(process.ended)),
    Effect.andThen(Deferred.isDone(process.ended)),
  );

it.effect("a claude that said who is signed in ends by itself before the read answers", () =>
  Effect.gen(function* () {
    const process = yield* makeProcess;
    const identity = yield* reading([process]);
    const read = yield* Effect.forkScoped(identity);
    yield* process.says(PERSON);
    expect(yield* endedOrAwaited(process)).toBe(false);
    expect(read.pollUnsafe()).toBeUndefined();
    yield* process.exits;
    expect(yield* Fiber.join(read)).toEqual(SIGNED_IN);
    expect(yield* Deferred.isDone(process.ended)).toBe(true);
  }),
);

it.effect("one that never exits is ended 15 s after it said, and the read answers it", () =>
  Effect.gen(function* () {
    const process = yield* makeProcess;
    const identity = yield* reading([process]);
    const read = yield* Effect.forkScoped(identity);
    yield* process.says(PERSON);
    expect(yield* endedOrAwaited(process)).toBe(false);
    yield* TestClock.adjust(14_999);
    expect(yield* Deferred.isDone(process.ended)).toBe(false);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(read)).toEqual(SIGNED_IN);
    expect(yield* Deferred.isDone(process.ended)).toBe(true);
  }),
);

it.effect("a read that gives up leaves claude its pipe and its own exit, then fails", () =>
  Effect.gen(function* () {
    const process = yield* makeProcess;
    const identity = yield* reading([process]);
    const read = yield* Effect.forkScoped(Effect.flip(identity));
    yield* Deferred.await(process.launched);
    yield* TestClock.adjust(5000);
    expect(yield* endedOrAwaited(process)).toBe(false);
    expect(process.unread).toBe(false);
    yield* process.says(PERSON);
    yield* process.exits;
    expect(yield* Fiber.join(read)).toMatchObject(NOT_SAID);
    expect(yield* Deferred.isDone(process.ended)).toBe(true);
  }),
);

it.effect("a read that gives up ends a claude that never exits 15 s later", () =>
  Effect.gen(function* () {
    const process = yield* makeProcess;
    const identity = yield* reading([process]);
    const read = yield* Effect.forkScoped(Effect.flip(identity));
    yield* Deferred.await(process.launched);
    yield* TestClock.adjust(5000);
    expect(yield* endedOrAwaited(process)).toBe(false);
    yield* TestClock.adjust(14_999);
    expect(yield* Deferred.isDone(process.ended)).toBe(false);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(read)).toMatchObject(NOT_SAID);
    expect(yield* Deferred.isDone(process.ended)).toBe(true);
  }),
);

it.effect("a read let go of ends claude at once, while it prints and while it exits", () =>
  Effect.gen(function* () {
    const printing = yield* makeProcess;
    const exiting = yield* makeProcess;
    const identity = yield* reading([printing, exiting]);
    const first = yield* Effect.forkScoped(identity);
    yield* Deferred.await(printing.launched);
    yield* Fiber.interrupt(first);
    expect(yield* Deferred.isDone(printing.ended)).toBe(true);
    const second = yield* Effect.forkScoped(identity);
    yield* exiting.says(PERSON);
    expect(yield* endedOrAwaited(exiting)).toBe(false);
    yield* Fiber.interrupt(second);
    expect(yield* Deferred.isDone(exiting.ended)).toBe(true);
  }),
);

it.effect(
  "a second read starts as the first one's claude exits, not once its scope has closed",
  () =>
    Effect.gen(function* () {
      const first = yield* makeSlowProcess;
      const second = yield* makeProcess;
      const identity = yield* reading([first, second]);
      const reads = yield* Effect.all([identity, identity], { concurrency: "unbounded" }).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* first.says(PERSON);
      yield* Deferred.await(first.awaited);
      expect(yield* Deferred.isDone(second.launched)).toBe(false);
      yield* first.exits;
      yield* Deferred.await(second.launched);
      yield* second.says(PERSON);
      yield* second.exits;
      yield* Deferred.succeed(first.closing, undefined);
      expect(yield* Fiber.join(reads)).toEqual([SIGNED_IN, SIGNED_IN]);
    }),
);

it.effect.runIf(process.platform !== "win32")(
  "Settings, a conversation and a choices read ask who is signed in one at a time, each on a driver of its own",
  () =>
    Effect.gen(function* () {
      const { runtime } = yield* computer({ programs: { claude: 'echo "2.1.319 (Claude Code)"' } });
      const processes = [yield* makeProcess, yield* makeProcess, yield* makeProcess] as const;
      const { launcher, seen } = launching(processes);
      const driver = runtime.driver("claude").pipe(Effect.provideService(EngineLauncher, launcher));
      const [settings, conversation, choices] = [yield* driver, yield* driver, yield* driver];
      const start = { folder: "/work", mode: "default", choices: {}, reading: "use" as const };
      const reads = yield* Effect.all(
        [
          settings.identity,
          Effect.flip(conversation.open(start, fakeHost())),
          Effect.flip(choices.catalogue(start)),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const [first, second, third] = processes;
      yield* Deferred.await(first.launched);
      expect(yield* Deferred.isDone(second.launched)).toBe(false);
      for (const [asked, next] of [
        [first, second],
        [second, third],
        [third, undefined],
      ] as const) {
        yield* Deferred.await(asked.launched);
        yield* asked.says({ loggedIn: false });
        yield* Deferred.await(asked.awaited);
        if (next) expect(yield* Deferred.isDone(next.launched)).toBe(false);
        yield* asked.exits;
      }
      expect(yield* Fiber.join(reads)).toMatchObject([
        { signedIn: false },
        { _tag: "ENGINE_SIGNED_OUT" },
        { _tag: "ENGINE_SIGNED_OUT" },
      ]);
      expect(seen.atOnce).toBe(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "auth status decides signed-out from structured JSON only; any non-JSON output is unreadable",
  () =>
    Effect.gen(function* () {
      const structured = yield* makeProcess;
      const plain = yield* makeProcess;
      const garbled = yield* makeProcess;
      const identity = yield* reading([structured, plain, garbled]);

      const first = yield* Effect.forkScoped(identity);
      yield* structured.prints(
        '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}\r\n',
      );
      yield* structured.exits;
      expect(yield* Fiber.join(first)).toEqual({ signedIn: false });

      // Free-form text is never parsed for meaning: it stays unreadable.
      const second = yield* Effect.forkScoped(Effect.flip(identity));
      yield* plain.prints("Not logged in · Please run /login\r\n");
      yield* plain.exits;
      const plainFailure = yield* Fiber.join(second);
      expect(plainFailure).toMatchObject({
        _tag: "ENGINE_UNREADABLE",
        message: "Claude Code didn't answer this request",
      });
      expect(plainFailure.guidance).toBeUndefined();

      const third = yield* Effect.forkScoped(Effect.flip(identity));
      yield* garbled.prints("unexpected error output\r\n");
      yield* garbled.exits;
      const garbledFailure = yield* Fiber.join(third);
      expect(garbledFailure).toMatchObject({
        _tag: "ENGINE_UNREADABLE",
        message: "Claude Code didn't answer this request",
      });
      expect(garbledFailure.guidance).toBeUndefined();
    }),
);

it.effect("a field claude says is null reads as one it left out", () =>
  Effect.gen(function* () {
    const unlabelled = yield* makeProcess;
    const signedOut = yield* makeProcess;
    const identity = yield* reading([unlabelled, signedOut]);

    const first = yield* Effect.forkScoped(identity);
    yield* unlabelled.says({ loggedIn: true, email: null });
    yield* unlabelled.exits;
    expect(yield* Fiber.join(first)).toEqual({ signedIn: true });

    const second = yield* Effect.forkScoped(identity);
    yield* signedOut.says({ loggedIn: false, apiKeySource: null, apiProvider: null });
    yield* signedOut.exits;
    expect(yield* Fiber.join(second)).toEqual({ signedIn: false });
  }),
);
