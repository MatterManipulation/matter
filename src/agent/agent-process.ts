// Main forks this process with Electron as Node. This IPC handler is its one
// Effect edge: requests run concurrently so Cancel never waits for an install.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { failureAccount, type Problem, problemOf } from "../sdk/errors.ts";
import { engineFailure, logUnanswered, replyOf } from "./agent-replies.ts";
import { type Agent, makeAgent } from "./agent-service.ts";
import { log, send } from "./agent-wire.ts";
import { reportCrashes } from "./crash-report.ts";
import { isCancellable, requestId, type ToAgent } from "./protocol.ts";

class AgentClosing extends matterFailure<AgentClosing>()("AGENT_CLOSED", {
  message: "Matter's agent is closing.",
}) {}

const runtime = ManagedRuntime.make(
  Logger.layer([
    Logger.make(({ message, fiber }) => {
      const title = fiber.getRef(References.CurrentLogAnnotations).engine;
      log.write(`${title ? `${title}: ` : ""}${String(message)}`);
    }),
  ]),
);
let started: Promise<{ agent: Agent; scope: Scope.Closeable }> | undefined;
let quitting: Promise<void> | undefined;
/** The requests main may cancel, by ID. */
const cancellable = new Map<string, AbortController>();
reportCrashes();

function quit(agent: Agent, scope: Scope.Closeable, reason?: "quit" | "update") {
  quitting ??= runtime
    .runPromise(agent.quit(reason).pipe(Effect.ensuring(Scope.close(scope, Exit.void))))
    .finally(() => runtime.dispose());
  return quitting;
}

process.on("message", (message: ToAgent) => {
  if (message.type === "start") {
    started ??= runtime
      .runPromiseExit(
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          // The home main opened, its files in lanes that live as long as the agent.
          const home = yield* Layer.buildWithScope(
            HomeFiles.layer.pipe(Layer.provide(Home.opened(message.home))),
            scope,
          );
          const agent = yield* makeAgent(message, (error) =>
            Effect.sync(() => failed(message.home, error)),
          ).pipe(
            Effect.provide(home),
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          return { agent, scope };
        }),
      )
      .then((exit) => {
        if (Exit.isSuccess(exit)) return exit.value;
        if (Cause.hasDies(exit.cause) || Cause.hasInterrupts(exit.cause)) {
          log.write("Unexpected startup failure", Cause.pretty(exit.cause));
          failed(message.home, new Error("Matter's agent didn't start"));
        } else failed(message.home, Cause.squash(exit.cause));
        throw Cause.squash(exit.cause);
      });
    void started.catch(() => {});
    return;
  }
  if (message.type === "cancel") {
    cancellable.get(message.id)?.abort();
    return;
  }
  const cancel = isCancellable(message) ? new AbortController() : undefined;
  if (cancel && "id" in message) cancellable.set(message.id, cancel);
  // A failed start has already told main why; later messages have no agent.
  void started
    ?.then(
      async ({ agent, scope }) => {
        if (message.type === "quit") {
          await quit(agent, scope, message.reason);
          send({ type: "quit-done" });
          return;
        }
        if (quitting) {
          const id = requestId(message);
          if (id)
            send({
              type: "quark-agent-done",
              id,
              reply: replyOf(Exit.fail(new AgentClosing())),
            });
          return;
        }
        const exit = await runtime.runPromiseExit(
          agent.handle(message).pipe(
            Effect.forkIn(scope),
            Effect.flatMap((fiber) =>
              Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber))),
            ),
          ),
          cancel ? { signal: cancel.signal } : undefined,
        );
        if (cancel && "id" in message) cancellable.delete(message.id);
        const id = requestId(message);
        if (id)
          send({
            type: "quark-agent-done",
            id,
            reply: cancel?.signal.aborted
              ? { ok: false, problem: { code: "ABORTED", message: "The request was cancelled." } }
              : replyOf(exit),
          });
        else logUnanswered(exit);
      },
      () => {},
    )
    .catch((error: unknown) => log.write("Unexpected failure", stackOf(error)));
});

process.on("disconnect", () => {
  void (
    started?.then(
      ({ agent, scope }) => quit(agent, scope),
      () => runtime.dispose(),
    ) ?? runtime.dispose()
  ).finally(() => process.exit(0));
});

/** A start failure is reported once and main receives the person's coded
 * failure unchanged. Disconnect then ends the process. */
function failed(home: string, error: unknown) {
  const coded = engineFailure(error);
  log.write(
    `The agent couldn't start in ${home}`,
    isCodedFailure(coded) ? failureAccount(coded) : stackOf(coded),
  );
  const problem: Problem = isCodedFailure(coded)
    ? problemOf(coded)
    : { code: "AGENT_START_FAILED", message: "Matter's agent didn't start" };
  if (process.connected && process.send)
    process.send({ type: "failed", problem }, () => process.disconnect?.());
}
function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
