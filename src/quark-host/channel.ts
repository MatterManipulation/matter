// The one channel between Matter's main process and a quark's process, the
// IPC channel the process was forked with. Each end serves one RPC group and
// calls the other's (Effect RPC, `rpc.ts`), and each message says which:
//
//   ["c", message]  to the group this end serves: a request, or that its
//                   caller stopped waiting, which nothing relies on
//   ["s", message]  from the group this end calls: its answer
//   ["e", event]    a one-way fact: a state's frame, a heartbeat, and the
//                   native requests that haven't moved to `NativeRpcs` yet
//
// Each end reads what arrives in order, one message at a time, whatever its
// lane: an answer is taken, and whoever waited on it hears it, before the
// message after it is read, so what an end writes as it happens (a
// state's frames, `rpc.ts`) reaches the other before an answer it writes
// after it. No RPC streams, and none of its middleware or headers: every
// envelope is a request and its one answer, described in `rpc.ts` alone, and
// only this file knows the transport, so changing it changes no caller.

import type * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

/** One end of the IPC channel. */
export interface Port {
  /** Sends one message; false once the channel is gone. */
  send(message: unknown): boolean;
  /** Hears each message, then once that the channel is gone; answers how to stop listening. */
  listen(receive: (message: unknown) => void, gone: () => void): () => void;
}

/** A child's channel, or this process's own. */
export function processPort(end: {
  readonly connected: boolean;
  send?(message: unknown, handle: undefined, options: undefined, sent: () => void): boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "disconnect", listener: () => void): unknown;
  off(event: "message", listener: (message: unknown) => void): unknown;
  off(event: "disconnect", listener: () => void): unknown;
}): Port {
  return {
    send(message) {
      if (!end.connected || !end.send) return false;
      try {
        // One the other end never takes (EPIPE) is to a process that is
        // ending: its exit, not the write, says why.
        end.send(message, undefined, undefined, () => {});
        return true;
      } catch {
        return false;
      }
    },
    listen(receive, gone) {
      end.on("message", receive);
      end.on("disconnect", gone);
      return () => {
        end.off("message", receive);
        end.off("disconnect", gone);
      };
    },
  };
}

const goneError = () =>
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message: "The process at the other end is gone",
      cause: undefined,
    }),
  });

type Lane = "c" | "s" | "e";
const isMessage = (value: unknown): value is { readonly _tag: string } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { _tag?: unknown })._tag === "string";

/** What a request on the channel fails with once the other end is gone,
 * whatever the transport: Matter's own, so no caller names the transport's. */
export class ChannelGone extends Data.TaggedError("ChannelGone")<Record<never, never>> {
  override readonly message = "The process at the other end is gone";
}

export interface Channel<Called extends Rpc.Any> {
  /** The other end's group. */
  readonly client: RpcClient.RpcClient<Called, ChannelGone>;
  /** Sends a one-way fact; false once the channel is gone. */
  emit(event: unknown): boolean;
}

/**
 * Opens the channel on `port` for the life of the current scope: serves
 * `served` with `handlers`, calls `called`, and hands each event to `onEvent`
 * in its turn. A message that isn't one of the three is dropped, as is an RPC
 * message without a tag: the other end may be a quark's code.
 */
export const openChannel = <Served extends Rpc.Any, Called extends Rpc.Any>(
  port: Port,
  options: {
    readonly served: RpcGroup.RpcGroup<Served>;
    readonly called: RpcGroup.RpcGroup<Called>;
    readonly handlers: Effect.Effect<Context.Context<Rpc.ToHandler<Served>>>;
    readonly onEvent: (event: unknown) => void;
  },
): Effect.Effect<Channel<Called>, never, Scope.Scope> =>
  // The groups are Matter's own, with no middleware and no services of their
  // own, which the generic signature can't see.
  open(port, options) as Effect.Effect<Channel<Called>, never, Scope.Scope>;

const open = Effect.fnUntraced(function* <Served extends Rpc.Any, Called extends Rpc.Any>(
  port: Port,
  options: {
    readonly served: RpcGroup.RpcGroup<Served>;
    readonly called: RpcGroup.RpcGroup<Called>;
    readonly handlers: Effect.Effect<Context.Context<Rpc.ToHandler<Served>>>;
    readonly onEvent: (event: unknown) => void;
  },
) {
  const inbox = yield* Queue.unbounded<readonly [Lane, unknown], Cause.Done>();
  let gone = false;
  const stop = port.listen(
    (raw) => {
      if (!Array.isArray(raw) || raw.length !== 2) return;
      const [lane, message] = raw as [unknown, unknown];
      if (lane === "e" || ((lane === "c" || lane === "s") && isMessage(message)))
        Queue.offerUnsafe(inbox, [lane, message]);
    },
    () => {
      gone = true;
      Queue.endUnsafe(inbox);
    },
  );
  yield* Effect.addFinalizer(() => Effect.sync(stop));

  let toClient: ((message: RpcMessage.FromServerEncoded) => Effect.Effect<void>) | undefined;
  // The one client this end runs, known by its first request: an answer
  // before any request asked for one is the other end's own making.
  let owner: number | undefined;
  const clientProtocol = yield* RpcClient.Protocol.make((writeResponse) =>
    Effect.sync(() => {
      toClient = (message) => (owner === undefined ? Effect.void : writeResponse(owner, message));
      return {
        send: (clientId: number, message: RpcMessage.FromClientEncoded) => {
          owner = clientId;
          return !gone && port.send(["c", message]) ? Effect.void : Effect.fail(goneError());
        },
        // No stream crosses (`rpc.ts`): nothing to acknowledge.
        supportsAck: false,
        supportsTransferables: false,
        codecFor: Schema.toCodecJson as never,
      };
    }),
  );

  let toServer: ((message: RpcMessage.FromClientEncoded) => Effect.Effect<void>) | undefined;
  const disconnects = yield* Queue.unbounded<number>();
  const serverProtocol = yield* RpcServer.Protocol.make((writeRequest) =>
    Effect.sync(() => {
      toServer = (message) => writeRequest(0, message);
      return {
        disconnects,
        send: (_clientId: number, message: RpcMessage.FromServerEncoded) =>
          Effect.sync(() => void port.send(["s", message])),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([0])),
        initialMessage: Effect.succeed(Option.none()),
        supportsAck: false,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: false,
        codecFor: Schema.toCodecJson as never,
      };
    }),
  );

  yield* Queue.take(inbox).pipe(
    Effect.flatMap(([lane, message]): Effect.Effect<void> => {
      if (lane === "e") return Effect.sync(() => options.onEvent(message));
      if (lane === "c") return toServer?.(message as RpcMessage.FromClientEncoded) ?? Effect.void;
      return toClient?.(message as RpcMessage.FromServerEncoded) ?? Effect.void;
    }),
    Effect.forever,
    // The other end is gone: what still waits on it fails now, and what it
    // asked is interrupted.
    Effect.catchCause(() =>
      Effect.andThen(
        toClient?.({ _tag: "ClientProtocolError", error: goneError() }) ?? Effect.void,
        Queue.offer(disconnects, 0),
      ),
    ),
    Effect.forkScoped,
  );

  const context = yield* options.handlers;
  // Admission is main's (QUARK_CALLS_IN_FLIGHT, `process-handle.ts`): a
  // count here would make a window's subscriptions take calls' places. A
  // defect in one handler answers that request alone, never every request
  // in flight on the channel.
  yield* RpcServer.make(options.served, {
    disableTracing: true,
    concurrency: "unbounded",
    disableFatalDefects: true,
  }).pipe(
    Effect.provideService(RpcServer.Protocol, serverProtocol),
    Effect.provideContext(context),
    Effect.forkScoped,
  );
  const client = yield* RpcClient.make(options.called, { disableTracing: true }).pipe(
    Effect.provideService(RpcClient.Protocol, clientProtocol),
  );
  // Each request fails as Matter's own once the other end is gone.
  const ourFailure = (error: unknown) =>
    error instanceof RpcClientError.RpcClientError ? new ChannelGone() : error;
  const ours = Object.fromEntries(
    [...options.called.requests.keys()].map((tag) => [
      tag,
      (payload: unknown, request?: object) =>
        Effect.mapError(
          // The client by tag, erased: its typed face is the cast to
          // Channel<Called>["client"] below.
          // @effect-diagnostics-next-line anyUnknownInErrorContext:off
          (
            client as unknown as Record<
              string,
              (...args: unknown[]) => Effect.Effect<unknown, unknown>
            >
          )[tag]?.(payload, request) ?? Effect.die(new Error(`No request ${tag}`)),
          ourFailure,
        ),
    ]),
  );
  return {
    client: ours as unknown as Channel<Called>["client"],
    emit: (event: unknown) => !gone && port.send(["e", event]),
  } satisfies Channel<Called>;
});
