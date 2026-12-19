// One catalogue and one no-prompt discovery per engine, shared by every caller.

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  type AdvertisedOptions,
  loadEngineOptions,
  saveEngineOptions,
} from "../home/engine-options.ts";
import { inHomeFiles } from "../home/home-files.ts";
import { offers } from "../sdk/agent-choices.ts";
import { MODEL_OPTION } from "../sdk/agent-state.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import {
  EngineSignedOut,
  EngineTooOld,
  EngineUntilUsed,
  type StartFailure,
  type Use,
} from "./drivers/engine.ts";
import { loggedAccount } from "./engine-failures.ts";
import { type EngineId, engineSpec, updateAdvice } from "./engines.ts";
import {
  OptionsClosed,
  OptionsFailed,
  OptionsNeedSetup,
  OptionsNotReadied,
  OptionsTooOld,
  OptionsUntilUsed,
} from "./service-failures.ts";
import type { EngineView, ProgramView } from "./view.ts";

/** The refusals a catalogue read already answers. */
export type OptionsReadFailure =
  | OptionsClosed
  | OptionsNeedSetup
  | OptionsFailed
  | OptionsTooOld
  | OptionsUntilUsed
  | OptionsNotReadied;

/** Who reads an engine's choices: the person's use of it now, which alone
 * readies what it needs before its first use, or a listing, which never does. */
export type OptionsReader = Use | "listing";

/** A use's read couldn't ready what the engine needs before its first use
 * (`EngineFirstUse.prepare`): the readying's own failure, never the
 * catalogue's, so it is answered to that read and kept nowhere. */
export class FirstUseFailed extends Data.TaggedError("FirstUseFailed")<{
  readonly cause: StartFailure | EngineTooOld;
}> {}

/** A probe's answer to its callers and those that joined it, kept nowhere. */
type Unkept = OptionsNotReadied | OptionsUntilUsed;

type Status =
  | { kind: "empty" }
  | { kind: "known"; value: AdvertisedOptions }
  | { kind: "probing"; fiber: Fiber.Fiber<void, Unkept> }
  | { kind: "failed"; failure: OptionsFailed | OptionsTooOld; attempts: number; retryAt: number }
  | { kind: "defect"; cause: Cause.Cause<Unkept> }
  | { kind: "closed" };
interface Deps<E> {
  installed(): boolean;
  program(): ProgramView;
  /** Whether what the engine needs before its first use is here, as for
   * every engine that needs nothing: a listing reads its choices only then. */
  ready: Effect.Effect<boolean>;
  /** Readies what the engine needs before its first use, for the person's
   * `use`, with no clock: failing `FirstUseFailed`. */
  prepare: (use: Use) => Effect.Effect<void, FirstUseFailed>;
  /** One read of the engine's choices, under its own deadline. */
  probe: () => Effect.Effect<AdvertisedOptions, E>;
  needsSignIn(): boolean;
  /** A probe's typed signed-out answer belongs to the engine's identity. */
  signedOut: Effect.Effect<void>;
  changed(): void;
  /** A line for Matter's log: why a read failed. */
  log(text: string): void;
  random?(): number;
}

export const engineOptions = Effect.fn("EngineOptions.make")(function* <E>(
  home: string,
  engine: EngineId,
  version: string,
  deps: Deps<E>,
) {
  const inHome = yield* inHomeFiles;
  const scope = yield* Effect.scope;
  const status = yield* Ref.make<Status>({ kind: "empty" });
  const writes = yield* Semaphore.make(1);
  const probes = yield* Semaphore.make(1);
  const current = () => status.ref.current;
  const set = (next: Status) => {
    if (current().kind === "closed") return;
    status.ref.current = next;
    deps.changed();
  };
  const failed = Effect.fn("EngineOptions.failed")(function* (error: unknown, attempts: number) {
    if (error instanceof EngineSignedOut) {
      set({ kind: "empty" });
      yield* deps.signedOut;
      return;
    }
    if (error instanceof EngineTooOld) {
      deps.log(loggedAccount(error));
      set({
        kind: "failed",
        attempts: attempts + 1,
        retryAt: Number.POSITIVE_INFINITY,
        failure: new OptionsTooOld({
          words: error.message,
          ...(error.guidance ? { advice: error.guidance } : {}),
          report: failureAccount(error),
          cause: error,
        }),
      });
      return;
    }
    const delay =
      Math.min(300_000, 5_000 * 2 ** Math.min(attempts, 6)) *
      (1 + (deps.random?.() ?? Math.random()));
    const retryAt = (yield* Clock.currentTimeMillis) + delay;
    const report = failureAccount(error);
    deps.log(`its options couldn't be read: ${loggedAccount(error)}`);
    const program = deps.program();
    const older = program.by === "person" ? program.older : undefined;
    const advice = updateAdvice(program.by === "person" && program.manager !== undefined);
    set({
      kind: "failed",
      attempts: attempts + 1,
      retryAt,
      failure: new OptionsFailed({
        words: older
          ? `${advice} ${older.line}. Its choices couldn't be read.`
          : `${engineSpec(engine).title}'s choices couldn't be read.`,
        report,
        recovery: older ? { kind: "update", advice } : { kind: "retry", delay, retryAt },
        cause: error,
      }),
    });
  });
  const save = (advertised?: AdvertisedOptions) =>
    inHome(saveEngineOptions(home, engine, { version, ...(advertised ? { advertised } : {}) }));
  /** What a listing says of an engine whose choices are read once it is used. */
  const untilUsed = () =>
    new OptionsUntilUsed({
      words: `${engineSpec(engine).title}'s choices appear once a conversation on it starts.`,
      cause: undefined,
    });
  /** A use's readying that failed, in its own words, for that read alone. */
  const notReadied = ({ cause }: FirstUseFailed) => {
    deps.log(`what it needs first wasn't readied: ${loggedAccount(cause)}`);
    return new OptionsNotReadied({
      words: `${cause.message.replace(/\.$/, "")}.`,
      ...(cause.guidance ? { advice: cause.guidance } : {}),
      ...(typeof cause.detail?.report === "string" ? { report: cause.detail.report } : {}),
      cause,
    });
  };
  /** A probe's failure: what is answered and kept nowhere fails it; the
   * catalogue's own is kept (`failed`). */
  const unkept = (error: unknown, attempts: number): Effect.Effect<void, Unkept> => {
    if (error instanceof EngineUntilUsed) {
      set({ kind: "empty" });
      return Effect.fail(untilUsed());
    }
    return failed(error, attempts);
  };
  const needsSignIn = () =>
    new OptionsNeedSetup({
      words: `${engineSpec(engine).title} isn't signed in.`,
      needs: "signIn",
      cause: undefined,
    });
  /** The engine's choices, for its `reader`: a listing never readies what
   * the engine needs before its first use, and answers at once while that
   * isn't here; the person's use readies it, its failure that read's alone. */
  const read: (
    reader: OptionsReader,
    model?: string,
  ) => Effect.Effect<AdvertisedOptions, OptionsReadFailure> = Effect.fn("EngineOptions.read")(
    function* (reader: OptionsReader, model?: string) {
      const state = current();
      if (state.kind === "closed") return yield* new OptionsClosed({});
      if (!deps.installed())
        return yield* new OptionsNeedSetup({
          words: `${engineSpec(engine).title} isn't on this computer.`,
          needs: "install",
          cause: undefined,
        });
      if (deps.needsSignIn()) {
        if (state.kind === "failed" || state.kind === "known") set({ kind: "empty" });
        return yield* needsSignIn();
      }
      // A use readies what the engine needs first before anything answers
      // it: a catalogue held is no sign that it is here. Its failure is that
      // read's alone, kept nowhere.
      if (reader !== "listing" && !(yield* deps.ready)) {
        const readied = yield* Effect.result(deps.prepare(reader));
        if (Result.isFailure(readied)) {
          if (readied.failure.cause instanceof EngineSignedOut) {
            yield* deps.signedOut;
            return yield* needsSignIn();
          }
          return yield* notReadied(readied.failure);
        }
      }
      if (state.kind === "known") {
        const values =
          state.value.options.find((option) => option.id === MODEL_OPTION)?.values ?? [];
        if (model !== undefined && !offers(values, model)) {
          set({ kind: "empty" });
          // A saved catalogue can predate an engine's configuration. Discover
          // once before refusing; the fresh answer is final for this request.
          return yield* read(reader);
        }
        return structuredClone(state.value);
      }
      if (state.kind === "defect") return yield* Effect.failCause(state.cause);
      if (reader === "listing" && !(yield* deps.ready)) return yield* untilUsed();
      if (state.kind === "probing") {
        // Superseding a probe interrupts only its worker, not callers waiting for the new reading.
        const exit = yield* Fiber.await(state.fiber);
        if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
          return yield* Effect.failCause(exit.cause);
        return yield* read(reader);
      }
      if (state.kind === "failed" && (yield* Clock.currentTimeMillis) < state.retryAt)
        return yield* Effect.fail(state.failure);
      const attempts = state.kind === "failed" ? state.attempts : 0;
      const probing: Extract<Status, { kind: "probing" }> = {
        kind: "probing",
        fiber: undefined as unknown as Fiber.Fiber<void, Unkept>,
      };

      const work = probes
        .withPermit(
          Effect.gen(function* () {
            const value = yield* deps.probe();
            yield* writes
              .withPermit(
                Effect.gen(function* () {
                  if (current() !== probing) return;
                  yield* save(value);
                  if (current() === probing) set({ kind: "known", value });
                }),
              )
              .pipe(Effect.uninterruptible);
          }),
        )
        .pipe(
          Effect.catch((error) => (current() === probing ? unkept(error, attempts) : Effect.void)),
          Effect.catchCause((cause) => {
            if (Cause.hasDies(cause) && current() === probing) {
              deps.log(
                `its options discovery failed unexpectedly: ${failureAccount(Cause.squash(cause))}`,
              );
              set({ kind: "defect", cause });
            }
            return Effect.failCause(cause);
          }),
        );
      // Install the identity before the worker can publish a reading.
      probing.fiber = yield* Effect.forkIn(work, scope, { startImmediately: false });
      set(probing);
      const exit = yield* Fiber.await(probing.fiber);
      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
        return yield* Effect.failCause(exit.cause);
      return yield* read(reader);
    },
  );
  const close = Effect.fn("EngineOptions.close")(function* () {
    const state = current();
    set({ kind: "closed" });
    if (state.kind === "probing") yield* Fiber.interrupt(state.fiber);
    yield* probes.withPermit(Effect.void);
    yield* writes.withPermit(Effect.void);
  });
  yield* Scope.addFinalizer(scope, close());
  return {
    /** The catalogue Matter holds, read before or saved with this version,
     * while nobody is known to be signed out: nothing starts for it. */
    get held(): AdvertisedOptions | undefined {
      const state = current();
      return state.kind === "known" && !deps.needsSignIn()
        ? structuredClone(state.value)
        : undefined;
    },
    get view(): EngineView["optionsDiscovery"] {
      if (deps.needsSignIn()) return undefined;
      const state = current();
      if (state.kind === "probing") return { state: "loading" };
      if (state.kind === "failed") return { state: "failed", problem: problemOf(state.failure) };
      if (state.kind === "defect")
        return {
          state: "failed",
          problem: { message: `${engineSpec(engine).title}'s choices couldn't be read.` },
        };
      return undefined;
    },
    load: Effect.fn("EngineOptions.load")(function* () {
      const saved = yield* inHome(loadEngineOptions(home, engine)).pipe(
        Effect.catch((failure) => {
          deps.log(
            `its options cache couldn't be read, so it will be read again: ${failure.report}`,
          );
          return Effect.succeed(undefined);
        }),
      );
      if (saved?.version === version && saved.advertised)
        set({ kind: "known", value: saved.advertised });
    }),
    /** A real session supersedes an in-flight probe, including its late answer. */
    observe: Effect.fn("EngineOptions.observe")(function* (value: AdvertisedOptions) {
      yield* writes
        .withPermit(
          Effect.gen(function* () {
            const state = current();
            if (
              state.kind === "closed" ||
              // Advertised options are plain data, compared by value: they stringify.
              // @effect-diagnostics-next-line globalJsonInEffect:off
              (state.kind === "known" && JSON.stringify(state.value) === JSON.stringify(value))
            )
              return;
            yield* save(value);
            const old = current();
            set({ kind: "known", value: structuredClone(value) });
            if (old.kind === "probing")
              yield* Fiber.interrupt(old.fiber).pipe(Effect.forkIn(scope));
          }),
        )
        .pipe(
          Effect.catch((error) => failed(error, 0)),
          Effect.uninterruptible,
        );
    }),
    /** A newly installed version must advertise again before anyone picks
     * from it: listed, as installing isn't using it. */
    installed: Effect.fn("EngineOptions.installed")(function* () {
      const state = current();
      if (state.kind === "closed") return;
      set({ kind: "empty" });
      if (state.kind === "probing") yield* Fiber.interrupt(state.fiber).pipe(Effect.forkIn(scope));
      yield* writes.withPermit(save()).pipe(
        Effect.tapError((error) => failed(error, 0)),
        Effect.uninterruptible,
      );
      yield* read("listing");
    }),
    read,
    /** The person's Check again or a completed sign-in reads the engine anew, as a listing. */
    refresh: Effect.fn("EngineOptions.refresh")(function* () {
      const state = current();
      if (state.kind !== "closed" && state.kind !== "probing") set({ kind: "empty" });
      return yield* read("listing");
    }),
    close,
  };
});
export type EngineOptions = Effect.Success<ReturnType<typeof engineOptions>>;

/** An engine's options for a reader: the catalogue Matter holds answers at
 * once, and the sign-in behind it is checked after (`behind`, which starts
 * that check without waiting for it, paced by `Engine.checkBehind`): one
 * that turns out gone changes the engine's view (Set up …) and the next read.
 * With none held, the check comes first, so a person back from an outside
 * sign-in learns it without restarting Matter. Each check starts the engine once. */
export const heldFirst = Effect.fn("EngineOptions.heldFirst")(function* (
  catalogue: Pick<EngineOptions, "held" | "read">,
  signIn: {
    readonly installed: boolean;
    readonly identify: Effect.Effect<void>;
    readonly behind: Effect.Effect<void>;
  },
  reader: OptionsReader,
) {
  if (signIn.installed && catalogue.held !== undefined) yield* signIn.behind;
  else if (signIn.installed) yield* signIn.identify;
  return yield* catalogue.read(reader);
});
