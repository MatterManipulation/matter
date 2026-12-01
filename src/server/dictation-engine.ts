// The speech engine's process, warm while dictation uses it.
import { type ChildProcess, fork } from "node:child_process";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type { FromEngine, ToEngine } from "../dictation/protocol.ts";
import { type Owned, ownProcess, ProcessLedger, type StopFailed } from "../owned-process.ts";
import { failureAccount } from "../sdk/errors.ts";
import {
  DictationUnavailable,
  EngineFailed,
  type EngineFailure,
  EngineStopped,
  NotMadeOut,
} from "./dictation-failures.ts";

/** The engine ends after this long without a take. */
export const IDLE_MS = 10 * 60_000;
/** Longest waits, past which the engine is ended as stuck. */
export const NATIVE_MS = 30_000;
const LOAD_MS = 120_000;
const TRANSCRIBE_MS = 120_000;
/** What is kept of what the engine prints, for the log when it stops. */
const STDERR_KEPT = 4_000;
const STDERR_CHUNKS = 64;

/** How a warm engine ended: the failure what waited on it hears, and what
 * Matter's log says of it, if anything. */
interface Ending {
  readonly failure: EngineFailure;
  readonly logged?: string;
}

/** One process of the engine, for its scope: closing it ends the process's
 * group, and drops its record once none of it can still write. */
interface Warm {
  readonly scope: Scope.Closeable;
  readonly child: ChildProcess;
  /** Ends its group, verified. */
  readonly kill: Owned<ChildProcess>["kill"];
  /** Its answers, as they come; each request listens before it asks. */
  readonly answers: PubSub.PubSub<FromEngine>;
  /** Whether this machine can run it: its first message. */
  readonly native: Deferred.Deferred<void, EngineFailure>;
  /** The model it loaded, or is loading. */
  readonly loaded: Ref.Ref<
    Option.Option<{ model: string; done: Deferred.Deferred<void, EngineFailure> }>
  >;
  /** Its end, however it came: by itself, or ended by Matter. */
  readonly ended: Deferred.Deferred<never, Ending>;
  /** The last of what it printed. */
  readonly printed: Queue.Queue<string>;
}

const tail = (warm: Warm) =>
  Effect.map(Queue.clear(warm.printed), (chunks) => chunks.join("").slice(-STDERR_KEPT));

/**
 * The speech engine's process: started when dictation first needs it, ended
 * after `IDLE_MS` on the Clock without a take, and with Matter. A process
 * that ends unasked fails what waited on it, and the next call starts
 * another. Each answer it owes has a bound; one past it ends the process as
 * stuck.
 */
export class DictationEngine extends Context.Service<
  DictationEngine,
  {
    /** Starts the engine if it isn't running, and answers once it says this
     * machine can run it: `DICTATION_UNAVAILABLE` where no build exists. */
    readonly ready: Effect.Effect<void, EngineFailure>;
    /** Loads `model` if the engine hasn't. */
    readonly load: (model: string) => Effect.Effect<void, EngineFailure>;
    /** What the engine heard in `pcm`, once the model has loaded. */
    readonly transcribe: (
      model: string,
      pcm: Float32Array,
    ) => Effect.Effect<string, EngineFailure | NotMadeOut>;
    /** Ends the engine, now: what waited on it fails. Answers once no engine
     * this one started can still hold the model open, one already ending too;
     * fails while one's end couldn't be verified. */
    readonly stop: Effect.Effect<void, StopFailed>;
  }
>()("@matter/DictationEngine") {
  static readonly layer = (launch: { readonly node: string; readonly entry: string }) =>
    Layer.effect(DictationEngine, make(launch));
}

const make = Effect.fn("DictationEngine.make")(function* (launch: {
  readonly node: string;
  readonly entry: string;
}): Effect.fn.Return<DictationEngine["Service"], never, ProcessLedger | Scope.Scope> {
  const scope = yield* Effect.scope;
  const ledger = yield* ProcessLedger;
  const warmth = yield* SynchronizedRef.make(Option.none<Warm>());
  const idle = yield* FiberHandle.make<void, never>();
  // Each engine's watcher, which closes it once it ended: `stop` answers for every one.
  const endings = yield* FiberSet.make<void, never>();
  const nextId = yield* Ref.make(0);
  /** Ends that couldn't be verified: every stop fails while one is left. */
  const unverified = yield* Ref.make<readonly StopFailed[]>([]);

  /** Ends `warm`, once, as `ending` says; what waited on it hears why. */
  const end = (warm: Warm, ending: Ending) => Deferred.fail(warm.ended, ending);

  /** Watches `warm` until it ends, then takes it out of use and closes it. */
  const watch = (warm: Warm) =>
    Deferred.await(warm.ended).pipe(
      Effect.catch(({ logged }) =>
        Effect.gen(function* () {
          yield* SynchronizedRef.update(
            warmth,
            Option.filter((each) => !Deferred.isDoneUnsafe(each.ended)),
          );
          if (logged) {
            const printed = yield* tail(warm);
            yield* Effect.log(`${logged}${printed ? `\n${printed}` : ""}`);
          }
          // One that can't be verified gone keeps its record, for the next
          // start to reap, and fails every later stop: the model may be held open.
          yield* warm.kill.pipe(
            Effect.catch((failure) =>
              Effect.andThen(
                Effect.log(
                  `The dictation engine's end couldn't be verified: ${failureAccount(failure)}`,
                ),
                Ref.update(unverified, (all) => [...all, failure]),
              ),
            ),
          );
          yield* Scope.close(warm.scope, Exit.void);
        }),
      ),
    );

  const start = Effect.gen(function* () {
    const own = yield* Scope.fork(scope, "sequential");
    const warm = yield* Effect.gen(function* () {
      const answers = yield* PubSub.unbounded<FromEngine>();
      const native = yield* Deferred.make<void, EngineFailure>();
      const ended = yield* Deferred.make<never, Ending>();
      const printed = yield* Queue.sliding<string>(STDERR_CHUNKS);
      const owned = yield* ownProcess((leader) =>
        fork(launch.entry, [], {
          execPath: launch.node,
          execArgv: [],
          ...leader,
          stdio: ["ignore", "ignore", "pipe", "ipc"],
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          serialization: "advanced",
        }),
      ).pipe(
        Effect.mapError((failure) => new EngineFailed({ report: failureAccount(failure) })),
        Effect.provideService(ProcessLedger, ledger),
        Scope.provide(own),
      );
      const { child } = owned;
      const warm: Warm = {
        scope: own,
        child,
        kill: owned.kill,
        answers,
        native,
        loaded: yield* Ref.make<
          Option.Option<{ model: string; done: Deferred.Deferred<void, EngineFailure> }>
        >(Option.none()),
        ended,
        printed,
      };
      const stopped = (why: string): Ending => ({
        failure: new EngineStopped({ report: why }),
        logged: `The dictation engine ended: ${why}`,
      });
      // Node's callbacks: each settles what it says at once.
      child.stderr?.setEncoding("utf8").on("data", (text: string) => {
        Queue.offerUnsafe(printed, text);
      });
      child.on("error", (error) => Deferred.doneUnsafe(ended, Effect.fail(stopped(error.message))));
      child.on("exit", (code, signal) =>
        Deferred.doneUnsafe(ended, Effect.fail(stopped(`it stopped (${signal ?? code})`))),
      );
      child.on("message", (message: FromEngine) => {
        if (message.type !== "native") return PubSub.publishUnsafe(answers, message);
        if (message.ok) return Deferred.doneUnsafe(native, Effect.void);
        // An engine that can't run here is of no further use.
        const failure =
          message.why === "missing"
            ? new DictationUnavailable()
            : new EngineFailed({ report: message.message });
        Deferred.doneUnsafe(native, Effect.fail(failure));
        Deferred.doneUnsafe(
          ended,
          Effect.fail({
            failure,
            logged: `The dictation engine was ended: ${failure.message}`,
          }),
        );
      });
      return warm;
    }).pipe(Effect.onError(() => Scope.close(own, Exit.void)));
    yield* FiberSet.run(endings, watch(warm));
    // Its first answer has a bound too: a stuck engine is ended. Watched from
    // the service's scope: the engine's own closes as it ends.
    yield* Deferred.await(warm.native).pipe(
      Effect.raceFirst(Effect.ignore(Deferred.await(warm.ended))),
      Effect.timeoutOrElse({
        duration: Duration.millis(NATIVE_MS),
        orElse: () => {
          const failure = new EngineFailed({ report: `it didn't answer in ${NATIVE_MS / 1000} s` });
          return Effect.andThen(
            Deferred.fail(warm.native, failure),
            end(warm, {
              failure,
              logged: `The dictation engine was ended: ${failure.message}`,
            }),
          );
        },
      }),
      Effect.ignore,
      Effect.forkIn(scope, { startImmediately: true }),
    );
    return warm;
  });

  /** The warm engine, started if none is: one that ended isn't. One step,
   * whole: an engine started is watched and kept warm before an interrupt
   * can land, or it would run unwatched and the next take start a second
   * beside it. Starting waits on nothing long: its first answer's wait is
   * forked, and its record's write is bounded. */
  const warmNow = SynchronizedRef.modifyEffect(warmth, (now) =>
    Option.isSome(now) && !Deferred.isDoneUnsafe(now.value.ended)
      ? Effect.succeed([now.value, now] as const)
      : Effect.map(start, (warm) => [warm, Option.some(warm)] as const),
  ).pipe(Effect.uninterruptible);

  /** Waits for `warm` to answer `message` as `answered` reads it, within
   * `within`: past it the engine is ended as stuck; ended meanwhile, the
   * wait fails as it ended. */
  const ask = <A, E>(
    warm: Warm,
    message: ToEngine,
    within: number,
    answered: (answer: FromEngine) => Option.Option<Effect.Effect<A, E>>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const answers = yield* PubSub.subscribe(warm.answers);
        yield* Effect.sync(() => warm.child.send(message));
        for (;;) {
          const found = answered(yield* PubSub.take(answers));
          if (Option.isSome(found)) return yield* found.value;
        }
      }),
    ).pipe(
      Effect.raceFirst(
        Effect.catch(Deferred.await(warm.ended), ({ failure }) => Effect.fail(failure)),
      ),
      Effect.timeoutOrElse({
        duration: Duration.millis(within),
        orElse: () => {
          const failure = new EngineStopped({ report: `it didn't answer in ${within / 1000} s` });
          return Effect.andThen(
            end(warm, {
              failure,
              logged: `The dictation engine was ended: ${failure.message}`,
            }),
            Effect.fail(failure),
          );
        },
      }),
    );

  const stopNow: Effect.Effect<void> = Effect.gen(function* () {
    const now = yield* SynchronizedRef.get(warmth);
    if (Option.isSome(now))
      yield* end(now.value, { failure: new EngineStopped({ report: "Matter ended it" }) });
  });
  /** The engine rests from now: after `IDLE_MS` without a take, it ends. */
  const rest = FiberHandle.run(idle, Effect.andThen(Effect.sleep(IDLE_MS), stopNow)).pipe(
    Effect.asVoid,
  );

  const ready = Effect.gen(function* () {
    yield* rest;
    const warm = yield* warmNow;
    yield* Deferred.await(warm.native);
    return warm;
  });

  const load = (model: string) =>
    Effect.gen(function* () {
      const warm = yield* ready;
      const done = yield* Ref.modify(warm.loaded, (now) => {
        if (Option.isSome(now) && now.value.model === model) return [now.value.done, now];
        const done = Deferred.makeUnsafe<void, EngineFailure>();
        return [done, Option.some({ model, done })];
      });
      if (!Deferred.isDoneUnsafe(done))
        yield* ask(warm, { type: "load", model }, LOAD_MS, (answer) =>
          answer.type === "loaded"
            ? Option.some(Effect.void)
            : answer.type === "load-failed"
              ? Option.some(
                  Effect.andThen(
                    Ref.set(warm.loaded, Option.none()),
                    Effect.fail(
                      new EngineFailed({
                        report: `the speech model didn't load: ${answer.message}`,
                      }),
                    ),
                  ),
                )
              : Option.none(),
        ).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.forkIn(warm.scope),
        );
      yield* Deferred.await(done);
      return warm;
    });

  yield* Effect.addFinalizer(() => Effect.andThen(stopNow, FiberSet.awaitEmpty(endings)));

  return {
    ready: Effect.asVoid(ready),
    load: (model) => Effect.asVoid(load(model)),
    transcribe: (model, pcm) =>
      Effect.gen(function* () {
        const warm = yield* load(model);
        const id = yield* Ref.getAndUpdate(nextId, (n) => n + 1);
        return yield* ask(warm, { type: "transcribe", id, pcm }, TRANSCRIBE_MS, (answer) =>
          answer.type === "heard" && answer.id === id
            ? Option.some(Effect.succeed(answer.text))
            : answer.type === "failed" && answer.id === id
              ? Option.some(Effect.fail(new NotMadeOut({ report: answer.message })))
              : Option.none(),
        );
      }).pipe(Effect.ensuring(rest)),
    stop: Effect.gen(function* () {
      yield* stopNow;
      yield* FiberSet.awaitEmpty(endings);
      const [failed] = yield* Ref.get(unverified);
      if (failed) return yield* Effect.fail(failed);
    }),
  };
});
