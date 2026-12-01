import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import { ledgerOf, ProcessLedger, type StopFailed } from "../src/owned-process.ts";
import { openChannel, type Port } from "../src/quark-host/channel.ts";
import { type ProcessPages, SecretRequests, WebPages } from "../src/quark-host/ports.ts";
import { untilAborted } from "../src/quark-host/process-calls.ts";
import {
  openQuarkProcess,
  type QuarkProcess,
  type QuarkProcessEvents,
  type Ready,
} from "../src/quark-host/process-handle.ts";
import { QUARK_CALLS_IN_FLIGHT } from "../src/quark-host/process-protocol.ts";
import { processSecrets } from "../src/quark-host/process-secrets.ts";
import { NativeRpcs, QuarkRpcs } from "../src/quark-host/rpc.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { HOST_LIMITS } from "../src/sdk/limits.ts";
import type { LiveFrame } from "../src/sdk/live-frame.ts";
import { idleEvents, portsOf, type TestPorts } from "./host-ports.ts";

const { fork, groupOf } = vi.hoisted(() => ({ fork: vi.fn(), groupOf: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<object>()),
  fork,
}));
vi.mock("../src/process-group.ts", async (original) => ({
  ...(await original<object>()),
  groupOf,
}));

/** The process boundary is in memory; the channel and both RPC groups are real. */
class Child extends EventEmitter {
  pid = 42;
  connected = true;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stderr = new PassThrough();
  incoming = new EventEmitter();
  send(message: unknown, _handle: undefined, _options: undefined, sent: () => void) {
    this.incoming.emit("message", message);
    sent();
    return true;
  }
  readonly port: Port = {
    send: (message) => this.emit("message", message),
    listen: (receive) => {
      this.incoming.on("message", receive);
      return () => {
        this.incoming.off("message", receive);
      };
    },
  };
  exit(endStderr = true) {
    this.connected = false;
    this.exitCode = 0;
    if (endStderr) this.stderr.end();
    this.emit("exit", 0, null);
  }
}

const running = Effect.fnUntraced(function* (
  options: {
    watchdog?: true;
    skipStart?: true;
    start?: Effect.Effect<void>;
    invoke?: (call: string) => Effect.Effect<{ value?: unknown }>;
    stop?: Effect.Effect<{ error?: string }>;
    confirmations?: TestPorts["confirmations"];
    follow?: QuarkProcessEvents["follow"];
    use?: QuarkProcessEvents["use"];
    /** Its group's end can't be verified. */
    killFails?: StopFailed;
    /** What its web pages do with a request. */
    web?: ProcessPages["request"];
    log?: QuarkProcessEvents["log"];
    callsFull?: QuarkProcessEvents["callsFull"];
    commandFailed?: QuarkProcessEvents["commandFailed"];
  } = {},
) {
  const child = new Child();
  const killed = yield* Deferred.make<void>();
  const received = yield* Queue.unbounded<string>();
  /** The calls Matter told the quark to stop. */
  const cancels = yield* Queue.unbounded<string>();
  /** What the ledger holds now. */
  const recorded = new Set<number>();
  const unexpected: string[] = [];
  const frames: unknown[] = [];
  fork.mockReturnValue(child);
  groupOf.mockReturnValue({
    async kill() {
      if (options.killFails) throw options.killFails;
      child.exit();
      Deferred.doneUnsafe(killed, Effect.void);
    },
    release() {},
  });
  const peer = yield* openChannel(child.port, {
    served: QuarkRpcs,
    called: NativeRpcs,
    handlers: QuarkRpcs.toHandlers({
      Start: () => options.start ?? Effect.void,
      Invoke: ({ call }) =>
        Effect.andThen(Queue.offer(received, call), options.invoke?.(call) ?? Effect.never),
      Describe: () => Effect.succeed({}),
      Cancel: ({ call }) => Queue.offer(cancels, call).pipe(Effect.asVoid),
      Watch: () => Effect.never,
      Unwatch: () => Effect.void,
      Grants: () => Effect.void,
      Seen: () => Effect.void,
      WebEvent: () => Effect.void,
      SecretSet: () => Effect.void,
      CallAgentChanged: () => Effect.void,
      AgentsNews: () => Effect.void,
      ProviderStates: () => Effect.void,
      Stop: () => options.stop ?? Effect.succeed({}),
    }),
    onEvent: (event) => frames.push(event),
  });
  const handle = yield* openQuarkProcess(
    {
      installation: "i1",
      revision: "r1",
      manifest: { id: "clock", title: "Clock" },
    } as InstalledQuark,
    {
      node: "node",
      entry: "quark-process.mjs",
      heartbeatMs: options.watchdog ? 10 : 10_000,
      silentMs: 60,
    },
    {
      ...idleEvents,
      ...(options.use ? { use: options.use } : {}),
      ...(options.follow ? { follow: options.follow } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...(options.callsFull ? { callsFull: options.callsFull } : {}),
      ...(options.commandFailed ? { commandFailed: options.commandFailed } : {}),
    },
    () => undefined,
    { track: () => () => {} },
  ).pipe(
    (opened) =>
      options.web
        ? Effect.provideService(opened, WebPages, {
            open: () => Effect.succeed({ request: options.web as ProcessPages["request"] }),
          })
        : opened,
    Effect.provide(portsOf(options.confirmations ? { confirmations: options.confirmations } : {})),
    Effect.provideService(
      ProcessLedger,
      ledgerOf((pid) => {
        recorded.add(pid);
        return () => recorded.delete(pid);
      }),
    ),
  );
  // What ended it without Matter asking, as the host hears it.
  yield* Effect.forkScoped(
    Effect.flatMap(Deferred.await(handle.ended), (how) =>
      Effect.sync(() => {
        if (how.kind !== "stopped") unexpected.push(how.reason);
      }),
    ),
  );
  let ready: Ready | undefined;
  const start = handle
    .ready({
      home: "/tmp/clock",
      grants: {},
      seen: false,
      connections: {},
      activationMs: 1000,
    })
    .pipe(
      Effect.tap((started) =>
        Effect.sync(() => {
          ready = started;
        }),
      ),
    );
  if (!options.skipStart) yield* start;
  const call = (limitMs: number, signal?: AbortSignal) =>
    Effect.suspend(() =>
      untilAborted(
        (ready as Ready).invoke({ service: "clock.test", member: "wait" }, limitMs),
        signal,
      ),
    ).pipe(Effect.mapError((error) => error as unknown as { code: string }));
  const heartbeat = Effect.suspend(() => {
    peer.emit({ type: "heartbeat" });
    // Its answer proves the preceding event has crossed the channel.
    return peer.client.Log({ level: "info", message: "beat" });
  });
  return {
    handle,
    started: () => ready as Ready,
    peer,
    call,
    start,
    child,
    received,
    heartbeat,
    killed,
    unexpected,
    frames,
    cancels,
    recorded,
  };
});

/** Whether the process hasn't ended. */
const alive = (handle: QuarkProcess) => !Deferred.isDoneUnsafe(handle.ended);

const pending = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.sync(() => fiber.pollUnsafe() === undefined);

it.effect("a deadline pauses for a card and resumes with the time remaining", () =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<void>();
    const resumed = yield* Deferred.make<void>();
    let answer!: (outcome: { decision: "confirmed" }) => void;
    const outcome = new Promise<{ decision: "confirmed" }>((resolve) => {
      answer = resolve;
    });
    const test = yield* running({
      confirmations: () => {
        Deferred.doneUnsafe(opened, Effect.void);
        return { waiting: true, outcome };
      },
    });
    const held = yield* Effect.forkScoped(test.call(100));
    const call = yield* Queue.take(test.received);
    yield* TestClock.adjust(40);
    const card = yield* Effect.forkScoped(
      test.peer.client
        .Confirm({ call, input: { title: "Proceed?", rows: [], confirmLabel: "Proceed" } })
        .pipe(Effect.andThen(Deferred.succeed(resumed, undefined))),
    );
    yield* Deferred.await(opened);
    // Keep the quark alive while the person's time passes.
    for (let tick = 0; tick < 25; tick++) {
      yield* test.heartbeat;
      yield* TestClock.adjust(20);
    }
    expect(yield* pending(held)).toBe(true);
    answer({ decision: "confirmed" });
    yield* Deferred.await(resumed);
    yield* Fiber.join(card);
    yield* test.heartbeat;
    yield* TestClock.adjust(59);
    expect(yield* pending(held)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(held)).toBe(false);
    expect(yield* Effect.flip(Fiber.join(held))).toMatchObject({ code: "QUARK_TIMEOUT" });
  }),
);

it.effect("a call with two cards open stays paused until the person has answered both", () =>
  Effect.gen(function* () {
    type Answer = (outcome: { decision: "confirmed" }) => void;
    const opened = yield* Queue.unbounded<Answer>();
    const test = yield* running({
      confirmations: () => ({
        waiting: true,
        outcome: new Promise<{ decision: "confirmed" }>((resolve) => {
          Queue.offerUnsafe(opened, resolve);
        }),
      }),
    });
    const held = yield* Effect.forkScoped(test.call(100));
    const call = yield* Queue.take(test.received);
    yield* TestClock.adjust(40);
    const card = test.peer.client.Confirm({
      call,
      input: { title: "Proceed?", rows: [], confirmLabel: "Proceed" },
    });
    const first = yield* Effect.forkScoped(card);
    const answerFirst = yield* Queue.take(opened);
    const second = yield* Effect.forkScoped(card);
    const answerSecond = yield* Queue.take(opened);
    answerFirst({ decision: "confirmed" });
    yield* Fiber.join(first);
    // The other card still waits: none of the call's 60 ms left passes.
    for (let tick = 0; tick < 10; tick++) {
      yield* test.heartbeat;
      yield* TestClock.adjust(20);
    }
    expect(yield* pending(held)).toBe(true);
    answerSecond({ decision: "confirmed" });
    yield* Fiber.join(second);
    yield* test.heartbeat;
    yield* TestClock.adjust(59);
    expect(yield* pending(held)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* Effect.flip(Fiber.join(held))).toMatchObject({ code: "QUARK_TIMEOUT" });
  }),
);

it.effect("a call stopped before it was made is never sent, and says it didn't run", () =>
  Effect.gen(function* () {
    const test = yield* running({ invoke: () => Effect.succeed({}) });
    expect(yield* Effect.flip(test.call(100, AbortSignal.abort()))).toMatchObject({
      code: "ABORTED",
      detail: { mayHaveRun: false },
    });
    // The quark answers what follows, having heard nothing before it.
    yield* test.heartbeat;
    expect(yield* Queue.size(test.received)).toBe(0);
  }),
);

it.effect("two calls expire at their own deadlines when the earlier one arrives second", () =>
  Effect.gen(function* () {
    const test = yield* running();
    const later = yield* Effect.forkScoped(test.call(50));
    yield* Queue.take(test.received);
    const sooner = yield* Effect.forkScoped(test.call(30));
    yield* Queue.take(test.received);
    yield* TestClock.adjust(29);
    expect(yield* pending(sooner)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(sooner)).toBe(false);
    expect(yield* Effect.flip(Fiber.join(sooner))).toMatchObject({ code: "QUARK_TIMEOUT" });
    yield* TestClock.adjust(19);
    expect(yield* pending(later)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(later)).toBe(false);
    expect(yield* Effect.flip(Fiber.join(later))).toMatchObject({ code: "QUARK_TIMEOUT" });
  }),
);

it.effect(
  "the watchdog ends a silent quark after its silent tick limit, and a call it held has an unknown outcome",
  () =>
    Effect.gen(function* () {
      const test = yield* running({ watchdog: true });
      const held = yield* Effect.forkScoped(test.call(1_000));
      yield* Queue.take(test.received);
      yield* TestClock.adjust(79);
      expect(alive(test.handle)).toBe(true);
      expect(yield* pending(held)).toBe(true);
      yield* TestClock.adjust(1);
      expect(alive(test.handle)).toBe(false);
      yield* Deferred.await(test.killed);
      expect(test.unexpected).toEqual(["The quark stopped responding"]);
      expect(yield* Deferred.await(test.handle.ended)).toMatchObject({ kind: "silent" });
      expect(yield* Effect.flip(Fiber.join(held))).toMatchObject({
        code: "QUARK_NOT_RUNNING",
        detail: { mayHaveRun: true },
      });
    }),
);

it.effect("a beat after a missed tick resets the watchdog", () =>
  Effect.gen(function* () {
    const test = yield* running({ watchdog: true });
    yield* TestClock.adjust(40);
    yield* test.heartbeat;
    yield* TestClock.adjust(40);
    expect(alive(test.handle)).toBe(true);
    expect(test.unexpected).toEqual([]);
  }),
);

it.effect("the stop grace kills a quark that never answers Stop", () =>
  Effect.gen(function* () {
    const stopping = yield* Deferred.make<void>();
    const test = yield* running({
      stop: Effect.andThen(Deferred.succeed(stopping, undefined), Effect.never),
    });
    const stopped = yield* Effect.forkScoped(test.handle.stop("quarks"));
    yield* Deferred.await(stopping);
    yield* TestClock.adjust(HOST_LIMITS.shutdownMs - 1);
    expect(alive(test.handle)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(stopped)).toBe(false);
    expect(yield* Fiber.join(stopped)).toBe("Quark shutdown deadline exceeded");
    expect(alive(test.handle)).toBe(false);
    expect(test.unexpected).toEqual([]);
  }),
);

it.effect("the startup deadline ends a quark that never answers Start", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const test = yield* running({
      skipStart: true,
      start: Effect.andThen(Deferred.succeed(asked, undefined), Effect.never),
    });
    const start = yield* Effect.forkScoped(test.start);
    yield* Deferred.await(asked);
    yield* TestClock.adjust(29_999);
    expect(yield* pending(start)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(start)).toBe(false);
    expect((yield* Effect.flip(Fiber.join(start))).message).toContain("within 30 s");
    expect(alive(test.handle)).toBe(false);
    expect(test.unexpected).toEqual([]);
  }),
);

it.effect("an exited process drains Node's stderr within its Clock deadline", () =>
  Effect.gen(function* () {
    const test = yield* running({ skipStart: true });
    test.child.stderr.write("Node could not load the entry");
    test.child.exit(false);
    yield* TestClock.adjust(499);
    expect(alive(test.handle)).toBe(true);
    yield* TestClock.adjust(1);
    expect(alive(test.handle)).toBe(false);
    expect(yield* Deferred.await(test.handle.ended)).toMatchObject({
      kind: "died",
      trace: "Node could not load the entry",
    });
  }),
);

const secretQuark = {
  manifest: { secrets: [{ key: "token", title: "Token", description: "A token." }] },
} as InstalledQuark;
const secretIdentity = { id: "clock", installation: "i1", revision: "r1" };

it.effect("a secret request hears its deadline on the Clock", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    // A store that stops when it is told to.
    const secrets = yield* processSecrets(secretQuark, secretIdentity, () => false).pipe(
      Effect.provideService(SecretRequests, {
        hear: () => Effect.void,
        request: () =>
          Effect.callback<null, never>((resume, signal) => {
            signal.addEventListener("abort", () => resume(Effect.succeed(null)), { once: true });
            Deferred.doneUnsafe(asked, Effect.void);
          }),
      }),
    );
    const request = yield* Effect.forkScoped(secrets.receive({ action: "get", key: "token" }));
    yield* Deferred.await(asked);
    yield* TestClock.adjust(HOST_LIMITS.secretRequestMs - 1);
    expect(yield* pending(request)).toBe(true);
    yield* TestClock.adjust(1);
    expect(yield* pending(request)).toBe(false);
    expect(yield* Effect.flip(Fiber.join(request))).toMatchObject({
      code: "SECRET_REQUEST_TIMEOUT",
    });
    yield* secrets.drain;
  }),
);

it.effect("native draining waits for a writer after its RPC has been interrupted", () =>
  Effect.gen(function* () {
    const writing = yield* Deferred.make<void>();
    const written = yield* Deferred.make<null>();
    // A store whose write, once begun, runs to its end however it is told to stop.
    const secrets = yield* processSecrets(secretQuark, secretIdentity, () => false).pipe(
      Effect.provideService(SecretRequests, {
        hear: () => Effect.void,
        request: () =>
          Effect.uninterruptible(
            Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(written)),
          ),
      }),
    );
    const request = yield* Effect.forkScoped(secrets.receive({ action: "get", key: "token" }));
    yield* Deferred.await(writing);
    yield* Fiber.interrupt(request);
    const draining = yield* Effect.forkScoped(secrets.drain);
    yield* TestClock.adjust(0);
    expect(yield* pending(draining)).toBe(true);
    yield* Deferred.succeed(written, null);
    yield* Fiber.join(draining);
  }),
);

it.effect("Unfollow releases its provider and its name, and late frames reach no replacement", () =>
  Effect.gen(function* () {
    const opened = yield* Queue.unbounded<void>();
    const releases: number[] = [];
    let registered = 0;
    let publish!: (frame: LiveFrame) => void;
    const test = yield* running({
      follow: (_request, frame) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const number = ++registered;
            publish = frame;
            Queue.offerUnsafe(opened, undefined);
            return number;
          }),
          (number) => Effect.sync(() => releases.push(number)),
        ).pipe(Effect.andThen(Effect.never)),
    });
    const request = {
      follow: "held",
      provider: "provider",
      service: "provider.test",
      member: "state",
    };
    const first = yield* Effect.forkScoped(test.peer.client.Follow(request));
    yield* Queue.take(opened);
    const retired = publish;
    expect(yield* Effect.flip(test.peer.client.Follow(request))).toMatchObject({
      code: "INVALID_INPUT",
    });
    publish({ seq: 0, value: "first" });
    yield* test.heartbeat;
    yield* test.peer.client.Unfollow({ follow: "held" });
    yield* Fiber.join(first);
    expect(releases).toEqual([1]);
    const second = yield* Effect.forkScoped(test.peer.client.Follow(request));
    yield* Queue.take(opened);
    retired({ seq: 1, value: "late" });
    publish({ seq: 0, value: "second" });
    yield* test.heartbeat;
    expect(test.frames).toEqual([
      { type: "frame", watch: "held", frame: { seq: 0, value: "first" } },
      { type: "frame", watch: "held", frame: { seq: 0, value: "second" } },
    ]);
    yield* test.peer.client.Unfollow({ follow: "held" });
    yield* Fiber.join(second);
    expect(releases).toEqual([1, 2]);
  }),
);

it.effect(
  "a state followed in a process that has ended, or that ends, is lost under its own name",
  () =>
    Effect.gen(function* () {
      const test = yield* running();
      const lost: string[] = [];
      const follow = (watch: string) =>
        Effect.forkScoped(
          test
            .started()
            .watch(watch, "clock.test", "state", () => {})
            .pipe(
              Effect.scoped,
              Effect.catch((error) =>
                Effect.sync(() => lost.push(`${watch}: ${(error as { code?: string }).code}`)),
              ),
            ),
        );
      const before = yield* follow("before");
      yield* test.heartbeat;
      expect(lost).toEqual([]);
      yield* test.handle.kill();
      yield* Fiber.join(before);
      expect(lost).toEqual(["before: QUARK_NOT_RUNNING"]);
      // Whoever asks now hears it at once: a window holds the name it gave
      // before it asks (window-port.ts).
      yield* Fiber.join(yield* follow("after"));
      expect(lost).toEqual(["before: QUARK_NOT_RUNNING", "after: QUARK_NOT_RUNNING"]);
    }),
);

const card = { title: "Proceed?", rows: [], confirmLabel: "Proceed" };

it.effect("closing the scope it runs in ends each call in flight, its effect uncertain", () =>
  Effect.gen(function* () {
    const outer = yield* Scope.make();
    const test = yield* running().pipe(Scope.provide(outer));
    const held = yield* Effect.forkScoped(test.call(1_000));
    yield* Queue.take(test.received);
    yield* Scope.close(outer, Exit.void);
    expect(yield* Effect.flip(Fiber.join(held))).toMatchObject({
      code: "QUARK_NOT_RUNNING",
      detail: { mayHaveRun: true },
    });
  }),
);

it.effect("closing the scope it runs in loses each of its subscriptions once", () =>
  Effect.gen(function* () {
    const outer = yield* Scope.make();
    const test = yield* running().pipe(Scope.provide(outer));
    const lost: unknown[] = [];
    const watching = yield* Effect.forkScoped(
      test
        .started()
        .watch("held", "clock.test", "state", () => {})
        .pipe(
          Effect.scoped,
          Effect.catch((error) => Effect.sync(() => lost.push(error))),
        ),
    );
    yield* test.heartbeat;
    yield* Scope.close(outer, Exit.void);
    yield* Fiber.join(watching);
    expect(lost).toEqual([expect.objectContaining({ code: "QUARK_NOT_RUNNING" })]);
  }),
);

it.effect("closing the scope it runs in closes each card it has open, unanswered", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<AbortSignal>();
    const outer = yield* Scope.make();
    const test = yield* running({
      confirmations: (_identity, _input, signal) => {
        Deferred.doneUnsafe(asked, Effect.succeed(signal));
        return { waiting: true, outcome: new Promise(() => {}) };
      },
    }).pipe(Scope.provide(outer));
    yield* Effect.forkScoped(Effect.ignore(test.call(1_000)));
    const call = yield* Queue.take(test.received);
    yield* Effect.forkScoped(Effect.ignore(test.peer.client.Confirm({ call, input: card })));
    const signal = yield* Deferred.await(asked);
    expect(signal.aborted).toBe(false);
    yield* Scope.close(outer, Exit.void);
    expect(signal.aborted).toBe(true);
  }),
);

it.effect("closing the scope it runs in ends its group, and its record goes", () =>
  Effect.gen(function* () {
    const outer = yield* Scope.make();
    const test = yield* running().pipe(Scope.provide(outer));
    expect([...test.recorded]).toEqual([42]);
    yield* Scope.close(outer, Exit.void);
    yield* Deferred.await(test.killed);
    expect([...test.recorded]).toEqual([]);
  }),
);

it.effect(
  "a started process's later channel errors are each kept in its log, and end nothing",
  () =>
    Effect.gen(function* () {
      const logged: string[] = [];
      const test = yield* running({
        log: (_level, message) => Effect.sync(() => void logged.push(message)),
      });
      // A message that couldn't be sent, twice: Node throws an error event no one hears.
      test.child.emit("error", new Error("write EPIPE"));
      test.child.emit("error", new Error("write EPIPE again"));
      expect(alive(test.handle)).toBe(true);
      expect(test.unexpected).toEqual([]);
      expect(logged).toEqual([
        "Matter's channel to it failed: write EPIPE",
        "Matter's channel to it failed: write EPIPE again",
      ]);
      // Its exit is still its end.
      test.child.exit();
      expect(yield* Deferred.await(test.handle.ended)).toMatchObject({ kind: "died" });
    }),
);

it.effect("a group whose end can't be verified keeps its record, and the stop says why", () =>
  Effect.gen(function* () {
    const failure = matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "Its group didn't end",
    });
    const logged: unknown[] = [];
    const test = yield* running({
      killFails: failure,
      commandFailed: (error) => Effect.sync(() => void logged.push(error)),
    });
    expect(yield* Effect.flip(test.handle.stop("quarks"))).toBe(failure);
    expect(yield* Effect.flip(test.handle.stop("quarks"))).toBe(failure);
    expect(yield* Effect.flip(test.handle.kill())).toBe(failure);
    expect(yield* Effect.flip(Deferred.await(test.handle.closed))).toMatchObject({
      step: "quark group",
      cause: failure,
    });
    expect(logged).toEqual([{ code: failure.code, message: failure.message }]);
    expect([...test.recorded]).toEqual([42]);
    expect(yield* test.handle.exitVerified).toBe(false);
  }),
);

it.effect(
  "a caller that stops waiting tells the quark, and its place stays taken until the quark's handler ends",
  () =>
    Effect.gen(function* () {
      const handlers = new Map<string, Deferred.Deferred<{ value?: unknown }>>();
      const handler = (call: string) => {
        const done = handlers.get(call) ?? Deferred.makeUnsafe<{ value?: unknown }>();
        handlers.set(call, done);
        return done;
      };
      const test = yield* running({ invoke: (call) => Deferred.await(handler(call)) });
      const callers: Fiber.Fiber<unknown, unknown>[] = [];
      for (let place = 0; place < QUARK_CALLS_IN_FLIGHT; place++) {
        callers.push(yield* Effect.forkScoped(test.call(10_000)));
        yield* Queue.take(test.received);
      }
      const [first] = callers;
      if (!first) throw new Error("No call was made");
      yield* Fiber.interrupt(first);
      const stopped = yield* Queue.take(test.cancels);
      expect(yield* Effect.flip(test.call(10_000))).toMatchObject({ code: "QUARK_BUSY" });
      // Its handler ends in the quark: its place is free again.
      yield* Deferred.succeed(handler(stopped), {});
      yield* test.heartbeat;
      yield* Effect.forkScoped(test.call(10_000));
      expect(yield* Queue.take(test.received)).not.toBe(stopped);
    }),
);

it.effect(
  "saturation logs the held members and oldest age once until a handler frees a place",
  () =>
    Effect.gen(function* () {
      const handlers = new Map<string, Deferred.Deferred<{ value?: unknown }>>();
      const lines: string[] = [];
      const test = yield* running({
        invoke: (call) => {
          const ended = Deferred.makeUnsafe<{ value?: unknown }>();
          handlers.set(call, ended);
          return Deferred.await(ended);
        },
        callsFull: (line) =>
          Effect.sync(() => {
            lines.push(line);
          }),
      });
      const callers: Fiber.Fiber<unknown, unknown>[] = [];
      for (let n = 0; n < QUARK_CALLS_IN_FLIGHT; n++) {
        if (n === 1) yield* TestClock.adjust(100);
        callers.push(
          yield* Effect.forkScoped(
            test.started().invoke(
              {
                service: n < QUARK_CALLS_IN_FLIGHT / 2 ? "clock.review" : "clock.files",
                member: n < QUARK_CALLS_IN_FLIGHT / 2 ? "file" : "folder",
                input: { text: "This payload must never be logged" },
              },
              10_000,
            ),
          ),
        );
        yield* Queue.take(test.received);
      }
      yield* TestClock.adjust(1250);
      const first = callers[0];
      if (!first) throw new Error("No caller");
      yield* Fiber.interrupt(first);
      const cancelled = yield* Queue.take(test.cancels);
      // Caller cancellation does not free its handler's place or erase it from the trace.
      for (let n = 0; n < 3; n++)
        expect(yield* Effect.flip(test.call(10_000))).toMatchObject({ code: "QUARK_BUSY" });
      yield* test.heartbeat;
      expect(lines).toHaveLength(1);
      const fields = (line: string) => JSON.parse(line.slice(line.indexOf("{")));
      expect(fields(lines[0] ?? "")).toEqual({
        calls: { "clock.files.folder": 32, "clock.review.file": 32 },
        oldestMs: 1350,
      });
      expect(lines.join("\n")).not.toContain("This payload");
      const second = callers[1];
      if (!second) throw new Error("No second caller");
      yield* Fiber.interrupt(second);
      yield* Queue.take(test.cancels);
      expect(yield* Effect.flip(test.call(10_000))).toMatchObject({ code: "QUARK_BUSY" });
      yield* test.heartbeat;
      expect(lines).toHaveLength(1);
      const ended = handlers.get(cancelled);
      if (!ended) throw new Error("No handler");
      yield* Deferred.succeed(ended, {});
      yield* test.heartbeat;
      // A real end drops below the bound; filling the place begins a new episode.
      yield* Effect.forkScoped(
        test.started().invoke({ service: "clock.other", member: "read" }, 10_000),
      );
      yield* Queue.take(test.received);
      yield* TestClock.adjust(250);
      expect(yield* Effect.flip(test.call(10_000))).toMatchObject({ code: "QUARK_BUSY" });
      yield* test.heartbeat;
      expect(lines).toHaveLength(2);
      expect(fields(lines[1] ?? "")).toEqual({
        calls: { "clock.files.folder": 32, "clock.other.read": 1, "clock.review.file": 31 },
        oldestMs: 1500,
      });
      for (const handler of handlers.values()) yield* Deferred.succeed(handler, {});
      yield* test.heartbeat;
    }),
);

it.effect(
  "a second use under a name in flight is refused, and its cancel ends that use alone",
  () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<string>();
      const aborted: string[] = [];
      const test = yield* running({
        use: (request) =>
          Effect.andThen(
            Effect.sync(() => Queue.offerUnsafe(asked, request.member)),
            Effect.never,
          ).pipe(Effect.onInterrupt(() => Effect.sync(() => aborted.push(request.member)))),
      });
      const use = (name: string, member: string) =>
        test.peer.client.Use({ use: name, provider: "provider", service: "provider.test", member });
      yield* Effect.forkScoped(Effect.ignore(use("first", "read")));
      expect(yield* Queue.take(asked)).toBe("read");
      expect(yield* Effect.flip(use("first", "again"))).toMatchObject({ code: "INVALID_INPUT" });
      yield* Effect.forkScoped(Effect.ignore(use("second", "write")));
      expect(yield* Queue.take(asked)).toBe("write");
      yield* test.peer.client.CancelUse({ use: "first" });
      yield* test.heartbeat;
      expect(aborted).toEqual(["read"]);
    }),
);

it.effect(
  "a call's deadline stands still while a card of a call made within it is open, and runs out its time left after",
  () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      let answer!: (outcome: { decision: "confirmed" }) => void;
      const outcome = new Promise<{ decision: "confirmed" }>((resolve) => {
        answer = resolve;
      });
      const test = yield* running({
        confirmations: () => {
          Deferred.doneUnsafe(opened, Effect.void);
          return { waiting: true, outcome };
        },
      });
      const outerCall = yield* Effect.forkScoped(test.call(100));
      const outerId = yield* Queue.take(test.received);
      yield* TestClock.adjust(40);
      const within = test.started().callWithin(outerId);
      if (!within) throw new Error("The call isn't in flight");
      yield* Effect.forkScoped(
        Effect.ignore(
          test
            .started()
            .invoke({ service: "clock.test", member: "wait" }, 10_000, { outer: within.outer }),
        ),
      );
      const innerId = yield* Queue.take(test.received);
      const asking = yield* Effect.forkScoped(
        test.peer.client.Confirm({ call: innerId, input: card }),
      );
      yield* Deferred.await(opened);
      yield* TestClock.adjust(500);
      expect(yield* pending(outerCall)).toBe(true);
      answer({ decision: "confirmed" });
      yield* Fiber.join(asking);
      yield* TestClock.adjust(59);
      expect(yield* pending(outerCall)).toBe(true);
      yield* TestClock.adjust(1);
      expect(yield* Effect.flip(Fiber.join(outerCall))).toMatchObject({ code: "QUARK_TIMEOUT" });
    }),
);

it.effect("a process that hasn't started takes no calls: it has none to make", () =>
  Effect.gen(function* () {
    const test = yield* running({ skipStart: true });
    // @ts-expect-error Only a started process (`Ready`) has `invoke`.
    const invoke: Ready["invoke"] = test.handle.invoke;
    expect(invoke).toBeDefined();
  }),
);

/** A command to a page, as a quark's `Web` request sends it. */
const dispatchOf = (id: string, call: string) => ({
  id,
  call,
  request: {
    op: "dispatch" as const,
    handle: "0".repeat(32),
    dispatch: {
      expectedRevision: "r",
      command: { kind: "cdp" as const, method: "Runtime.evaluate", params: { expression: "1" } },
    },
  },
});

it.effect("a command whose call ends after it went answers what it did", () =>
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<string>();
    const finish = yield* Deferred.make<void>();
    const test = yield* running({
      // A command waits for its page before it goes, then goes to its end.
      web: (request) =>
        request.op !== "dispatch"
          ? Effect.succeed(undefined)
          : Effect.andThen(
              Queue.offer(asked, "waiting"),
              Effect.uninterruptible(
                Effect.andThen(
                  Queue.offer(asked, "went"),
                  Effect.as(Deferred.await(finish), "done"),
                ),
              ),
            ),
    });
    // It went: the call ending meanwhile doesn't make it unsent.
    const outer = yield* Effect.forkScoped(test.call(10_000));
    const first = yield* Queue.take(test.received);
    const going = yield* Effect.forkScoped(
      Effect.exit(test.peer.client.Web(dispatchOf("w1", first))),
    );
    expect(yield* Queue.take(asked)).toBe("waiting");
    expect(yield* Queue.take(asked)).toBe("went");
    const ending = yield* Effect.forkScoped(Fiber.interrupt(outer));
    yield* Effect.yieldNow;
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(ending);
    expect(yield* Fiber.join(going)).toEqual(Exit.succeed({ value: "done" }));
  }),
);

it.effect(
  "a page whose call ends while it waits is stopped and may have been made; one asked in a call that ended never was",
  () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<string>();
      const test = yield* running({
        // A page waits for its profile's clearing before it is made; this one's never ends.
        web: (request) =>
          request.op !== "create"
            ? Effect.succeed(undefined)
            : Effect.andThen(Queue.offer(asked, "waiting"), Effect.never),
      });
      const create = (id: string, call: string) =>
        test.peer.client.Web({
          id,
          call,
          request: {
            op: "create",
            profile: { id: "6f1c2a1e-6c5a-4a8e-9f3e-0d6c1d2b3a4f", kind: "persistent" },
          },
        });
      // The call runs out its time while the page waits.
      yield* Effect.forkScoped(Effect.ignore(test.call(100)));
      const call = yield* Queue.take(test.received);
      const making = yield* Effect.forkScoped(Effect.flip(create("w2", call)));
      expect(yield* Queue.take(asked)).toBe("waiting");
      yield* TestClock.adjust("200 millis");
      // Stopped on its way, it never says nothing ran.
      const stopped = yield* Fiber.join(making);
      expect(stopped).toMatchObject({ code: "ABORTED" });
      expect(stopped).not.toMatchObject({ detail: { mayHaveRun: false } });
      // Asked in the call that has ended, it is never sent.
      expect(yield* Effect.flip(create("w3", call))).toMatchObject({
        code: "ABORTED",
        detail: { mayHaveRun: false },
      });
      expect(yield* Queue.size(asked)).toBe(0);
    }),
);
