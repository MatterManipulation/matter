// A process Matter starts lives in the scope that started it: ending the
// scope ends its whole group (`process-group.ts`) and waits until none of it
// can still write, and the ledger the next start reaps (`home/processes.ts`)
// holds it until then.
import type { ChildProcess } from "node:child_process";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { RecordedProcesses } from "./home/processes.ts";
import { groupLeader, groupOf } from "./process-group.ts";
import { type Coded, isCodedFailure } from "./sdk/coded-error.ts";
import { failureAccount } from "./sdk/errors.ts";

/** Where every process Matter starts is recorded, so that the next Matter on
 * this home ends what a crash left running. */
export class ProcessLedger extends Context.Service<
  ProcessLedger,
  {
    /** Records the group a process Matter just started leads, and answers
     * what drops the record once that group has ended. Fails when the record
     * can't be written, and the caller ends what it started. */
    readonly track: (
      pid: number,
    ) => Effect.Effect<Effect.Effect<void>, Coded<"HOME_FILE_WRITE_FAILED">>;
  }
>()("@matter/ProcessLedger") {
  /** Main's ledger: `processes.json` of Matter's home. */
  static readonly layer = Layer.effect(
    ProcessLedger,
    Effect.map(RecordedProcesses, ({ unmovedRecords }) => ledgerOf(unmovedRecords.track)),
  );
}

/** A ledger over a `track` that records synchronously and throws when it
 * can't, as `processRecords(home).track` does. */
export const ledgerOf = (track: (pid: number) => () => void) =>
  ProcessLedger.of({
    track: (pid) =>
      // the kill path: its guard fails coded or dies; left as verified
      // @effect-diagnostics-next-line unknownInEffectCatch:off anyUnknownInErrorContext:off
      Effect.try({ try: () => track(pid), catch: (error) => error }).pipe(
        Effect.catch((error) =>
          isCodedFailure(error) && error.code === "HOME_FILE_WRITE_FAILED"
            ? Effect.fail(error as Coded<"HOME_FILE_WRITE_FAILED">)
            : Effect.die(error),
        ),
        Effect.map((forget) =>
          // The record is already dropped from what the next write holds.
          Effect.try(forget).pipe(
            Effect.catch((error) =>
              Effect.logWarning(`A process record wasn't dropped: ${failureAccount(error.cause)}`),
            ),
          ),
        ),
      ),
  });

/** A ledger that records nothing, for a build or a check that ends with all it
 * started: a crash of its own leaves what still ran, as no start reaps it.
 * Matter itself never uses it. */
export const unrecorded = ledgerOf(() => () => {});

/** How a process ended, once its output closed. */
export interface Closed {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** Node couldn't start it, as when its command isn't there (`ENOENT`):
 * each caller says so in its own words. */
export class NotStarted extends Data.TaggedError("NotStarted")<{
  readonly error: NodeJS.ErrnoException;
}> {}

/** Its end couldn't be verified (`process-exit.ts`). */
export type StopFailed = Coded<"PROCESS_STOP_FAILED">;

/** A process Matter started, with its group, owned by a scope. */
export interface Owned<C extends ChildProcess> {
  readonly child: C;
  /** Its output closed, or it never started. */
  readonly closed: Effect.Effect<Closed, NotStarted>;
  /** Ends its group and its pipes, which a process it started can hold open,
   * and settles once none of it can still write. One that can't be verified
   * gone keeps its record, which the next start reaps. */
  readonly kill: Effect.Effect<void, StopFailed>;
  /** It finished: what it left running, such as a browser a credential helper
   * opened, is no longer Matter's to end. */
  readonly release: Effect.Effect<void>;
}

export const isStopFailed = (error: unknown): error is StopFailed =>
  isCodedFailure(error) && error.code === "PROCESS_STOP_FAILED";
const stopFailed = (error: unknown): Effect.Effect<never, StopFailed> =>
  isStopFailed(error) ? Effect.fail(error) : Effect.die(error);

/**
 * Starts a process leading a group of its own, recorded in the ledger, for
 * the scope it is started in. `start` spawns it with `leader`'s options. The
 * scope's end, unless it was released or killed first, ends the group and
 * waits for that: an end it can't verify is logged, and its record stays for
 * the next start. Fails, with nothing left running, when Windows can't hold
 * it in a job (PROCESS_NOT_CONTAINED) or its record can't be written.
 */
export function ownProcess<C extends ChildProcess>(
  start: (leader: typeof groupLeader) => C,
): Effect.Effect<
  Owned<C>,
  Coded<"PROCESS_NOT_CONTAINED" | "HOME_FILE_WRITE_FAILED">,
  ProcessLedger | Scope.Scope
> {
  return Effect.gen(function* () {
    const ledger = yield* ProcessLedger;
    let state: "running" | "released" | "ended" | "unverified" = "running";
    let forget: Effect.Effect<void> = Effect.void;
    return yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const child = start(groupLeader);
        const closing = Deferred.makeUnsafe<Closed, NotStarted>();
        child.once("error", (error) =>
          Deferred.doneUnsafe(closing, Exit.fail(new NotStarted({ error }))),
        );
        child.once("close", (code, signal) =>
          Deferred.doneUnsafe(closing, Exit.succeed({ code, signal })),
        );
        // the kill path: its guard fails coded or dies; left as verified
        // @effect-diagnostics-next-line unknownInEffectCatch:off anyUnknownInErrorContext:off
        const group = yield* Effect.try({
          try: () => groupOf(child),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            isCodedFailure(error) && error.code === "PROCESS_NOT_CONTAINED"
              ? Effect.fail(error as Coded<"PROCESS_NOT_CONTAINED">)
              : Effect.die(error),
          ),
        );
        // the kill path: its guard fails coded or dies; left as verified
        // @effect-diagnostics-next-line unknownInEffectCatch:off anyUnknownInErrorContext:off
        const kill = Effect.tryPromise({
          try: () => {
            const ending = group.kill();
            child.stdout?.destroy();
            child.stderr?.destroy();
            return ending;
          },
          catch: (error) => error,
        }).pipe(
          Effect.catch(stopFailed),
          Effect.tap(() =>
            Effect.sync(() => {
              if (state === "running") state = "ended";
            }),
          ),
          Effect.onError(() =>
            Effect.sync(() => {
              state = "unverified";
            }),
          ),
        );
        // Whatever stops the record, a defect such as an unreadable process
        // identity too, ends the process: no finalizer holds it yet.
        if (child.pid !== undefined)
          forget = yield* ledger
            .track(child.pid)
            .pipe(Effect.onError(() => Effect.ignoreCause(kill, { log: "Warn" })));
        const owned: Owned<C> = {
          child,
          closed: Deferred.await(closing),
          kill,
          release: Effect.suspend(() => {
            if (state !== "running") return Effect.void;
            state = "released";
            group.release();
            return forget;
          }),
        };
        return owned;
      }),
      (owned) =>
        Effect.suspend(() => {
          if (state === "ended") return forget;
          if (state !== "running") return Effect.void;
          return owned.kill.pipe(
            Effect.andThen(forget),
            Effect.catch((error) => Effect.logWarning(failureAccount(error))),
          );
        }),
    );
  });
}

/** Waits for `owned` to close, or for `end` to answer first, as a timeout or
 * a cancel does: then its group is ended and verified gone, and its close
 * awaited, which says how it ended all the same. */
export function closedOrEnded<C extends ChildProcess, W, E, R>(
  owned: Owned<C>,
  end: Effect.Effect<W, E, R>,
): Effect.Effect<{ closed: Closed; ended?: W }, NotStarted | StopFailed | E, R> {
  return Effect.raceFirst(
    owned.closed.pipe(Effect.map((closed) => ({ closed }))),
    end.pipe(Effect.map((ended) => ({ ended }))),
  ).pipe(
    Effect.flatMap((first) =>
      "closed" in first
        ? Effect.succeed(first)
        : owned.kill.pipe(
            Effect.andThen(owned.closed),
            Effect.map((closed) => ({ closed, ended: first.ended })),
          ),
    ),
  );
}

/** Answers once `signal` aborts, for a caller outside Effect that cancels
 * with one: the host's calls, until it moves (`untilAborted`). */
export const aborted = (signal: AbortSignal | undefined): Effect.Effect<void> =>
  signal
    ? Effect.callback<void>((resume) => {
        if (signal.aborted) return resume(Effect.void);
        const abort = () => resume(Effect.void);
        signal.addEventListener("abort", abort, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", abort));
      })
    : Effect.never;
