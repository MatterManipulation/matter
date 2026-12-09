// One agent process, for the scope that started it: its child, what it last
// printed, what main asked it and waits for, and its messages in order.
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import { type FromAgent, isCancellable, type ToAgent } from "../../agent/protocol.ts";
import { type Owned, ownProcess, type ProcessLedger } from "../../owned-process.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import { failureError, type Problem } from "../../sdk/errors.ts";
import type { Person } from "../../sdk/person.ts";
import { AgentEnded, AgentNotRunning, AgentNotStarted, type AskFailure } from "./failures.ts";

/** How long a quitting agent has to end its engines before it is ended. */
const QUIT_MS = 5_000;
/** How much of what the agent process last printed to stderr main keeps,
 * for the log when it fails without saying why, as a fatal error in V8 does. */
const STDERR_KEPT = 4_000;

/** How the agent process ended, as main tells it: what it said of its end
 * before it exited, else how it exited, and what it last printed when it
 * failed without saying why. */
export interface Exited {
  readonly why: string;
  /** Why it couldn't start, in the person's words, when it said so. */
  readonly problem?: Problem;
  readonly printed?: string;
}

export interface AgentProcess {
  /** Sent if the process can still hear it; nothing if it can't. */
  readonly send: (message: ToAgent) => Effect.Effect<void>;
  /** Whether its channel is open. */
  readonly connected: Effect.Effect<boolean>;
  /** A request it answers by ID (`quark-agent-done`). Interrupted, it tells
   * the process to cancel it where it may (`isCancellable`). Fails as the
   * process answered, or `AGENT_ENDED` when it ends first. */
  readonly ask: (message: (id: string) => ToAgent) => Effect.Effect<unknown, AskFailure>;
  /** It ended: how. */
  readonly exited: Effect.Effect<Exited>;
  /** What it opened for the person, such as a sign-in's browser, runs on. */
  readonly release: Effect.Effect<void>;
  /** Asks it to quit, and ends its group if it hasn't within `QUIT_MS`. */
  readonly quit: (reason?: "quit" | "update") => Effect.Effect<void>;
}

export interface ProcessStart {
  /** Electron as Node, and the built `agent-process.mjs`. */
  readonly node: string;
  readonly entry: string;
  readonly home: string;
  /** Matter couldn't read the login shell's PATH. */
  readonly pathUnread: boolean;
  readonly mcp: { readonly url: string; readonly token: string };
  readonly person: Person;
  /** What an agent process that ended didn't write: this one gets it. */
  readonly replay: readonly ToAgent[];
  /** Each message it sends, one after another in the one fiber that reads
   * them, the answers to `ask` among them: an answer never overtakes the
   * news sent before it, such as the change of the turn it answers. One that
   * waits holds those after it, so a message waits only on what ends soon: a
   * process whose record couldn't be written waits for its ending's turn
   * (a kill's grace at most), and a session's skills or reads for the host's
   * state while Matter starts. */
  readonly heard: (message: FromAgent, process: AgentProcess) => Effect.Effect<void>;
}

/** Starts the agent process for the scope it is started in: the scope's end
 * ends its group, unless it was released first, and fails what waits for an
 * answer from it. */
/** What the child says, in the order it says it: a message, what it
 * printed, or its end. */
type Heard =
  | { readonly kind: "message"; readonly message: FromAgent }
  | { readonly kind: "printed"; readonly text: string }
  | { readonly kind: "exit"; readonly why: string; readonly failed: boolean };

/** What the agent process answered as a failure, with its own code. */
const relayed = (problem: Problem): AskFailure => {
  const error = failureError(problem);
  return isCodedFailure(error) ? error : new AgentNotRunning({});
};

export const startProcess = Effect.fn("AgentProcess.start")(function* (
  start: ProcessStart,
): Effect.fn.Return<AgentProcess, AgentNotStarted, ProcessLedger | Scope.Scope> {
  const inbox = yield* Queue.unbounded<Heard>();
  const ended = yield* Deferred.make<Exited>();
  /** What it said of its end before it exited. */
  const said = yield* Ref.make<{ said: string; problem?: Problem } | undefined>(undefined);
  const printed = yield* Ref.make("");
  /** Its requests on their way, by ID, until it answers each. */
  const asked = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<unknown, AskFailure>>>(
    new Map(),
  );
  const owned: Owned<ChildProcess> = yield* ownProcess((leader) =>
    fork(start.entry, [], {
      execPath: start.node,
      execArgv: [],
      ...leader,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      serialization: "json",
    }),
  ).pipe(Effect.mapError((cause) => new AgentNotStarted({ cause })));
  const { child } = owned;
  // Listening first: a fork that fails reports it as an event.
  child.stderr
    ?.setEncoding("utf8")
    .on("data", (text: string) => Queue.offerUnsafe(inbox, { kind: "printed", text }));
  child.on("message", (message: FromAgent) =>
    Queue.offerUnsafe(inbox, { kind: "message", message }),
  );
  // A child that never started reports it here, and that is its end; a
  // later failure (a message it couldn't be sent) isn't, and is kept with
  // what it printed. Its exit, or the first end said, wins.
  child.on("error", (error) =>
    Queue.offerUnsafe(
      inbox,
      child.pid === undefined
        ? { kind: "exit", why: error.message, failed: false }
        : { kind: "printed", text: `Matter's channel to it failed: ${error.message}\n` },
    ),
  );
  child.once("exit", (code, signal) =>
    Queue.offerUnsafe(inbox, {
      kind: "exit",
      why: `it stopped (${signal ?? code})`,
      failed: code !== 0,
    }),
  );
  const send = (message: ToAgent) =>
    Effect.sync(() => {
      if (child.connected) child.send(message);
    });
  const forget = (id: string) =>
    Ref.update(asked, (now) => {
      const next = new Map(now);
      next.delete(id);
      return next;
    });
  const ask = (message: (id: string) => ToAgent) =>
    Effect.gen(function* () {
      if (!child.connected) return yield* new AgentNotRunning({});
      const id = yield* Effect.sync(randomUUID);
      const answer = yield* Deferred.make<unknown, AskFailure>();
      yield* Ref.update(asked, (now) => new Map(now).set(id, answer));
      const asking = message(id);
      child.send(asking, (error) => {
        // A channel that closed as it was sent: no answer is coming.
        if (error) Deferred.doneUnsafe(answer, Exit.fail(new AgentNotRunning({})));
      });
      return yield* Deferred.await(answer).pipe(
        Effect.onInterrupt(() =>
          isCancellable(asking) ? send({ type: "cancel", id }) : Effect.void,
        ),
        Effect.ensuring(forget(id)),
      );
    });
  const agentProcess: AgentProcess = {
    send,
    connected: Effect.sync(() => child.connected),
    ask,
    exited: Deferred.await(ended),
    release: owned.release,
    quit: (reason?: "quit" | "update") =>
      Effect.gen(function* () {
        yield* send({ type: "quit", ...(reason === "update" ? { reason } : {}) });
        const quit = yield* Deferred.await(ended).pipe(
          Effect.timeoutOption(Duration.millis(QUIT_MS)),
        );
        if (quit._tag === "None") yield* owned.kill.pipe(Effect.ignore({ log: "Warn" }));
      }),
  };
  const message = Effect.fn("AgentProcess.message")(function* (message: FromAgent) {
    switch (message.type) {
      case "quark-agent-done": {
        const waiting = (yield* Ref.get(asked)).get(message.id);
        if (!waiting) return;
        const { reply } = message;
        if (reply.ok) return yield* Deferred.succeed(waiting, reply.value);
        return yield* Deferred.fail(waiting, relayed(reply.problem));
      }
      // Its exit follows; the window hears why it ended, not how.
      case "failed": {
        const { message: what, report } = message.problem;
        return yield* Ref.set(said, {
          said: `it couldn't start: ${report ? `${what}: ${report}` : what}`,
          problem: message.problem,
        });
      }
      case "crashed":
        yield* Ref.set(said, { said: `it crashed: ${message.error}` });
        return yield* start.heard(message, agentProcess);
      case "quit-done":
        // Its exit follows.
        return child.disconnect();
      default:
        return yield* start.heard(message, agentProcess);
    }
  });
  const exit = Effect.fn("AgentProcess.exit")(function* (why: string, failed: boolean) {
    const told = yield* Ref.get(said);
    const tail = (yield* Ref.get(printed)).trim();
    yield* Deferred.succeed(ended, {
      why: told?.said ?? why,
      ...(told?.problem ? { problem: told.problem } : {}),
      ...(told === undefined && failed && tail ? { printed: tail } : {}),
    });
  });
  const heardOne = (heard: Heard) => {
    switch (heard.kind) {
      case "message":
        return message(heard.message);
      case "printed":
        return Ref.update(printed, (now) => (now + heard.text).slice(-STDERR_KEPT));
      case "exit":
        return exit(heard.why, heard.failed);
    }
  };
  yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Queue.take(inbox), heardOne)));
  // Whatever ends the scope, what waits for an answer hears why.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      child.removeAllListeners("message");
      const why = (yield* Deferred.isDone(ended))
        ? (yield* Deferred.await(ended)).why
        : "Matter's agents were ended";
      for (const waiting of (yield* Ref.get(asked)).values())
        yield* Deferred.fail(waiting, new AgentEnded({ report: why }));
    }),
  );
  child.send({
    type: "start",
    home: start.home,
    mcp: start.mcp,
    person: start.person,
    ...(start.pathUnread ? { pathUnread: true } : {}),
  } satisfies ToAgent);
  for (const replayed of start.replay) child.send(replayed);
  return agentProcess;
});
