import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { parse } from "./codex-decode.ts";
import {
  type CallFailure,
  EngineEnded,
  EngineRefused,
  EngineUnreadable,
  endedReport,
  type Launched,
} from "./engine.ts";

/** How long to let already-written stdout replies drain after the engine
 * process exits while stdout remains open (e.g. inherited by a descendant). */
export const EXIT_DRAIN = Duration.millis(250);

export interface PeerHandlers {
  readonly notification: (method: string, params: unknown) => Effect.Effect<void>;
  readonly request: (
    method: string,
    params: unknown,
    id: string | number,
  ) => Effect.Effect<unknown, EngineRefused>;
}
const id = Schema.Union([Schema.String, Schema.Finite]);
const incoming = Schema.Union([
  Schema.Struct({ id, method: Schema.String, params: Schema.Unknown }),
  Schema.Struct({ method: Schema.String, params: Schema.Unknown }),
  Schema.Struct({ id, result: Schema.Unknown }),
  Schema.Struct({
    id: Schema.NullOr(id),
    error: Schema.Struct({
      code: Schema.Finite,
      message: Schema.String,
      data: Schema.optional(Schema.Unknown),
    }),
  }),
]);
type Incoming = typeof incoming.Type;

/** Newline-delimited JSON-RPC. A request owns its reply slot until it finishes
 * or is interrupted. Closing also interrupts blocked writes; no answer read
 * after a broken frame reaches a handler. */
export const jsonRpcPeer = Effect.fn("JsonRpcPeer.make")(function* (
  pipes: Pick<Launched, "write" | "output" | "exited">,
  handlers: PeerHandlers,
) {
  const scope = yield* Effect.scope;
  const requests = yield* FiberMap.make<string | number>();
  const ended = yield* Deferred.make<never, EngineEnded | EngineUnreadable>();
  const exitReport = yield* Ref.make<string | undefined>(undefined);
  const waiting = new Map<number, Deferred.Deferred<Incoming, CallFailure>>();
  let nextId = 1;
  const end = Effect.fn("JsonRpcPeer.end")(function* (reason: string) {
    yield* Deferred.fail(ended, new EngineEnded({ message: reason, detail: { report: reason } }));
  });
  yield* Effect.addFinalizer(() => end("Matter ended the connection"));
  const write = Effect.fn("JsonRpcPeer.write")(function* (message: object) {
    if (yield* Deferred.isDone(ended)) return yield* Deferred.await(ended);
    // A JSON-RPC frame; an unserializable value remains the caller's defect.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    yield* Effect.raceFirst(pipes.write(`${JSON.stringify(message)}\n`), Deferred.await(ended));
  });
  const request = Effect.fn("JsonRpcPeer.request")(function* <T>(
    method: string,
    params: unknown,
    schema: Schema.Codec<T, unknown>,
  ) {
    const requestId = nextId++;
    const answer = yield* Deferred.make<Incoming, CallFailure>();
    const line = yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        waiting.set(requestId, answer);
      }),
      () =>
        Effect.raceFirst(
          Effect.raceFirst(
            write({ jsonrpc: "2.0", id: requestId, method, params }).pipe(
              Effect.andThen(Deferred.await(answer)),
            ),
            Deferred.await(answer),
          ),
          Deferred.await(ended),
        ),
      () =>
        Effect.sync(() => {
          waiting.delete(requestId);
        }),
    );
    if ("error" in line)
      return yield* Effect.fail(
        new EngineRefused({
          message: `${method}: ${line.error.message}`,
          detail: { code: line.error.code },
        }),
      );
    if (!("result" in line))
      return yield* Effect.fail(
        new EngineUnreadable({ message: `${method}: an answer with no result` }),
      );
    return yield* Schema.decodeUnknownEffect(schema)(line.result).pipe(
      Effect.mapError(
        (cause) =>
          new EngineUnreadable({
            message: `${method} answered in a shape Matter can't read`,
            cause,
          }),
      ),
    );
  });
  const notify = Effect.fn("JsonRpcPeer.notify")((method: string, params: unknown) =>
    write({ jsonrpc: "2.0", method, params }),
  );
  const take = Effect.fn("JsonRpcPeer.take")(function* (text: string) {
    if (!text.trim() || (yield* Deferred.isDone(ended))) return;
    const json = yield* Effect.try({
      // Its throw is already ENGINE_UNREADABLE, with JSON's own failure as cause.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      try: () => JSON.parse(text) as unknown,
      catch: (cause) =>
        new EngineUnreadable({ message: "The engine sent something that isn't JSON", cause }),
    });
    const parsed = parse(incoming, json);
    if (!parsed.success)
      return yield* Effect.fail(
        new EngineUnreadable({
          message: "The engine sent a message Matter can't read",
          cause: parsed.error,
        }),
      );
    const message = parsed.data;
    if ("method" in message) {
      if (!("id" in message)) return yield* handlers.notification(message.method, message.params);
      const answer = handlers.request(message.method, message.params, message.id).pipe(
        Effect.matchEffect({
          onSuccess: (result) => write({ jsonrpc: "2.0", id: message.id, result }),
          onFailure: (error) =>
            write({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32603, message: error.message },
            }),
        }),
        Effect.ignore,
      );
      yield* FiberMap.run(requests, message.id, answer, { startImmediately: false });
    } else if (typeof message.id === "number") {
      const answer = waiting.get(message.id);
      if (answer) yield* Deferred.succeed(answer, message);
    }
  });
  const reader = yield* pipes.output.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(take),
    Effect.matchEffect({
      onSuccess: () =>
        Effect.flatMap(Ref.get(exitReport), (report) =>
          end(report ?? "The engine's connection closed"),
        ),
      onFailure: (error) => Deferred.fail(ended, error),
    }),
    Effect.forkIn(scope),
  );
  yield* pipes.exited.pipe(
    Effect.flatMap((exit) => {
      const report = endedReport(exit);
      return Effect.gen(function* () {
        yield* Ref.set(exitReport, report);
        // Allow buffered replies already written to stdout to drain before closing.
        yield* Effect.raceFirst(
          Deferred.await(ended).pipe(Effect.ignore),
          Effect.sleep(EXIT_DRAIN),
        );
        yield* end(report);
        yield* Fiber.interrupt(reader);
      });
    }),
    Effect.forkIn(scope),
  );
  return {
    request,
    notify,
    end,
    ended: Deferred.await(ended),
    closed: Deferred.isDone(ended),
  };
});
export type JsonRpcPeer = Effect.Success<ReturnType<typeof jsonRpcPeer>>;
