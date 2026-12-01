import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { startTime } from "../home/processes.ts";
import { ownProcess, ProcessLedger } from "../owned-process.ts";
import { groupOf } from "../process-group.ts";
import { homeShown } from "../program-path.ts";
// biome-ignore lint/correctness/noUnusedImports: the kit's declarations name runEngineCommand's failures by it (`tests/kit-declarations.ts`)
import type { Coded } from "../sdk/coded-error.ts";
import { endTree, type ProcessIdentity } from "./process-tree.ts";

/** A command of an engine's (its sign-in, its update) or its installer's,
 * running for as long as the scope it was started in: ending the scope ends
 * it and anything it started. Tests give a scripted one. */
export interface EngineCommand {
  /** Everything it prints, as it prints it, ending once it has ended. */
  readonly output: Stream.Stream<string>;
  /** Writes to its stdin, when that was left open: Claude's sign-in reads a
   * pasted code there. */
  readonly write: (text: string) => Effect.Effect<void>;
  /** Its exit code; null when it was ended by a signal or couldn't start. */
  readonly exited: Effect.Effect<number | null>;
}

export interface EngineCommandLaunch {
  /** The program, or `sh` with a script on `input`. */
  binary: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  /** What it reads on stdin, which then ends: "" for nothing, so a command
   * that asks a question reads its end rather than waiting. Without it stdin
   * stays open for `write`. */
  input?: string;
  /** Its process group, for main's one registry; `released` once it has ended. */
  owned(identity: ProcessIdentity): void;
  released(identities: ProcessIdentity[]): void;
}

/** Runs a command in a process group of its own, recorded like every process
 * Matter starts, so one left running is ended with Matter too. Its scope's
 * end asks it to stop, then forces it, descendants included. */
export const runEngineCommand = Effect.fn("EngineCommand.run")(function* (
  launch: EngineCommandLaunch,
) {
  const identity = yield* Ref.make<ProcessIdentity | undefined>(undefined);
  /** Whether it still runs under Matter: once it ended by itself, the
   * browser it may have opened is the person's and nothing is stopped. */
  const ours = yield* Ref.make(true);
  const ledger = ProcessLedger.of({
    track: (pid) =>
      Effect.gen(function* () {
        const started = yield* Effect.promise(() => startTime(pid));
        const found = started ? { pid, started } : undefined;
        yield* Ref.set(identity, found);
        if (found) launch.owned(found);
        return Effect.sync(() => {
          if (found) launch.released([found]);
        });
      }),
  });
  // Only its last line and a sign-in's link are read: a flood keeps its
  // latest reads of the pipes, the oldest going first.
  const said = yield* Effect.acquireRelease(
    Queue.sliding<string, Cause.Done>(KEPT_READS),
    Queue.shutdown,
  );
  const owned = yield* ownProcess((leader) => {
    const child = spawn(launch.binary, [...launch.args], {
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
      ...leader,
    });
    // Read from its start: Node throws away what a process printed unread
    // when it exits, as a short command does before its record is written.
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (text: string) => Queue.offerUnsafe(said, text));
    return child;
  }).pipe(Effect.provideService(ProcessLedger, ledger));
  const child = owned.child;
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      if (!(yield* Ref.getAndSet(ours, false))) return;
      const found = yield* Ref.get(identity);
      // Cancelling asks first and includes descendants that escaped the group.
      // Windows keeps them in the owner's job and ends it outright.
      if (found && process.platform !== "win32")
        yield* Effect.promise(() => endTree(groupOf(child), found, []));
      // A process Matter started and can't end is a bug, never the person's to fix.
      yield* Effect.orDie(owned.kill);
    }),
  );
  // A code pasted after the command closed its input fails to write, as does
  // a script it didn't read: it reports how it ended, and the agent process goes on.
  child.stdin.on("error", () => {});
  if (launch.input !== undefined) child.stdin.end(launch.input);
  const exited = owned.closed.pipe(
    Effect.map(({ code }) => code),
    Effect.catchTag("NotStarted", () => Effect.succeed(null)),
  );
  yield* exited.pipe(
    Effect.andThen(Ref.getAndSet(ours, false)),
    Effect.flatMap((running) => (running ? owned.release : Effect.void)),
    // Its pipes closed before it did: everything it printed is in the queue.
    // Ended last, so a reader that ends the scope once the output ends finds
    // it no longer Matter's to stop.
    Effect.andThen(Queue.end(said)),
    Effect.forkScoped,
  );
  return {
    output: Stream.fromQueue(said),
    write: (text) =>
      Effect.sync(() => {
        child.stdin.write(text);
      }),
    exited,
  } satisfies EngineCommand;
});

/** How many reads of a command's pipes are kept until its reader takes them:
 * a read is at most 64 KB, so about a megabyte, however much it prints. */
const KEPT_READS = 16;
/** What of a command's output is kept to find its last line. */
const KEPT_BYTES = 65_536;

/** `before` and the `text` a command printed next, cut from the front to
 * `KEPT_BYTES`: at a line's start, or in a line longer than all that is kept
 * after its first word, so no part of a token is read as a line. */
export function keptTail(before: string, text: string): string {
  const joined = before + text;
  const from = joined.length - KEPT_BYTES;
  if (from <= 0) return joined;
  const start = joined.indexOf("\n", from);
  return start >= 0 ? joined.slice(start + 1) : joined.slice(from).replace(/^[\w\-./+=]+/, "");
}

/** `launch` run to its end, its stdin `input` then closed: its exit code (null
 * when it was ended by a signal or couldn't start) and its last line
 * (`lastLine`), each new last line told to `heard` as it prints. Ending the
 * scope ends it. */
export const commandToEnd = Effect.fn("EngineCommand.toEnd")(function* (
  launch: EngineCommandLaunch & { readonly input: string },
  heard: (line: string) => Effect.Effect<void>,
) {
  const command = yield* runEngineCommand(launch);
  const kept = yield* Ref.make({ printed: "", last: undefined as string | undefined });
  // Its output ends once it has ended, read to its last word.
  yield* command.output.pipe(
    Stream.runForEach((text) =>
      Effect.gen(function* () {
        const before = yield* Ref.get(kept);
        const printed = keptTail(before.printed, text);
        const last = lastLine(printed);
        yield* Ref.set(kept, { printed, last });
        if (last && last !== before.last) yield* heard(last);
      }),
    ),
  );
  const code = yield* command.exited;
  const { last } = yield* Ref.get(kept);
  return { code, ...(last ? { last } : {}) };
});

/** The sign-in page an engine printed, in case the browser didn't open: the
 * only thing Matter reads from a sign-in's output. */
export function signInUrl(output: string): string | undefined {
  return /https:\/\/[^\s"'<>]+/.exec(output)?.[0].replace(/[.,;:!?)\]]+$/, "");
}

/** What a command last said, for a row or Matter's log: its last line,
 * without terminal colours, with the person's `home` folder as `~`
 * (`homeShown`), and with every link and every run that could be a
 * token or a code (20 or more letters, digits or `-_./+=` together) cut to
 * `…`, at most 200 characters. A heuristic, because engines say why they
 * failed only in words. A progress line redrawn with a carriage return
 * counts as lines of its own. */
export function lastLine(output: string, home?: string): string | undefined {
  const line = stripVTControlCharacters(output)
    .split(/[\r\n]+/)
    .map((text) => text.trim())
    .filter(Boolean)
    .at(-1);
  if (!line) return undefined;
  const safe = homeShown(line, home)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, "…")
    .replace(/[\w\-./+=]{20,}/g, "…");
  return safe.length > 200 ? `${safe.slice(0, 199)}…` : safe;
}
