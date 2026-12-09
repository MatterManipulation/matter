// What the agent process reported it runs: recorded in the ledger as it
// says so, ended by main when the agent itself ends first or its quark stops.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { ProcessIdentity } from "../../agent/process-tree.ts";
import type { QuarkAgentKey } from "../../agent/protocol.ts";
import type { ProcessRecords } from "../../home/processes.ts";
import { isStopFailed } from "../../owned-process.ts";
import type { CodedFailure } from "../../sdk/coded-error.ts";
import { failureAccount } from "../../sdk/errors.ts";
import { AgentProcessesRunning } from "./failures.ts";

/** Ending recorded processes threw an unexpected error (not `PROCESS_STOP_FAILED`). */
export class EndFailed extends Data.TaggedError("EndFailed")<{ readonly cause: unknown }> {}

/** A process the agent process runs, as it reported it: alone or leading a
 * group, and for which quark's agent, if for one. */
export type Owned = ProcessIdentity & { group: boolean; owner?: QuarkAgentKey };
/** What main ended and couldn't verify gone. */
export type Ended = AgentProcessesRunning;

export const makeOwned = Effect.fn("Agent.owned")(function* (
  records: Pick<ProcessRecords, "add" | "remove">,
  log: (line: string, detail?: string) => Effect.Effect<void>,
  scope: Scope.Scope,
  /** Ends what was recorded and waits until it can't write
   * (`endRecorded`, `src/agent/process-tree.ts`). */
  endProcesses: (left: readonly Owned[]) => Effect.Effect<void, CodedFailure | EndFailed>,
) {
  /** What the running agent reported it runs, until it reports each ended. */
  const running = yield* Ref.make<readonly Owned[]>([]);
  /** What main tried to end and couldn't verify gone. Its record stays for
   * the next Matter to end; meanwhile no agent process starts beside it, and
   * the stop of the quark whose agent ran it fails. */
  const unverified = yield* Ref.make<readonly Owned[]>([]);
  /** Main ending what agent processes ran, in order: the next process's
   * start, a quark's stop and quitting wait for all of it. */
  const endings = yield* Semaphore.make(1);

  const drop = (left: readonly Owned[]) =>
    Effect.forEach(
      left,
      ({ pid }) =>
        Effect.try(() => records.remove(pid)).pipe(
          Effect.catch((error) =>
            log(`A process's record wasn't dropped: ${failureAccount(error.cause)}`),
          ),
        ),
      { discard: true },
    );
  /** Ends `left`, then drops its records; those whose exit can't be verified
   * stay recorded and become unverified. A look for what they started that
   * failed is the log's to say: the records were ended, and go. Its turn in
   * `endings` is taken now, so whatever waits for them after this waits for it.
   * Taking the turn and starting the ending are one step no interruption
   * splits: a turn taken and never released would hold every wait for an
   * ending for good. Its caller may wait uninterruptibly for the turn, as
   * long as the ending before it takes: a kill's grace and exit. Ask it
   * inside `uninterruptible` when what chose `left` must not be split from
   * ending it either. */
  const end = (left: readonly Owned[]) =>
    Effect.gen(function* () {
      if (left.length === 0) return;
      yield* endings.take(1);
      yield* Effect.forkIn(
        endProcesses(left).pipe(
          Effect.matchEffect({
            onSuccess: () => drop(left),
            onFailure: (error) => {
              const cause = error instanceof EndFailed ? error.cause : error;
              return Effect.andThen(
                log(`What an agent ran didn't end cleanly: ${failureAccount(cause)}`),
                isStopFailed(cause)
                  ? Ref.update(unverified, (now) => [...now, ...left])
                  : drop(left),
              );
            },
          }),
          Effect.ensuring(endings.release(1)),
        ),
        scope,
      );
    }).pipe(Effect.uninterruptible);
  const settled = endings.withPermit(Effect.void);

  return {
    /** The agent process runs `record`: recorded first, since a process
     * Matter can't record could outlive a crash of Matter unnoticed; one that
     * can't be is ended, and its engine reports the end. */
    add: (record: Owned) =>
      Effect.try(() =>
        records.add({
          pid: record.pid,
          started: record.started,
          ends: record.group ? "group" : "process",
        }),
      ).pipe(
        Effect.andThen(Ref.update(running, (now) => [...now, record])),
        Effect.catch((error) =>
          Effect.andThen(
            log(`A process couldn't be recorded: ${failureAccount(error.cause)}`),
            end([record]),
          ),
        ),
        Effect.uninterruptible,
      ),
    /** It reported these ended. */
    released: (identities: readonly ProcessIdentity[]) =>
      Effect.gen(function* () {
        const gone = (yield* Ref.get(running)).filter((record) =>
          identities.some(({ pid, started }) => record.pid === pid && record.started === started),
        );
        yield* Ref.update(running, (now) => now.filter((record) => !gone.includes(record)));
        yield* drop(gone);
      }),
    /** The agent process ended: what it ran still runs in groups of its own. */
    endAll: Effect.flatMap(Ref.getAndSet(running, []), end).pipe(Effect.uninterruptible),
    /** A quark stopped: what its agents' engines run ends, and its stop
     * waits for every end under way, whoever started it. */
    endOwnedBy: (installation: string) =>
      Effect.gen(function* () {
        // Taken from what runs and ended, together.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const left = (yield* Ref.get(running)).filter(
              (record) => record.owner?.installation === installation,
            );
            yield* Ref.update(running, (now) => now.filter((record) => !left.includes(record)));
            yield* end(left);
          }),
        );
        yield* settled;
        if (
          (yield* Ref.get(unverified)).some((record) => record.owner?.installation === installation)
        )
          return yield* new AgentProcessesRunning({});
      }),
    settled,
    /** Nothing an agent process ran is left unverified: one may start. */
    verified: Effect.gen(function* () {
      if ((yield* Ref.get(unverified)).length) return yield* new AgentProcessesRunning({});
    }),
  };
});
