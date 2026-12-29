import { dirname, join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";
import type { ProcessRecords } from "../home/processes.ts";
import { isStopFailed } from "../owned-process.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import { failureOf, type WireFailure } from "../sdk/errors.ts";
import { failureAccount } from "../sdk/problems.ts";
import {
  COMMAND_LIMIT,
  type CommandExit,
  type CommandRequest,
  commandFailure,
  PTY_LIMIT,
  type PtyStart,
} from "./command-protocol.ts";
import {
  type CommandLaunch,
  type EndFailure,
  type OwnedCommand,
  startCommand,
  startProblem,
} from "./owned-command.ts";
import { type OwnedPty, startPty } from "./owned-pty.ts";

/** A command or PTY the broker holds, in a scope of its own, until it has
 * ended, the quark has read or let go all of its output, and its end was
 * asked for (`exited`). */
/** How many ended commands' results a broker keeps for a later `stop`. */
const ENDED_KEPT = 1_000;

interface Held<O> {
  readonly owned: O;
  readonly scope: Scope.Closeable;
  readonly ended: Effect.Effect<void, EndFailure>;
  /** Done once the quark has asked how it ended. */
  readonly waited: Deferred.Deferred<void>;
}

/** Main owns this quark process's commands and PTYs until what they ran has
 * exited, for the scope the broker is made in. */
export interface CommandBroker {
  /** One request of the quark's: its answer, or why it was refused. */
  readonly receive: (request: CommandRequest) => Effect.Effect<string | null, CodedFailure>;
  /** How the command `id` ended, once it has. */
  readonly exited: (id: string) => Effect.Effect<CommandExit, CodedFailure>;
  /** Ends every command and PTY, once; nothing starts after. */
  readonly close: Effect.Effect<void, CodedFailure>;
}

export const makeCommandBroker = Effect.fnUntraced(function* (
  launch: CommandLaunch,
  records: Pick<ProcessRecords, "track">,
  failed: (error: WireFailure) => Effect.Effect<void>,
) {
  // Its commands live in a scope of its own, forked before the finalizer below
  // is added to the owner's: that one runs first, and ends them while the
  // fibers that carry out an end still live here.
  const scope = yield* Scope.fork(yield* Effect.scope);
  const run = yield* FiberSet.makeRuntime<never>().pipe(Scope.provide(scope));
  const commands = new Map<string, Held<OwnedCommand>>();
  const ptys = new Map<string, Held<OwnedPty>>();
  // A handle can still stop after its streams and process scope are released:
  // the settled end result of the latest `ENDED_KEPT` is kept, so a quark that
  // starts commands all day holds a bounded few. An older one's stop is told
  // its ID isn't known, which fails rather than claims an end.
  const ended = new Map<string, Effect.Effect<void, CodedFailure>>();
  let closing: Deferred.Deferred<void, CodedFailure> | undefined;
  const endOf = (end: Effect.Effect<void, EndFailure>) =>
    end.pipe(
      Effect.mapError((error) =>
        isStopFailed(error)
          ? commandFailure(
              "COMMAND_NOT_ENDED",
              `Matter couldn't verify the command ended: ${failureAccount(error)}`,
            )
          : error,
      ),
    );

  const remember = (id: string, result: Effect.Effect<void, CodedFailure>) => {
    ended.set(id, result);
    if (ended.size > ENDED_KEPT)
      for (const oldest of ended.keys()) {
        ended.delete(oldest);
        break;
      }
  };

  /** Lets `id` go once it has ended, drained and been waited for, if it is
   * still the one held under that ID. */
  const forget = <O>(held: Map<string, Held<O>>, id: string, entry: Held<O>) =>
    Effect.gen(function* () {
      if (held.get(id) !== entry) return;
      const result = yield* Effect.exit(endOf(entry.ended));
      if (held.get(id) !== entry) return;
      remember(id, result);
      held.delete(id);
      yield* Scope.close(entry.scope, Exit.void);
    });

  /** Holds `owned` under `id` from its start, and lets it go when it is done. */
  const hold = <
    O extends {
      outcome: Deferred.Deferred<CommandExit | CodedFailure>;
      drained: Effect.Effect<void>;
    },
  >(
    held: Map<string, Held<O>>,
    id: string,
    start: Effect.Effect<O, never, Scope.Scope>,
    ended: (owned: O) => Effect.Effect<void, EndFailure>,
    report: (outcome: CommandExit | CodedFailure) => Effect.Effect<void>,
  ) =>
    // Started and watched as one: nothing ends this between the two.
    Effect.uninterruptible(
      Effect.gen(function* () {
        const own = yield* Scope.fork(scope);
        const owned = yield* Scope.provide(start, own);
        const entry: Held<O> = {
          owned,
          scope: own,
          ended: ended(owned),
          waited: yield* Deferred.make<void>(),
        };
        held.set(id, entry);
        run(Effect.flatMap(Deferred.await(owned.outcome), report));
        run(
          Effect.all([
            Deferred.await(owned.outcome),
            owned.drained,
            Deferred.await(entry.waited),
          ]).pipe(Effect.andThen(forget(held, id, entry))),
        );
        return entry;
      }),
    );

  /** A command's end the quark's log keeps: a failure of Matter's, or a
   * death by a signal Matter didn't send. A non-zero exit is the command's
   * answer, the quark's to read. */
  const reported = (command: string) => (outcome: CommandExit | CodedFailure) => {
    if (outcome instanceof Error) return failed(failureOf(outcome));
    if (outcome.kind === "signalled")
      return failed(
        failureOf(
          commandFailure("COMMAND_EXITED", `Command ${command} ended: ${JSON.stringify(outcome)}`),
        ),
      );
    return Effect.void;
  };

  const startOne = (request: Extract<CommandRequest, { action: "start" }>) =>
    Effect.gen(function* () {
      if (commands.has(request.command) || ptys.has(request.command) || ended.has(request.command))
        return yield* Effect.fail(
          commandFailure("COMMAND_INVALID_REQUEST", "The command ID is already in use."),
        );
      const problem = startProblem(launch, request);
      if (problem) return yield* Effect.fail(commandFailure(problem.reason, problem.message));
      if (commands.size >= COMMAND_LIMIT)
        return yield* Effect.fail(
          commandFailure(
            "COMMAND_BUSY",
            "The quark has too many commands or unread output streams.",
          ),
        );
      const entry = yield* hold(
        commands,
        request.command,
        startCommand(launch, request, records),
        (owned) => owned.ended,
        reported(request.command),
      );
      const exit = yield* Effect.exit(entry.owned.started);
      if (Exit.isFailure(exit)) {
        yield* entry.owned.end;
        yield* forget(commands, request.command, entry);
        return yield* Effect.failCause(exit.cause);
      }
      // Its answer is the program's process ID.
      return String(exit.value);
    });

  const startTerminal = (request: PtyStart) =>
    Effect.gen(function* () {
      if (commands.has(request.command) || ptys.has(request.command) || ended.has(request.command))
        return yield* Effect.fail(
          commandFailure("PTY_INVALID_REQUEST", "The PTY's ID is already in use."),
        );
      if (ptys.size >= PTY_LIMIT)
        return yield* Effect.fail(
          commandFailure(
            "PTY_LIMIT",
            `The quark already holds ${PTY_LIMIT} PTYs, or their unread output.`,
          ),
        );
      const entry = yield* hold(
        ptys,
        request.command,
        startPty(
          { ...launch, entry: join(dirname(launch.entry), "pty-host.mjs") },
          request,
          records,
        ),
        // Once outcome and output have settled, this only awaits its finished signal.
        (owned) => owned.end,
        (outcome) => (outcome instanceof Error ? failed(failureOf(outcome)) : Effect.void),
      );
      const exit = yield* Effect.exit(entry.owned.started);
      if (Exit.isFailure(exit)) {
        yield* Effect.ignore(entry.owned.end);
        yield* forget(ptys, request.command, entry);
        return yield* Effect.failCause(exit.cause);
      }
      return null;
    });

  /** A request of a PTY the quark holds. */
  const ofPty = (
    request: CommandRequest,
    pty: Held<OwnedPty>,
  ): Effect.Effect<string | null, CodedFailure> => {
    switch (request.action) {
      case "pty-read":
        return pty.owned.read;
      case "pty-write":
        return pty.owned.write(request.data);
      case "pty-resize":
        return pty.owned.resize(request.size);
      case "pty-discard":
        return Effect.as(pty.owned.discard, null);
      case "end":
        return endOf(pty.owned.end).pipe(
          Effect.andThen(forget(ptys, request.command, pty)),
          Effect.as(null),
        );
      default:
        return Effect.die(new Error(`Unreachable command action: ${JSON.stringify(request)}`));
    }
  };

  /** A request of a command the quark holds. */
  const ofCommand = (
    request: CommandRequest,
    command: Held<OwnedCommand>,
  ): Effect.Effect<string | null, CodedFailure> => {
    switch (request.action) {
      case "read":
        return command.owned.read(request.pipe);
      case "discard":
        return Effect.as(command.owned.discardPipe(request.pipe), null);
      case "write":
        return command.owned.write(request.data);
      case "close-input":
        return command.owned.closeInput;
      case "end":
        return endOf(command.owned.end).pipe(
          Effect.andThen(forget(commands, request.command, command)),
          Effect.as(null),
        );
      default:
        return Effect.die(new Error(`Unreachable command action: ${JSON.stringify(request)}`));
    }
  };

  const receive = (request: CommandRequest): Effect.Effect<string | null, CodedFailure> =>
    Effect.suspend(() => {
      const named = request.command;
      if (
        (request.action === "discard" || request.action === "pty-discard") &&
        !commands.has(named) &&
        !ptys.has(named)
      )
        return Effect.succeed(null);
      const previous = request.action === "end" ? ended.get(named) : undefined;
      if (previous) return Effect.as(previous, null);
      if (closing)
        return Effect.fail(commandFailure("COMMAND_ENDED", "This quark process has stopped."));
      if (request.action === "end" && !commands.has(named) && !ptys.has(named))
        return Effect.fail(
          commandFailure("COMMAND_CLOSED", "This command or PTY's ID is not known."),
        );
      if (request.action === "start") return startOne(request);
      if (request.action === "start-pty") return startTerminal(request);
      if (
        request.action === "pty-read" ||
        request.action === "pty-write" ||
        request.action === "pty-resize" ||
        request.action === "pty-discard" ||
        (request.action === "end" && ptys.has(named))
      ) {
        const pty = ptys.get(named);
        return pty
          ? ofPty(request, pty)
          : Effect.fail(commandFailure("PTY_CLOSED", "This PTY's output has closed."));
      }
      const command = commands.get(named);
      return command
        ? ofCommand(request, command)
        : Effect.fail(commandFailure("COMMAND_CLOSED", "This command's streams have closed."));
    });

  const exited = (id: string): Effect.Effect<CommandExit, CodedFailure> =>
    Effect.suspend(() => {
      const held = commands.get(id) ?? ptys.get(id);
      if (!held) return Effect.fail(commandFailure("COMMAND_CLOSED", "This command has closed."));
      return Deferred.await(held.owned.outcome).pipe(
        Effect.tap(() => Deferred.succeed(held.waited, undefined)),
        Effect.flatMap((outcome) =>
          outcome instanceof Error ? Effect.fail(outcome) : Effect.succeed(outcome),
        ),
      );
    });

  const close = Effect.suspend(() => {
    if (closing) return Deferred.await(closing);
    closing = Deferred.makeUnsafe<void, CodedFailure>();
    // Main ends commands before asking the quark to release its scope. Its
    // finalizers must get each command's actual end, even while it is ending.
    const ends = [...commands, ...ptys].map(([id, { owned }]) => {
      const result = Deferred.makeUnsafe<void, EndFailure>();
      remember(id, endOf(Deferred.await(result)));
      return Deferred.complete(result, owned.end).pipe(Effect.andThen(Deferred.await(result)));
    });
    commands.clear();
    ptys.clear();
    return Deferred.complete(
      closing,
      Effect.all(ends, { concurrency: "unbounded", mode: "result" }).pipe(
        Effect.flatMap((ends) => {
          const failure = ends.find((end) => end._tag === "Failure");
          return failure?._tag === "Failure" ? Effect.fail(failure.failure) : Effect.void;
        }),
      ),
    ).pipe(Effect.andThen(Deferred.await(closing)));
  });

  yield* Effect.addFinalizer(() => Effect.ignore(close));
  return { receive, exited, close } satisfies CommandBroker;
});
