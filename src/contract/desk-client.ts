import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import {
  type CodedFailure,
  isCodedFailure,
  type MatterFailure,
  matterFailure,
  matterFailureOf,
} from "../sdk/coded-error.ts";
import { failureOf, INTERRUPTED } from "../sdk/errors.ts";
import { IPC_FAILURE, type IpcFailure, UNEXPECTED_MESSAGE } from "../sdk/ipc-failure.ts";
import { RequestUnreadable } from "./channels.ts";
import {
  DESK,
  DESK_HELD,
  type DeskRaise,
  type DeskServices,
  deskEntries,
  deskEntryAt,
} from "./desk.ts";
import {
  FrameUnreadable,
  readToClient,
  type ToClient,
  type ToServer,
  UNREADABLE_CLOSE,
  written,
} from "./frames.ts";
import type { Closed, HeldSocket } from "./start.ts";

/** The server's connection closed before it answered what the desk told it. */
class DoorClosed extends matterFailure<DoorClosed>()("DOOR_CLOSED", {
  message: "Matter's connection closed",
}) {}

/** The desk's side of its connection to the door. */
export interface DeskClient {
  /** Tells or asks the server one of the desk's events: its answer once the
   * server took it, or failing as the server refused it, or `DOOR_CLOSED`. */
  readonly raise: DeskRaise<MatterFailure>;
  /** Answers the server's calls with `services`, from now on, as long as the
   * connection lasts: done once the server's first frame, the snapshot, was
   * answered (`DESK_HELD`), `DOOR_CLOSED` when it closed before. Dies at
   * once if the table holds a call `services` doesn't answer. */
  readonly serve: (services: DeskServices) => Effect.Effect<void, DoorClosed, Scope.Scope>;
  /** How the connection closed, once it has. */
  readonly closed: Promise<Closed>;
}

const STRICT = { onExcessProperty: "error" } as const;
type Codec = Schema.Codec<unknown, unknown>;
/** A desk service's member: an Effect, or a function of its arguments to one. */
type Handler =
  | Effect.Effect<unknown, CodedFailure>
  | ((...args: unknown[]) => Effect.Effect<unknown, CodedFailure>);

/** A failure as the server reads it: a coded one whole, its fields among
 * it; anything else only as unexpected. */
const failedWith = (cause: Cause.Cause<unknown>): IpcFailure => {
  if (Cause.hasInterruptsOnly(cause)) return { [IPC_FAILURE]: true, ...INTERRUPTED };
  const failure = Cause.squash(cause);
  if (!isCodedFailure(failure) || cause.reasons.some(Cause.isDieReason))
    return { [IPC_FAILURE]: true, message: UNEXPECTED_MESSAGE };
  const { detail, ...words } = failureOf(failure);
  return {
    [IPC_FAILURE]: true,
    ...words,
    // A coded failure's fields are an object: `failureOf` never makes them a list.
    ...(detail && typeof detail === "object" && !Array.isArray(detail)
      ? { detail: detail as { readonly [key: string]: unknown } }
      : {}),
  };
};

/**
 * Speaks the door's frames for the desk over `held`'s socket, which may still
 * be opening, as `doorClient` does for a page. It tells the server the
 * table's events (`raise`) from the start, in the order they are raised, and
 * hears their answers once it serves. Served, it answers the snapshot's held
 * calls first, in the table's order, then each of the server's calls by the
 * desk's table (`DESK.calls`) with the service member `services` gives it,
 * its arguments read by the entry's schema and its answer checked by its
 * result's before it leaves; a call the table doesn't hold, or arguments its
 * schema refuses, is answered `INVALID_INPUT`. A cancel interrupts the call's
 * handler. A frame the desk can't read closes the socket with its code as
 * the reason. Its scope's end closes the socket; the socket's close ends
 * every call and fails every event waiting.
 */
export const deskClient = (held: HeldSocket): Effect.Effect<DeskClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { socket } = held;
    const opened = new Promise<void>((resolve) =>
      socket.addEventListener("open", () => resolve(), { once: true }),
    );
    const send = (frame: ToServer) => {
      const bytes = written(frame);
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
      else void opened.then(() => socket.send(bytes));
    };
    yield* Effect.addFinalizer(() => Effect.sync(() => socket.close()));

    // The desk's events the server hasn't answered yet, by the number the desk gave each.
    const waiting = new Map<number, Deferred.Deferred<unknown, MatterFailure>>();
    let nextRaise = 0;
    // The connection's end fails what waits on it.
    let ended = false;
    const closed = held.closed;
    yield* Effect.forkScoped(
      Effect.promise(() => closed).pipe(
        Effect.andThen(
          Effect.sync(() => {
            ended = true;
            for (const told of waiting.values())
              Deferred.doneUnsafe(told, Effect.fail(new DoorClosed()));
          }),
        ),
      ),
    );

    const tell = (path: string, args: readonly unknown[]) =>
      Effect.suspend(() => {
        if (ended) return Effect.fail(new DoorClosed());
        const found = deskEntryAt(path);
        const result = (found?.kind === "event" ? found.entry.result : Schema.Void) as Codec;
        const id = nextRaise++;
        const told = Deferred.makeUnsafe<unknown, MatterFailure>();
        waiting.set(id, told);
        send({ type: "call", id, path, args: [...args] });
        return Deferred.await(told).pipe(
          // An answer its schema refuses is the server's bug.
          Effect.flatMap((value) =>
            Effect.orDie(Schema.decodeUnknownEffect(result, STRICT)(value)),
          ),
          Effect.ensuring(Effect.sync(() => waiting.delete(id))),
        );
      });
    const raise = Object.fromEntries(
      Object.keys(DESK.events).map((path) => [path, (...args: unknown[]) => tell(path, args)]),
    ) as unknown as DeskRaise<MatterFailure>;

    const serve = (services: DeskServices) =>
      Effect.gen(function* () {
        const missing = deskEntries()
          .filter(({ kind, path }) => {
            const [service, member] = path.split(".") as [string, string];
            return kind === "call" && !(services as never)[service]?.[member];
          })
          .map(({ path }) => path);
        if (missing.length) {
          socket.close();
          return yield* Effect.die(new Error(`No handler answers ${missing.join(", ")}`));
        }
        const handlerAt = (path: string) => {
          const [service, member] = path.split(".") as [string, string];
          return (services as unknown as Record<string, Record<string, Handler>>)[service]?.[
            member
          ] as Handler;
        };
        // The server's calls of the desk, by the number it gave each.
        const calls = yield* FiberMap.make<number>();
        const snapshotted = yield* Deferred.make<void, DoorClosed>();

        const answer = (id: number, path: string, args: readonly unknown[]) => {
          const found = deskEntryAt(path);
          if (found?.kind !== "call")
            return Effect.sync(() =>
              send({
                type: "failed",
                id,
                failure: failedWith(Cause.fail(new RequestUnreadable())),
              }),
            );
          const entry = found.entry;
          const handler = handlerAt(path);
          return Schema.decodeUnknownEffect(
            entry.args as Codec,
            STRICT,
          )(args).pipe(
            Effect.mapError(() => new RequestUnreadable()),
            Effect.flatMap((parsed) =>
              Effect.isEffect(handler) ? handler : handler(...(parsed as readonly unknown[])),
            ),
            // An answer its schema refuses is the desk's bug.
            Effect.flatMap((value) =>
              Effect.orDie(Schema.encodeUnknownEffect(entry.result as Codec)(value)),
            ),
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.sync(() =>
                Exit.isSuccess(exit)
                  ? send({ type: "reply", id, value: exit.value })
                  : send({ type: "failed", id, failure: failedWith(exit.cause) }),
              ).pipe(
                Effect.andThen(
                  // A declared failure is the server's to read; a defect is the desk's bug.
                  Exit.isFailure(exit) && exit.cause.reasons.some(Cause.isDieReason)
                    ? Effect.logError(`The desk's ${path} failed`, exit.cause)
                    : Effect.void,
                ),
              ),
            ),
          );
        };

        /** The snapshot's held calls, answered in the table's order before
         * any other frame is read. One its schema refuses is the server's
         * bug, unreadable here. */
        const snapshot = (reads: Record<string, unknown>) =>
          Effect.forEach(
            DESK_HELD,
            (path) => {
              const found = deskEntryAt(path);
              if (found?.kind !== "call") return Effect.die(new Error(`${path} isn't a call`));
              return Schema.decodeUnknownEffect(
                found.entry.args as Codec,
                STRICT,
              )(reads[path]).pipe(
                Effect.mapError(() => new FrameUnreadable()),
                Effect.flatMap((parsed) => {
                  const handler = handlerAt(path);
                  // A held call's handler only keeps what it is told: it fails nothing.
                  return Effect.orDie(
                    Effect.isEffect(handler) ? handler : handler(...(parsed as readonly unknown[])),
                  );
                }),
              );
            },
            { discard: true },
          );

        const received = (frame: ToClient) =>
          Effect.gen(function* () {
            const first = !Deferred.isDoneUnsafe(snapshotted);
            if (first !== (frame.type === "snapshot")) return yield* new FrameUnreadable();
            switch (frame.type) {
              case "snapshot":
                yield* snapshot(frame.reads);
                yield* Deferred.succeed(snapshotted, undefined);
                return;
              case "call":
                if (yield* FiberMap.has(calls, frame.id)) return yield* new FrameUnreadable();
                yield* FiberMap.run(calls, frame.id, answer(frame.id, frame.path, frame.args));
                return;
              case "cancel":
                // Beside the reading: one that must end first may wait for the next frame.
                yield* Effect.forkScoped(FiberMap.remove(calls, frame.id));
                return;
              case "reply":
              case "failed": {
                // A reply to an event never told; one the desk stopped waiting for is late.
                if (frame.id >= nextRaise) return yield* new FrameUnreadable();
                const told = waiting.get(frame.id);
                if (told)
                  Deferred.doneUnsafe(
                    told,
                    frame.type === "reply"
                      ? Effect.succeed(frame.value)
                      : Effect.fail(matterFailureOf(frame.failure)),
                  );
                return;
              }
              // A desk is sent no push.
              default:
                return yield* new FrameUnreadable();
            }
          });

        const inbox = yield* Queue.unbounded<unknown>();
        held.receive((data) => Queue.offerUnsafe(inbox, data));
        yield* Effect.forkScoped(
          Effect.forever(
            Effect.flatMap(Queue.take(inbox), (data) =>
              Effect.try({
                try: () =>
                  readToClient(
                    data instanceof ArrayBuffer ? new Uint8Array(data) : (data as string),
                  ),
                catch: () => new FrameUnreadable(),
              }).pipe(Effect.flatMap(received)),
            ),
          ).pipe(
            Effect.catchTag("FRAME_UNREADABLE", (unreadable) =>
              Effect.sync(() => socket.close(UNREADABLE_CLOSE, unreadable.code)),
            ),
          ),
        );
        // The connection's end ends what the server asked, and a wait for the snapshot.
        yield* Effect.forkScoped(
          Effect.promise(() => closed).pipe(
            Effect.andThen(Deferred.fail(snapshotted, new DoorClosed())),
            Effect.andThen(FiberMap.clear(calls)),
          ),
        );
        return yield* Deferred.await(snapshotted);
      });
    return { raise, serve, closed };
  });
