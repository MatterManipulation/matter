import { type ChildProcess, fork, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import type { ProcessRecords } from "../home/processes.ts";
import { isStopFailed, type StopFailed } from "../owned-process.ts";
import { groupLeader, groupOf, type ProcessGroup } from "../process-group.ts";
import { folderProblem, programAt, programEnv } from "../program-path.ts";
import { type Coded, type CodedFailure, isCodedFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { COMMAND_CHUNK_BYTES } from "./command-chunk.ts";
import type { CommandExit } from "./command-protocol.ts";
import {
  COMMAND_START_MS,
  type CommandStart,
  commandFailure,
  type LauncherGo,
  type LauncherInput,
  type LauncherMessage,
} from "./command-protocol.ts";

export interface CommandLaunch {
  node: string;
  entry: string;
  env?: NodeJS.ProcessEnv;
}

/** Why a command's or a terminal's end failed: its group's end couldn't be
 * verified, or its record couldn't be dropped. */
export type EndFailure = StopFailed | Coded<"HOME_FILE_WRITE_FAILED">;

/**
 * On macOS and Linux a command needs no launcher: main starts it behind this
 * gate, a shell leading the command's group, which waits on the control pipe
 * (fd 3) until main has recorded the group, then leaves a watcher that ends
 * the whole group if main goes (the pipe's end), and becomes the command. On
 * Windows a launcher process holds it, in a Job.
 */
export const GATE =
  'IFS= read -r _ <&3 || exit 1; ( exec </dev/null >/dev/null 2>&1; IFS= read -r _ <&3; kill -9 0 ) & exec "$@" 3<&-';
const gated = process.platform !== "win32";
/** The gate's shell: dash where the system has it (macOS and Debian's
 * kind), which starts in half the time; any POSIX shell runs the gate. */
export const GATE_SHELL = gated && existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh";

/** Why a command can't start as `start` asks, where main starts it itself
 * (macOS and Linux), with its reason: its folder isn't one, or a file of its
 * name isn't one it may run (`COMMAND_START_FAILED`), or nothing has its name
 * as the system looks one up (`COMMAND_NOT_FOUND`). None on Windows, whose
 * launcher says. */
export function startProblem(
  launch: CommandLaunch,
  start: CommandStart,
): { reason: "COMMAND_START_FAILED" | "COMMAND_NOT_FOUND"; message: string } | undefined {
  if (!gated) return undefined;
  const { cwd } = start.options;
  const folder = cwd === undefined ? undefined : folderProblem(cwd);
  if (folder) return { reason: "COMMAND_START_FAILED", message: folder };
  if (programOf(launch, start)) return undefined;
  return programOf(launch, start, false)
    ? {
        reason: "COMMAND_START_FAILED",
        message: `${start.file} is there, but isn't a program it may run.`,
      }
    : { reason: "COMMAND_NOT_FOUND", message: `No program ${start.file} was found to run.` };
}

/** The file `start` names, as execvp finds it; any file of that name, with
 * `executable` false. */
const programOf = (launch: CommandLaunch, start: CommandStart, executable = true) =>
  programAt(
    start.file,
    start.options.cwd ?? process.cwd(),
    programEnv(launch.env ?? process.env, start.options.env),
    { executable },
  );

/** A program the system says isn't there. */
const programMissing = (said: string) =>
  commandFailure("COMMAND_NOT_FOUND", `The command's program isn't there: ${said}`);

/** A process main started and recorded, and the record's end. */
interface Ownership {
  readonly group: ProcessGroup;
  readonly forget: () => void;
}

/** Contains and records `child` before anything else of it runs; one that
 * can't be is ended at once, and never runs its program. */
export function contain(
  child: ChildProcess,
  records: Pick<ProcessRecords, "track">,
  what: string,
): Ownership | Error {
  let group: ProcessGroup | undefined;
  try {
    group = groupOf(child);
    if (!child.pid) throw new Error(`${what} has no process ID`);
    return { group, forget: records.track(child.pid) };
  } catch (error) {
    group?.kill();
    child.kill("SIGKILL");
    return error instanceof Error ? error : new Error(String(error));
  }
}

type Phase = "starting" | "running" | "stopping" | "ending" | "ended";
type Pipe = "stdout" | "stderr";

/** Main's one owner of a command, its group and its durable record: on
 * Windows through its launcher. */
export interface OwnedCommand {
  /** Settles once it runs, with its program's process ID, or fails with why it never did. */
  readonly started: Effect.Effect<number, CodedFailure>;
  /** How it ended, once its group is gone and its record dropped: its exit,
   * or why it never ran or couldn't be ended. */
  readonly outcome: Deferred.Deferred<CommandExit | CodedFailure>;
  /** Done once the quark has had each pipe's end or discarded it. Node
   * closes a pipe whose output was read as the program ends, before the quark
   * asks for its end: the command stays until that last read answers it. */
  readonly drained: Effect.Effect<void>;
  /** Ends it, and settles once it has; fails when its record couldn't be
   * dropped or its group's end verified. Unread output goes. */
  readonly end: Effect.Effect<void, EndFailure>;
  /** The result of its group's end and record removal; waiting doesn't end it. */
  readonly ended: Effect.Effect<void, EndFailure>;
  readonly discardPipe: (pipe: Pipe) => Effect.Effect<void>;
  readonly read: (pipe: Pipe) => Effect.Effect<string | null, CodedFailure>;
  /** Writes `data`, in base64, to its input. */
  readonly write: (data: string) => Effect.Effect<null, CodedFailure>;
  /** Closes its input after the writes before it; output remains readable. */
  readonly closeInput: Effect.Effect<null, CodedFailure>;
}

/** Starts `request`'s command for the scope it is asked in, which must
 * outlast it: the scope's end doesn't end it (`end` does). */
export const startCommand = Effect.fnUntraced(function* (
  launch: CommandLaunch,
  request: CommandStart,
  records: Pick<ProcessRecords, "track">,
) {
  // Node's callbacks run what they hear here, in the turn they hear it.
  const run = yield* FiberSet.makeRuntime<never>();
  /** Its start's or its stop's deadline, one at a time. `finish` leaves it alone: it may
   * be what runs `finish`, and would stop itself. */
  const deadline = yield* FiberHandle.make<void>();
  const phase = yield* Ref.make<Phase>("starting");
  const started = yield* Deferred.make<number, CodedFailure>();
  const finished = yield* Deferred.make<void, EndFailure>();
  const outcome = yield* Deferred.make<CommandExit | CodedFailure>();
  const exited = yield* Deferred.make<void>();
  const delivered = { stdout: yield* Deferred.make<void>(), stderr: yield* Deferred.make<void>() };
  const reading = { stdout: yield* Semaphore.make(1), stderr: yield* Semaphore.make(1) };
  const writing = yield* Semaphore.make(1);
  const child: ChildProcess = gated
    ? spawn(
        GATE_SHELL,
        ["-c", GATE, "matter-command", programOf(launch, request) ?? request.file, ...request.args],
        {
          ...groupLeader,
          ...(request.options.cwd ? { cwd: request.options.cwd } : {}),
          env: programEnv(launch.env ?? process.env, request.options.env),
          stdio: ["pipe", "pipe", "pipe", "pipe"],
        },
      )
    : fork(launch.entry, {
        execPath: launch.node,
        execArgv: [],
        ...groupLeader,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        env: { ...(launch.env ?? process.env), ELECTRON_RUN_AS_NODE: "1" },
        serialization: "json",
      });
  /** The gate's control pipe, held open while the command may run. */
  const control = gated ? (child.stdio[3] as Writable | null) : null;
  control?.on("error", () => {});
  // These streams are byte pipes; their error is reported to a read/write,
  // never allowed to crash main as an unhandled EventEmitter error.
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on("error", () => {});
  // When a child exits, Node throws away what it printed that nobody is
  // reading (it resumes the pipe); listening keeps it for the quark, which
  // reads at its own pace.
  for (const stream of [child.stdout, child.stderr]) stream?.on("readable", () => {});
  child.once("exit", () => Deferred.doneUnsafe(exited, Effect.void));
  if (!child.pid) Deferred.doneUnsafe(exited, Effect.void);

  // Publishing the outcome lets the broker close this scope. Complete the
  // stop's signal in the same uninterruptible step, on failure too.
  const settle = (value: CommandExit | CodedFailure, end: Effect.Effect<void, EndFailure>) =>
    Effect.andThen(Deferred.succeed(outcome, value), Deferred.completeWith(finished, end)).pipe(
      Effect.uninterruptible,
    );

  /** Its end, once: its group goes even after the command exited, since
   * descendants may hold the pipes, and its record once nothing of it runs. */
  const finish = (value: CommandExit | CodedFailure): Effect.Effect<void> =>
    Effect.gen(function* () {
      const was = yield* Ref.get(phase);
      if (was === "ending" || was === "ended") return;
      yield* Ref.set(phase, "ending");
      if (was === "starting")
        yield* Deferred.fail(
          started,
          value instanceof Error
            ? (value as CodedFailure)
            : commandFailure("COMMAND_ENDED", "The command ended before it started."),
        );
      run(
        Effect.gen(function* () {
          const killed = yield* Effect.exit(
            Effect.all(
              [
                // Its group's end unverified fails coded; anything else is a bug.
                Effect.promise(() => ownership?.group.kill() ?? Promise.resolve()).pipe(
                  Effect.catchDefect((error) =>
                    isStopFailed(error) ? Effect.fail(error) : Effect.die(error),
                  ),
                ),
                Deferred.await(exited),
              ],
              { concurrency: "unbounded" },
            ),
          );
          // A record that can't be written still ends the command: it always settles.
          const forgot =
            killed._tag === "Success"
              ? yield* Effect.exit(
                  // A record that can't be written fails coded; anything else is a bug.
                  Effect.sync(() => ownership?.forget()).pipe(
                    Effect.catchDefect((error) =>
                      isCodedFailure(error) && error.code === "HOME_FILE_WRITE_FAILED"
                        ? Effect.fail(error as Coded<"HOME_FILE_WRITE_FAILED">)
                        : Effect.die(error),
                    ),
                  ),
                )
              : killed;
          yield* Ref.set(phase, "ended");
          // Its pipe's end has the gate's watcher end the group: after an
          // unverified end too, so one the kill missed still goes.
          control?.destroy();
          if (forgot._tag === "Failure") {
            const cause: Cause.Cause<EndFailure> = forgot.cause;
            const failure = Cause.findErrorOption(cause);
            // A bug in its kill or its drop: Matter's log has it, its end is a
            // defect, and how it ended says what its owner can act on.
            if (Option.isNone(failure)) {
              yield* Effect.logError("A command's end failed unexpectedly", cause);
              return yield* settle(
                commandFailure("COMMAND_NOT_ENDED", "Matter couldn't verify the command ended."),
                Effect.failCause(cause),
              );
            }
            return yield* settle(failure.value, Effect.fail(failure.value));
          }
          yield* settle(value, Effect.void);
        }),
      );
    });
  const timeout = (error: CodedFailure) =>
    run(FiberHandle.run(deadline, Effect.andThen(Effect.sleep(COMMAND_START_MS), finish(error))));
  const running = (pid: number) =>
    Effect.gen(function* () {
      yield* Ref.set(phase, "running");
      yield* FiberHandle.clear(deadline);
      yield* Deferred.succeed(started, pid);
    });
  timeout(commandFailure("COMMAND_START_TIMEOUT", "The command didn't start in time."));
  child.once("error", (error: NodeJS.ErrnoException) =>
    run(
      finish(
        // Started directly, the child is the program: the system's ENOENT says
        // it isn't there. Through the launcher, that would be the launcher.
        gated && error.code === "ENOENT"
          ? programMissing(error.message)
          : commandFailure(
              "COMMAND_START_FAILED",
              gated
                ? `The command couldn't start: ${error.message}`
                : `The command launcher couldn't start: ${error.message}`,
            ),
      ),
    ),
  );
  if (gated) {
    // Recorded by now (below, before any event): the gate lets it run.
    child.once("spawn", () =>
      run(
        Effect.gen(function* () {
          if ((yield* Ref.get(phase)) !== "starting") return;
          const opened = yield* Effect.callback<boolean>((resume) => {
            if (!control) return resume(Effect.succeed(false));
            control.write("go\n", (error?: Error | null) => resume(Effect.succeed(!error)));
          });
          if ((yield* Ref.get(phase)) !== "starting") return;
          if (!opened)
            return yield* finish(
              commandFailure("COMMAND_START_FAILED", "The command's gate couldn't be opened."),
            );
          // The gate becomes the command (`exec`): its process is the program's.
          yield* running(child.pid ?? 0);
        }),
      ),
    );
    child.once("exit", (code, signal) =>
      run(
        Effect.flatMap(Ref.get(phase), (now) =>
          finish(
            now === "stopping"
              ? { kind: "ended" }
              : signal
                ? { kind: "signalled", signal }
                : { kind: "exited", code: code ?? 1 },
          ),
        ),
      ),
    );
  } else {
    child.once("exit", (code, signal) =>
      run(
        finish(
          commandFailure("COMMAND_DIED", "The command launcher stopped unexpectedly.", {
            exitCode: code ?? -1,
            signal: signal ?? "",
          }),
        ),
      ),
    );
    child.on("message", (message: LauncherMessage) => run(launched(message)));
  }
  /** What its launcher says, on Windows. */
  const launched = (message: LauncherMessage) =>
    Effect.gen(function* () {
      const now = yield* Ref.get(phase);
      if (now === "ending" || now === "ended") return;
      switch (message.type) {
        case "ready": {
          const go: LauncherGo = {
            type: "go",
            file: request.file,
            args: request.args,
            options: request.options,
          };
          if (!(yield* send(go)))
            yield* finish(
              commandFailure("COMMAND_START_FAILED", "The launcher couldn't receive the command."),
            );
          return;
        }
        case "started":
          return yield* running(message.pid);
        case "exited":
          return yield* finish(now === "stopping" ? { kind: "ended" } : message.exit);
        case "failed":
          return yield* finish(
            message.missing
              ? programMissing(message.message)
              : commandFailure(
                  "COMMAND_START_FAILED",
                  `The command couldn't start: ${message.message}`,
                ),
          );
        default:
          message satisfies never;
      }
    });
  /** Sends the launcher `message`: true once it has it. */
  const send = (message: LauncherInput) =>
    Effect.callback<boolean>((resume) => {
      child.send(message, (error: Error | null) => resume(Effect.succeed(!error)));
    });
  // No event of it runs before this synchronous containment and recording.
  const contained = contain(child, records, "The launcher");
  const ownership = contained instanceof Error ? undefined : contained;
  if (contained instanceof Error)
    run(
      finish(
        commandFailure(
          "COMMAND_NOT_CONTAINED",
          `Matter couldn't contain and record the command: ${failureAccount(contained)}`,
        ),
      ),
    );

  const discardPipe = (pipe: Pipe) =>
    Effect.sync(() => child[pipe]?.destroy()).pipe(
      Effect.andThen(Deferred.succeed(delivered[pipe], undefined)),
      Effect.asVoid,
    );
  /** One step on its input, a write or its close, while it runs: one at a
   * time, in the order asked. */
  const toInput = (step: (stream: Writable, done: (error?: Error | null) => void) => void) =>
    Effect.flatMap(writing.takeIfAvailable(1), (free) =>
      Effect.gen(function* () {
        if (!free)
          return yield* Effect.fail(
            commandFailure("COMMAND_BUSY", "The command already has a write waiting."),
          );
        const stream = child.stdin;
        if (!stream || stream.destroyed || (yield* Ref.get(phase)) !== "running")
          return yield* Effect.fail(
            commandFailure("COMMAND_CLOSED", "The command's input is closed."),
          );
        yield* Effect.callback<void, CodedFailure>((resume) => {
          step(stream, (error) =>
            resume(
              error ? Effect.fail(commandFailure("COMMAND_IO_FAILED", error.message)) : Effect.void,
            ),
          );
        });
        return null;
      }).pipe(Effect.ensuring(free ? writing.release(1) : Effect.void)),
    );
  const command: OwnedCommand = {
    started: Deferred.await(started),
    outcome,
    ended: Deferred.await(finished),
    drained: Effect.asVoid(
      Effect.all([Deferred.await(delivered.stdout), Deferred.await(delivered.stderr)]),
    ),
    end: Effect.gen(function* () {
      const now = yield* Ref.get(phase);
      const stopping = commandFailure(
        "COMMAND_END_TIMEOUT",
        "The command didn't exit after being ended.",
      );
      // Without a launcher, main ends the group, and the command's exit ends it here.
      if (now === "running" && gated) {
        yield* Ref.set(phase, "stopping");
        timeout(stopping);
        run(Effect.ignore(Effect.tryPromise(() => ownership?.group.kill() ?? Promise.resolve())));
      }
      // A group's leader may exit before the members killed with it, so a
      // running command is ended by its launcher, which reaps it first: the
      // end answers once even its synchronous native work is over.
      else if (now === "running") {
        yield* Ref.set(phase, "stopping");
        timeout(stopping);
        run(
          Effect.flatMap(send({ type: "end" }), (told) =>
            told
              ? Effect.void
              : finish(
                  commandFailure(
                    "COMMAND_DIED",
                    "The command's launcher couldn't receive its end.",
                  ),
                ),
          ),
        );
      } else if (now !== "stopping") yield* finish({ kind: "ended" });
      child.stdin?.destroy();
      yield* discardPipe("stdout");
      yield* discardPipe("stderr");
      return yield* Deferred.await(finished);
    }),
    discardPipe,
    read: (pipe) =>
      Effect.flatMap(reading[pipe].takeIfAvailable(1), (free) => {
        if (!free)
          return Effect.fail(
            commandFailure("COMMAND_BUSY", "This output already has a read waiting."),
          );
        const stream = child[pipe];
        return (stream ? readChunk(stream) : Effect.succeed(null)).pipe(
          Effect.tap((chunk) =>
            chunk === null ? Deferred.succeed(delivered[pipe], undefined) : Effect.void,
          ),
          Effect.ensuring(reading[pipe].release(1)),
        );
      }),
    write: (data) => toInput((stream, done) => stream.write(Buffer.from(data, "base64"), done)),
    closeInput: toInput((stream, done) => stream.end(done)),
  };
  return command;
});

/** The next chunk of `stream`, up to `COMMAND_CHUNK_BYTES`, in base64; null
 * once it has ended. */
const readChunk = (stream: Readable): Effect.Effect<string | null, CodedFailure> =>
  Effect.callback<string | null, CodedFailure>((resume) => {
    const stop = () => {
      stream.off("readable", read);
      stream.off("end", end);
      stream.off("close", end);
      stream.off("error", failed);
    };
    const end = () => {
      stop();
      resume(Effect.succeed(null));
    };
    const failed = (error: Error) => {
      stop();
      resume(Effect.fail(commandFailure("COMMAND_IO_FAILED", error.message)));
    };
    const read = () => {
      const data: Buffer | null = stream.read(Math.min(COMMAND_CHUNK_BYTES, stream.readableLength));
      if (data) {
        stop();
        resume(Effect.succeed(data.toString("base64")));
      } else if (stream.readableEnded || stream.destroyed) end();
    };
    stream.on("readable", read);
    stream.once("end", end);
    stream.once("close", end);
    stream.once("error", failed);
    read();
    return Effect.sync(stop);
  });
