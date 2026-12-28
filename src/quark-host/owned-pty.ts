import { type ChildProcess, fork } from "node:child_process";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { ProcessRecords } from "../home/processes.ts";
import { isStopFailed } from "../owned-process.ts";
import { endSession, groupLeader, type ProcessGroup } from "../process-group.ts";
import { type Coded, type CodedFailure, isCodedFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { COMMAND_CHUNK_BYTES } from "./command-chunk.ts";
import type { CommandExit } from "./command-protocol.ts";
import {
  COMMAND_START_MS,
  commandFailure,
  PTY_HANGUP_MS,
  type PtyHostInput,
  type PtyHostMessage,
  type PtyStart,
} from "./command-protocol.ts";
import { type CommandLaunch, contain, type EndFailure } from "./owned-command.ts";

/** How much of what the helper printed a failure keeps: Electron's own
 * diagnostics, never the program's, which goes to the PTY. */
const DIAGNOSTICS_MAX = 2_000;

/** What a running PTY owns: its helper's group (on Windows a Job, which holds
 * the program too) and, on macOS and Linux, the session its program leads. */
interface Owned {
  helper: { group: ProcessGroup; forget(): void };
  session?: { leader: number; forget(): void };
}
type Phase =
  /** Its helper couldn't be contained or recorded: it ends before anything else. */
  | { kind: "containing" }
  /** The helper starts; it has been told nothing. */
  | { kind: "starting"; owned: Owned }
  /** The helper places the program, which waits for its session's record. */
  | { kind: "placing"; owned: Owned }
  /** As placing, with a stop to make once the session is recorded. */
  | { kind: "placing-stop"; owned: Owned }
  | { kind: "running"; owned: Owned }
  /** The terminal hung up; what is left ends at its hangup deadline. */
  | { kind: "stopping"; owned: Owned }
  | { kind: "ending" }
  | { kind: "ended" };
/** Output not yet read; `closed` once no more comes (the helper is gone),
 * `done` once the quark has read it all or let it go. */
type Output = { kind: "open" | "closed"; chunks: readonly Buffer[] } | { kind: "done" };

/** Main's one owner of a PTY: its helper's group and the program's session,
 * both recorded, and the output the helper sent ahead of the quark's reads,
 * at most `PTY_OUTPUT_WINDOW` and one chunk. */
export interface OwnedPty {
  /** Settles once its program runs, or fails with why it never did. */
  readonly started: Effect.Effect<void, CodedFailure>;
  /** How it ended, once its helper's group and its program's session are
   * gone and their records dropped: its exit, or why it never ran or
   * couldn't be ended. */
  readonly outcome: Deferred.Deferred<CommandExit | CodedFailure>;
  /** Done once its output is read to the end, or let go. */
  readonly drained: Effect.Effect<void>;
  /** Ends it, and settles once it has: on macOS and Linux the terminal hangs
   * up first, as when a person closes a terminal's window, so a shell saves
   * its history; what is left after `PTY_HANGUP_MS` is ended. Unread output
   * goes. */
  readonly end: Effect.Effect<void, EndFailure>;
  /** Lets the rest of its output go, so it never holds the program back. */
  readonly discard: Effect.Effect<void>;
  /** The next of its output, up to a chunk, in base64; null once it has all been read. */
  readonly read: Effect.Effect<string | null, CodedFailure>;
  /** Settles once the PTY has taken `data`. The one bound on input: a PTY
   * takes one write at a time (PTY_BUSY otherwise), so input a program
   * doesn't read waits in its writer, never here or in the helper. */
  readonly write: (data: string) => Effect.Effect<null, CodedFailure>;
  readonly resize: (size: PtyStart["size"]) => Effect.Effect<null, CodedFailure>;
}

/** Starts `request`'s PTY for the scope it is asked in, which must outlast
 * it: the scope's end doesn't end it (`end` does). */
export const startPty = Effect.fnUntraced(function* (
  launch: CommandLaunch,
  request: PtyStart,
  records: Pick<ProcessRecords, "track">,
) {
  // Node's callbacks run what they hear here, in the turn they hear it.
  const run = yield* FiberSet.makeRuntime<never>();
  /** Its start's or its hangup's deadline, one at a time. `finish` leaves it alone: it may
   * be what runs `finish`, and would stop itself. */
  const deadline = yield* FiberHandle.make<void>();
  const started = yield* Deferred.make<void, CodedFailure>();
  const finished = yield* Deferred.make<void, EndFailure>();
  const outcome = yield* Deferred.make<CommandExit | CodedFailure>();
  const drained = yield* Deferred.make<void>();
  const exited = yield* Deferred.make<void>();
  const output = yield* Ref.make<Output>({ kind: "open", chunks: [] });
  /** The quark's read that waits for output, one at a time. */
  const reading = yield* Ref.make<Deferred.Deferred<string | null> | undefined>(undefined);
  /** Hears whether the PTY took the write on its way: one at a time. */
  const written = yield* Ref.make<Deferred.Deferred<boolean> | undefined>(undefined);
  const diagnostics = yield* Ref.make("");
  const child: ChildProcess = fork(launch.entry, {
    execPath: launch.node,
    execArgv: [],
    ...groupLeader,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { ...(launch.env ?? process.env), ELECTRON_RUN_AS_NODE: "1" },
    serialization: "json",
  });
  child.stderr?.on("data", (data: Buffer) =>
    run(Ref.update(diagnostics, (now) => (now + data.toString()).slice(-DIAGNOSTICS_MAX))),
  );
  child.stderr?.on("error", () => {});
  child.once("exit", () => Deferred.doneUnsafe(exited, Effect.void));
  if (!child.pid) Deferred.doneUnsafe(exited, Effect.void);
  // No event of it runs before this synchronous containment and recording.
  const contained = contain(child, records, "The PTY's helper");
  const phase = yield* Ref.make<Phase>(
    contained instanceof Error
      ? { kind: "containing" }
      : { kind: "starting", owned: { helper: contained } },
  );

  /** Sends the helper `message`: true once it has it, false if it can't. */
  const tell = (message: PtyHostInput) =>
    Effect.callback<boolean>((resume) => {
      if (!child.connected) return resume(Effect.succeed(false));
      try {
        child.send(message, (error: Error | null) => resume(Effect.succeed(!error)));
      } catch {
        resume(Effect.succeed(false));
      }
    });

  /** Hands a waiting read what there is, and the helper as much room. */
  const pass = Effect.gen(function* () {
    const reader = yield* Ref.get(reading);
    const now = yield* Ref.get(output);
    if (!reader) return;
    if (now.kind === "done" || now.chunks.length === 0) {
      if (now.kind === "open") return;
      yield* Ref.set(reading, undefined);
      yield* Ref.set(output, { kind: "done" });
      yield* Deferred.succeed(drained, undefined);
      yield* Deferred.succeed(reader, null);
      return;
    }
    const taken: Buffer[] = [];
    const left = [...now.chunks];
    let size = 0;
    while (left.length && size < COMMAND_CHUNK_BYTES) {
      const chunk = left[0] as Buffer;
      const part = chunk.subarray(0, COMMAND_CHUNK_BYTES - size);
      taken.push(part);
      size += part.length;
      if (part.length === chunk.length) left.shift();
      else left[0] = chunk.subarray(part.length);
    }
    yield* Ref.set(output, { kind: now.kind, chunks: left });
    yield* Ref.set(reading, undefined);
    if (now.kind === "open") run(tell({ type: "ack", bytes: size }));
    yield* Deferred.succeed(reader, Buffer.concat(taken).toString("base64"));
  });
  const closeOutput = Effect.andThen(
    Ref.update(
      output,
      (now): Output => (now.kind === "open" ? { kind: "closed", chunks: now.chunks } : now),
    ),
    pass,
  );
  const discard = Effect.gen(function* () {
    const now = yield* Ref.get(output);
    if (now.kind === "done") return;
    const held = now.chunks.reduce((total, chunk) => total + chunk.length, 0);
    if (held && now.kind === "open") run(tell({ type: "ack", bytes: held }));
    yield* Ref.set(output, { kind: "done" });
    const reader = yield* Ref.getAndSet(reading, undefined);
    if (reader) yield* Deferred.succeed(reader, null);
    yield* Deferred.succeed(drained, undefined);
  });

  /** Its end, once: its helper's group and, on macOS and Linux, its
   * program's session, which outlives the helper, then their records. */
  const finish = (value: CommandExit | CodedFailure): Effect.Effect<void> =>
    Effect.gen(function* () {
      const was = yield* Ref.get(phase);
      if (was.kind === "ending" || was.kind === "ended") return;
      yield* Ref.set(phase, { kind: "ending" });
      const waiting = yield* Ref.getAndSet(written, undefined);
      if (waiting) yield* Deferred.succeed(waiting, false);
      const { helper, session } = "owned" in was ? was.owned : {};
      if (was.kind !== "running" && was.kind !== "stopping")
        yield* Deferred.fail(
          started,
          value instanceof Error
            ? (value as CodedFailure)
            : commandFailure("COMMAND_ENDED", "The PTY ended before it started."),
        );
      run(
        Effect.gen(function* () {
          const killed = yield* Effect.exit(
            Effect.all(
              [
                // An end unverified fails coded; anything else is a bug.
                Effect.promise(() => helper?.group.kill() ?? Promise.resolve()).pipe(
                  Effect.catchDefect((error) =>
                    isStopFailed(error) ? Effect.fail(error) : Effect.die(error),
                  ),
                ),
                Effect.promise(() =>
                  session ? endSession(session.leader) : Promise.resolve(),
                ).pipe(
                  Effect.catchDefect((error) =>
                    isStopFailed(error) ? Effect.fail(error) : Effect.die(error),
                  ),
                ),
                Deferred.await(exited),
              ],
              { concurrency: "unbounded" },
            ),
          );
          yield* closeOutput;
          if (killed._tag === "Success") yield* Ref.set(phase, { kind: "ended" });
          // A record that can't be written still ends the PTY: it always settles.
          const forgot =
            killed._tag === "Success"
              ? yield* Effect.exit(
                  // A record that can't be written fails coded; anything else is a bug.
                  Effect.sync(() => {
                    session?.forget();
                    helper?.forget();
                  }).pipe(
                    Effect.catchDefect((error) =>
                      isCodedFailure(error) && error.code === "HOME_FILE_WRITE_FAILED"
                        ? Effect.fail(error as Coded<"HOME_FILE_WRITE_FAILED">)
                        : Effect.die(error),
                    ),
                  ),
                )
              : killed;
          if (forgot._tag === "Failure") {
            const cause: Cause.Cause<EndFailure> = forgot.cause;
            const failure = Cause.findErrorOption(cause);
            // A bug in its ends or its drop: Matter's log has it, its end is a
            // defect, and how it ended says what its owner can act on.
            if (Option.isNone(failure)) {
              yield* Effect.logError("A terminal's end failed unexpectedly", cause);
              yield* Deferred.succeed(
                outcome,
                commandFailure("COMMAND_NOT_ENDED", "Matter couldn't verify the terminal ended."),
              );
              return yield* Deferred.failCause(finished, cause);
            }
            yield* Deferred.succeed(outcome, failure.value);
            return yield* Deferred.fail(finished, failure.value);
          }
          yield* Deferred.succeed(outcome, value);
          yield* Deferred.succeed(finished, undefined);
        }),
      );
    });

  /** What its helper says. */
  const heard = (message: PtyHostMessage) =>
    Effect.gen(function* () {
      const now = yield* Ref.get(phase);
      if (now.kind === "ending" || now.kind === "ended") return;
      switch (message.type) {
        case "ready": {
          if (now.kind !== "starting") return;
          yield* Ref.set(phase, { kind: "placing", owned: now.owned });
          const told = yield* tell({
            type: "go",
            file: request.file,
            args: [...request.args],
            options: request.options,
            size: request.size,
          });
          if (!told)
            yield* finish(
              commandFailure("PTY_START_FAILED", "The PTY's helper couldn't receive the program."),
            );
          return;
        }
        case "started": {
          if (now.kind !== "placing" && now.kind !== "placing-stop") return;
          const owned = { ...now.owned };
          if (process.platform !== "win32") {
            // The program waits in the helper's gate until its session is
            // recorded: one that can't be never runs.
            const recorded = yield* Effect.exit(
              Effect.try(() => records.track(message.pid, "session")),
            );
            if (recorded._tag === "Failure") {
              const squashed = Cause.squash(recorded.cause);
              return yield* finish(
                commandFailure(
                  "COMMAND_NOT_CONTAINED",
                  `Matter couldn't record the PTY's program: ${failureAccount(squashed)}`,
                ),
              );
            }
            owned.session = { leader: message.pid, forget: recorded.value };
          }
          // A stop asked while it started, recording included, ends it here,
          // its program never let run.
          if ((yield* Ref.get(phase)).kind === "placing-stop") {
            yield* Ref.set(phase, { kind: "placing-stop", owned });
            return yield* finish({ kind: "ended" });
          }
          yield* Ref.set(phase, { kind: "running", owned });
          yield* FiberHandle.clear(deadline);
          yield* Deferred.succeed(started, undefined);
          if (process.platform !== "win32" && !(yield* tell({ type: "release" })))
            yield* finish(
              commandFailure("PTY_START_FAILED", "The PTY's helper couldn't start the program."),
            );
          return;
        }
        case "output": {
          const held = yield* Ref.get(output);
          if (held.kind !== "open") {
            run(tell({ type: "ack", bytes: Buffer.byteLength(message.data, "base64") }));
            return;
          }
          yield* Ref.set(output, {
            kind: "open",
            chunks: [...held.chunks, Buffer.from(message.data, "base64")],
          });
          return yield* pass;
        }
        case "written": {
          const waiting = yield* Ref.getAndSet(written, undefined);
          if (waiting) yield* Deferred.succeed(waiting, message.ok);
          return;
        }
        case "exited":
          return yield* finish(now.kind === "stopping" ? { kind: "ended" } : message.exit);
        case "failed":
          return yield* finish(commandFailure(message.code, message.message));
        default:
          message satisfies never;
      }
    });

  child.once("error", (error) =>
    run(finish(commandFailure("PTY_DIED", `The PTY's helper couldn't start: ${error.message}`))),
  );
  child.once("exit", (code, signal) =>
    run(
      Effect.flatMap(Ref.get(diagnostics), (printed) =>
        finish(
          commandFailure("PTY_DIED", "The PTY's helper stopped unexpectedly.", {
            exitCode: code ?? -1,
            signal: signal ?? "",
            diagnostics: printed,
          }),
        ),
      ),
    ),
  );
  child.on("message", (message: PtyHostMessage) => run(heard(message)));
  if (contained instanceof Error)
    run(
      finish(
        commandFailure(
          "COMMAND_NOT_CONTAINED",
          `Matter couldn't contain and record the PTY: ${failureAccount(contained)}`,
        ),
      ),
    );
  else
    run(
      FiberHandle.run(
        deadline,
        Effect.andThen(
          Effect.sleep(COMMAND_START_MS),
          finish(commandFailure("COMMAND_START_TIMEOUT", "The PTY didn't start in time.")),
        ),
      ),
    );

  const pty: OwnedPty = {
    started: Deferred.await(started),
    outcome,
    drained: Deferred.await(drained),
    end: Effect.gen(function* () {
      yield* discard;
      const now = yield* Ref.get(phase);
      // The helper may have the program in place already: the stop waits for its session.
      if (now.kind === "placing") yield* Ref.set(phase, { kind: "placing-stop", owned: now.owned });
      else if (now.kind === "running" && process.platform !== "win32") {
        yield* Ref.set(phase, { kind: "stopping", owned: now.owned });
        yield* FiberHandle.run(
          deadline,
          Effect.andThen(Effect.sleep(PTY_HANGUP_MS), finish({ kind: "ended" })),
        );
        run(
          Effect.flatMap(tell({ type: "hangup" }), (told) =>
            told ? Effect.void : finish({ kind: "ended" }),
          ),
        );
      } else if (now.kind === "starting" || now.kind === "running")
        yield* finish({ kind: "ended" });
      return yield* Deferred.await(finished);
    }),
    discard,
    read: Effect.gen(function* () {
      if (yield* Ref.get(reading))
        return yield* Effect.fail(commandFailure("PTY_BUSY", "A read already waits."));
      const reader = yield* Deferred.make<string | null>();
      yield* Ref.set(reading, reader);
      yield* pass;
      return yield* Deferred.await(reader);
    }),
    write: (data) =>
      Effect.gen(function* () {
        if (yield* Ref.get(written))
          return yield* Effect.fail(
            commandFailure("PTY_BUSY", "The PTY already has a write waiting."),
          );
        if ((yield* Ref.get(phase)).kind !== "running")
          return yield* Effect.fail(commandFailure("PTY_CLOSED", "The PTY's input is closed."));
        const taken = yield* Deferred.make<boolean>();
        yield* Ref.set(written, taken);
        if (!(yield* tell({ type: "input", data }))) yield* Deferred.succeed(taken, false);
        if (!(yield* Deferred.await(taken)))
          return yield* Effect.fail(commandFailure("PTY_CLOSED", "The PTY's input is closed."));
        return null;
      }),
    resize: (size) =>
      Effect.gen(function* () {
        if (
          (yield* Ref.get(phase)).kind !== "running" ||
          !(yield* tell({ type: "resize", ...size }))
        )
          return yield* Effect.fail(commandFailure("PTY_CLOSED", "The PTY has ended."));
        return null;
      }),
  };
  return pty;
});
