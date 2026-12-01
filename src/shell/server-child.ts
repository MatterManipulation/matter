// The server's program as the shell holds it: forked at the shell's first
// moment, its one answer, its exit, the last of what it wrote to stderr, and
// its end. It is in no ledger: `processes.json` is the server's own, and the
// shell holds its handle.
import { type ChildProcess, fork } from "node:child_process";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { DoorReach, ServerSaid, ServerStart } from "../contract/server.ts";
import { compileCacheOf } from "../home/home-path.ts";
import { groupLeader, groupOf, type ProcessGroup } from "../process-group.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureError } from "../sdk/errors.ts";
import { problemAccount, problemOf } from "../sdk/problems.ts";
import { refusalBox } from "./refusal.ts";

/** How much of what the server last wrote to stderr the shell keeps, for the
 * log when it ends without saying why, as a fatal error in V8 does. */
const STDERR_KEPT = 4_000;

/** The server's process ended before Matter's window opened: `how`, and what
 * it last wrote to stderr (`report`), which goes to the log and never to the
 * box. */
export class ServerStopped extends matterFailure<ServerStopped>()("SERVER_STOPPED", {
  fields: { how: Schema.String, report: Schema.String },
  message: "Matter's server stopped as Matter started.",
  guidance: ({ how }) =>
    `It ${how}. Open Matter again. If it stops again, Matter's log has what it wrote.`,
}) {}

/** How the server's process ended. */
export interface ServerEnd {
  /** As the end of a sentence about it: "exited with code 1". */
  readonly how: string;
  /** It exited 0, which it does only once its stop settled in order: nothing
   * it started still runs. */
  readonly inOrder: boolean;
  /** The last of what it wrote to stderr. */
  readonly printed: string;
}

/** The server's process, from the shell's side. */
export interface ServerChild {
  /** Resolves if the server reports it is restoring a home from a failed
   * migration's snapshot, before it listens or fails. */
  readonly restoring: Effect.Effect<void>;
  /** Where the shell reaches it once it listens. Fails with why it couldn't
   * start: its own coded words, or `ServerStopped` when it ended first. */
  readonly listening: Effect.Effect<DoorReach, Error>;
  /** How it ended, once it has. */
  readonly exited: Effect.Effect<ServerEnd>;
  /** Asks it to stop: its channel closes, its one signal to stop in order.
   * Answers once it exited, with no clock of the shell's. */
  readonly stop: Effect.Effect<ServerEnd>;
  /** Ends its group, and answers once nothing in it can still run. */
  readonly kill: Effect.Effect<void>;
}

/** How a process ended, from its exit's code and signal. */
const ending = (code: number | null, signal: NodeJS.Signals | null) =>
  signal ? `was ended by ${signal}` : `exited with code ${code}`;

/**
 * Forks the server's program (`entry`, built `server-process.mjs`) on `node`,
 * the app's own binary as Node, its start values its one argument: a group of
 * its own, Node's channel, its stdout the shell's own and its stderr passed on
 * as it comes, the last of it kept. It answers once on the channel, and an
 * exit before that answer is the start's failure.
 */
export function forkServer(program: {
  readonly entry: string;
  readonly node: string;
  readonly values: ServerStart;
}): ServerChild {
  const restoring = Deferred.makeUnsafe<void>();
  const answer = Deferred.makeUnsafe<DoorReach, Error>();
  const ended = Deferred.makeUnsafe<ServerEnd>();
  let printed = "";
  let group: ProcessGroup = { kill: async () => {}, release() {} };
  let child: ChildProcess | undefined;
  const end = (how: string, inOrder: boolean) => {
    const report = printed.trim();
    // Taken only if it hadn't answered: its words, when it said them, win.
    Deferred.doneUnsafe(answer, Effect.fail(new ServerStopped({ how, report })));
    Deferred.doneUnsafe(ended, Effect.succeed({ how, inOrder, printed: report }));
  };
  try {
    child = fork(program.entry, [JSON.stringify(program.values)], {
      execPath: program.node,
      execArgv: [],
      ...groupLeader,
      stdio: ["ignore", "inherit", "pipe", "ipc"],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_COMPILE_CACHE: compileCacheOf(program.values.home),
      },
      serialization: "json",
    });
    // Listening first: a fork that fails reports it as an event.
    const started = child;
    started.stderr?.setEncoding("utf8").on("data", (text: string) => {
      printed = (printed + text).slice(-STDERR_KEPT);
      process.stderr.write(text);
    });
    started.on("message", (said: ServerSaid) => {
      if (said.type === "restoring") {
        Deferred.doneUnsafe(restoring, Effect.void);
        return;
      }
      Deferred.doneUnsafe(
        answer,
        said.type === "listening"
          ? Effect.succeed({
              port: said.port,
              deskTicket: said.deskTicket,
              secret: Redacted.make(said.secret),
              loopback: Redacted.make(said.loopback),
            })
          : Effect.fail(
              failureError({
                ...said.problem,
                ...(said.problem.report ? { detail: { report: said.problem.report } } : {}),
              }),
            ),
      );
    });
    // A child that never started reports it here, and that is its end.
    started.on("error", (error) => {
      if (started.pid === undefined) end(`couldn't be started: ${error.message}`, false);
    });
    started.once("exit", (code, signal) => end(ending(code, signal), code === 0));
    // On Windows the group is a job it is put in now; one Windows refuses
    // ends it, and that refusal is the start's failure.
    group = groupOf(started);
  } catch (error) {
    Deferred.doneUnsafe(answer, Effect.fail(error as Error));
    if (child?.pid === undefined)
      end(`couldn't be started: ${problemAccount(problemOf(error))}`, false);
  }
  return {
    restoring: Deferred.await(restoring),
    listening: Deferred.await(answer),
    exited: Deferred.await(ended),
    stop: Effect.suspend(() => {
      if (child?.connected) child.disconnect();
      return Deferred.await(ended);
    }),
    kill: Effect.promise(() => group.kill()),
  };
}

/** What the shell does when the server stops once it listened. */
export interface StoppedWorkingEffects {
  /** Marks this start of a version still being tried a failed try: after
   * its good start, nothing. */
  readonly failed: () => void;
  readonly log: (line: string, detail?: string) => void;
  /** Hides Matter's windows. */
  readonly hide: () => void;
  /** Asks the person, in a box, whether to open Matter again or quit. */
  readonly ask: () => Promise<"reopen" | "quit">;
  readonly relaunch: () => void;
  readonly quit: () => void;
}

/**
 * The server's process ended while Matter's window shows and no quit began.
 * Before the good start that is a failed try of the version it runs, counted
 * first, so the quit that follows, the person's or the box's, never takes it
 * back; after it, a version that started well is never marked bad, and the
 * count does nothing. Then the window goes, and the person reopens Matter or
 * quits it.
 */
export const stoppedWorking = (end: ServerEnd, effects: StoppedWorkingEffects): Promise<void> => {
  effects.failed();
  effects.log(`Matter's server stopped: it ${end.how}`, end.printed || undefined);
  effects.hide();
  return effects.ask().then((answer) => {
    if (answer === "reopen") effects.relaunch();
    effects.quit();
  });
};

/** What the shell does about a start that failed. */
export interface FailedStartEffects {
  /** Marks this start of a version still being tried a failed try. */
  readonly failed: () => void;
  readonly log: (line: string, detail?: string) => void;
  /** Says it in a box, answered once the person closes it. When `getMatter`
   * is given (as for a failed restore), the box offers Get Matter beside Quit. */
  readonly tell: (title: string, message: string, getMatter?: string) => Promise<void>;
  readonly quit: () => void;
  /** Whether a quit is under way already: answering the box then asks none of
   * its own, which the quit's owner would take as forcing it. */
  readonly quitting: () => boolean;
  /** The version this start tries, while the loader still tries it: once its
   * failed start ends, the loader opens Matter again by itself, on it once
   * more or on the version before (`startWatch`). */
  readonly trying?: string;
}

/** What the box of a failed try says happens next, true of either try: the
 * loader opens Matter again, on the update once more or on the version before. */
const triedAgain = (version: string) =>
  `This is Matter ${version}, an update, and it didn't start. Matter opens again by itself when you close this.`;

/**
 * A start that failed, the server's or the shell's own: said to the person
 * in one box, its message and guidance (for a try of an update, that Matter
 * opens again by itself instead), what it wrote to stderr in Matter's log
 * alone; a failed try of the version it runs, unless the home was another
 * Matter's (`HOME_IN_USE`, `src/home/home-lock.ts`), which says nothing of
 * this version; then Matter quits.
 */
export function failedStart(error: unknown, effects: FailedStartEffects): void {
  const problem = problemOf(error);
  if (problem.code !== "HOME_IN_USE") effects.failed();
  // The box is the person's, without the code; Matter's log keeps it.
  effects.log(
    `Matter couldn't start${problem.code ? ` (${problem.code})` : ""}: ${problemAccount(problem)}`,
    error instanceof Error ? error.stack : undefined,
  );
  const box = refusalBox("Matter couldn't start", problem);
  // A try of an update opens Matter again by itself, whatever the problem
  // says to do; a home another Matter holds spends no try and opens nothing.
  const detail =
    effects.trying !== undefined && problem.code !== "HOME_IN_USE"
      ? `${problem.message}\n\n${triedAgain(effects.trying)}`
      : box.options.detail;
  void effects.tell("Matter couldn't start", detail, box.getMatter).finally(() => {
    if (!effects.quitting()) effects.quit();
  });
}
