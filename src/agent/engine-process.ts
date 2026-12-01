import { spawn } from "node:child_process";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { startTime } from "../home/processes.ts";
import { ownProcess, ProcessLedger } from "../owned-process.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { type Ended, EngineLauncher, EngineStartFailed, endedReport } from "./drivers/engine.ts";
import { EngineOwner } from "./engine-owner.ts";
import { descendantsOf, endTree, type ProcessIdentity } from "./process-tree.ts";
import type { QuarkAgentKey } from "./protocol.ts";

class ProcessNotRecorded extends matterFailure<ProcessNotRecorded>()("HOME_FILE_WRITE_FAILED", {
  message: "Matter couldn't record its process",
}) {}

/** The agent's view of main's one process registry. */
interface EngineRecords {
  owned(identity: ProcessIdentity, group: boolean, owner?: QuarkAgentKey): void;
  released(identities: ProcessIdentity[]): void;
}

/** A ledger that records each process with main's one registry, as it
 * starts, and lets it go once its group has ended: for a short process an
 * engine runs outside a launch, such as its `--version`. */
export const recordedLedger = (records: EngineRecords) =>
  ProcessLedger.of({
    track: (pid) =>
      Effect.gen(function* () {
        const started = yield* Effect.promise(() => startTime(pid));
        // Ended already, as a `--version` may be: nothing of it is left to record.
        if (!started) return Effect.void;
        const identity = { pid, started };
        records.owned(identity, true);
        return Effect.sync(() => records.released([identity]));
      }),
  });

/** One scoped launcher for every driver. A launch is published only after its
 * group is recorded; scope closure ends the group and its recorded escapees. */
export function engineLauncherLayer(records: EngineRecords) {
  return Layer.succeed(EngineLauncher, {
    launch: Effect.fn("EngineLauncher.launch")(function* (launch) {
      const owner = yield* EngineOwner;
      const scope = yield* Scope.fork(yield* Effect.scope);
      const acquire = Effect.gen(function* () {
        const known: ProcessIdentity[] = [];
        let leader: ProcessIdentity | undefined;
        let treeEnded = false;
        let recordingReport = "Matter couldn't record its process";
        const exited = yield* Deferred.make<Ended>();
        let startReport: string | undefined;
        const ledger = ProcessLedger.of({
          track: Effect.fn("EngineLauncher.track")(function* (pid) {
            const started = yield* Effect.promise(() => startTime(pid));
            if (!started) {
              if (yield* Deferred.isDone(exited))
                recordingReport = startReport ?? endedReport(yield* Deferred.await(exited));
              return yield* Effect.fail(new ProcessNotRecorded());
            }
            leader = { pid, started };
            records.owned(leader, true, owner);
            return Effect.sync(() => {
              // A failed tree cleanup keeps every record for main's reaping.
              if (treeEnded && leader) records.released([leader, ...known]);
            });
          }),
        });
        const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = launch.env;
        const owned = yield* ownProcess((options) => {
          const child = spawn(launch.command, launch.args, {
            cwd: launch.cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
            ...options,
          });
          child.once("error", (error) => {
            startReport = `it couldn't start: ${error.message}`;
            Deferred.doneUnsafe(exited, Exit.succeed({ code: null, signal: null }));
          });
          child.once("exit", (code, signal) =>
            Deferred.doneUnsafe(exited, Exit.succeed({ code, signal })),
          );
          // The callback of write may run before Node emits its pipe error.
          child.stdin.on("error", () => {});
          child.stderr.resume();
          return child;
        }).pipe(
          Effect.provideService(ProcessLedger, ledger),
          Effect.mapError(
            (cause) =>
              new EngineStartFailed({
                message: "The agent didn't start",
                cause,
                detail: {
                  report:
                    cause.code === "HOME_FILE_WRITE_FAILED"
                      ? recordingReport
                      : failureAccount(cause),
                },
              }),
          ),
        );
        if (!leader) {
          const ended = yield* Deferred.await(exited);
          const report = startReport ?? endedReport(ended);
          return yield* Effect.fail(
            new EngineStartFailed({
              message: "The agent didn't start",
              detail: { report },
            }),
          );
        }
        const identity = leader;
        const lane = yield* Semaphore.make(1);
        const pending = yield* Ref.make<{ done?: Deferred.Deferred<void>; again: boolean }>({
          again: false,
        });
        const closed = yield* Ref.make(false);
        const track = Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          const previous = yield* Ref.getAndUpdate(pending, (state) =>
            state.done ? { ...state, again: true } : { done, again: false },
          );
          if (previous.done) return yield* Deferred.await(previous.done);
          yield* Effect.gen(function* () {
            if (yield* Ref.get(closed)) return;
            let again = true;
            while (again) {
              const found = yield* Effect.promise(() => descendantsOf(identity));
              for (const each of found) {
                if (known.some((seen) => seen.pid === each.pid && seen.started === each.started))
                  continue;
                known.push(each);
                records.owned(each, false, owner);
              }
              again = yield* Ref.modify(pending, (state) => [
                state.again,
                state.again ? { ...state, again: false } : { again: false },
              ]);
            }
          }).pipe(
            Semaphore.withPermits(lane, 1),
            Effect.onError(() => Ref.set(pending, { again: false })),
            Effect.onExit((exit) => Deferred.done(done, exit)),
          );
        }).pipe(Effect.withSpan("EngineLauncher.track"), Effect.uninterruptible);
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Ref.set(closed, true);
            // ownProcess owns the real group (a Job Object on Windows). On Unix
            // endTree also reaches descendants that escaped that group.
            yield* Effect.promise(() =>
              endTree({ kill: async () => {}, release() {} }, identity, known),
            );
            yield* owned.kill;
            treeEnded = true;
          }).pipe(Semaphore.withPermits(lane, 1), Effect.ignoreCause({ log: "Warn" })),
        );
        return {
          output: Stream.fromAsyncIterable(owned.child.stdout, (error) => error).pipe(Stream.orDie),
          write: Effect.fn("EngineLauncher.write")((data) =>
            Effect.callback<void>((resume) => {
              const input = owned.child.stdin;
              if (input.destroyed || !input.writable) return resume(Effect.void);
              const finish = () => resume(Effect.void);
              input.once("error", finish);
              input.write(data, () => {
                input.off("error", finish);
                finish();
              });
            }),
          ),
          exited: Deferred.await(exited),
          track,
        };
      });
      return yield* acquire.pipe(
        // Publish only after all ownership and cleanup have been installed.
        Effect.uninterruptible,
        Scope.provide(scope),
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
      );
    }),
  });
}
