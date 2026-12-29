import { createServer, type IncomingMessage } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { WebSocket as NodeWebSocket } from "@effect/platform-node/NodeWS";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import { shape } from "../contract/channels.ts";
import { COMPUTER_LOOPBACK_PATH } from "../contract/computer-paths.ts";
import type { DeskSnapshot } from "../contract/desk.ts";
import {
  FrameUnreadable,
  readToServer,
  type ToClient,
  type ToServer,
  UNREADABLE_CLOSE,
  written,
} from "../contract/frames.ts";
import {
  BUILD_CLOSE,
  BUILD_MISMATCH,
  PRESENCE_PACE_MS,
  QUITTING_CLOSE,
} from "../contract/start.ts";
import { type CodedFailure, matterFailure, matterFailureOf } from "../sdk/coded-error.ts";
import type { Presence } from "../sdk/desktop.ts";
import { IPC_FAILURE, UNEXPECTED_MESSAGE } from "../sdk/ipc-failure.ts";
import { ClientGone, type Sides } from "./connection.ts";
import { Connections } from "./connections.ts";
import type { Answer, Door } from "./dispatch.ts";

/** Who comes in at the door: what an upgrade admits, and the build every
 * client must be. */
export interface Entry {
  /** Main's build, which a page's and its preload's must be. */
  readonly build: string;
  /** What an upgrade opens: the window, the desk or the paired device its
   * ticket admits, spending it, or with none a paired device's page, by its
   * cookie from its origin (`pairedBy`). None for anyone else. */
  readonly admit: (ticket: string | null, headers: Headers) => Admitted | undefined;
  /** What answers a request that isn't an upgrade: the routes of what the
   * page loads, which decide whose a request is themselves. */
  readonly routes: (request: Request) => Promise<Response>;
  /** What answers an upgrade at `COMPUTER_LOOPBACK_PATH`: a paired device's
   * connection to this computer's loopback (`loopbackRoute`). */
  readonly loopback: (
    request: HttpServerRequest.HttpServerRequest,
    url: URL,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
}

/** What an upgrade opens: a window's connection, the desk's, or a paired
 * device's page's. */
export type Admitted =
  | {
      readonly kind: "window";
      /** Its window's: what its page says of its presence changes nothing. */
      readonly presence: () => Presence;
      /** Runs once the connection was sent its snapshot. */
      readonly snapshotSent: Effect.Effect<void>;
    }
  | {
      readonly kind: "desk";
      /** What both sides hold, as the desk's first frame says it. */
      readonly snapshot: Effect.Effect<DeskSnapshot>;
    }
  | {
      readonly kind: "device";
      /** The device's ID. */
      readonly device: string;
      /** Its name now, which Matter's log says: renamed while connected, the new one. */
      readonly name: () => string;
      /** Heard for the connection's scope, before anything is sent to it:
       * done once the device is let out, at once if it already is, with the
       * close that ends the connection (`deviceAdmitted`: unpaired, or
       * Remote access turned off). */
      readonly leaves: Effect.Effect<Deferred.Deferred<Leaving>, never, Scope.Scope>;
    };

/** The close a device's connection ends with as it is let out. */
export interface Leaving {
  readonly code: number;
  readonly reason: string;
}

/** A desk is no screen of Matter's: it reports the window's presence as an
 * event. A device's page is none until it says it shows. */
const NO_SCREEN: Presence = { visible: false, focused: false };
/** A client stopped reading what Matter sends it: its connection closes,
 * with this code as the reason. */
class ClientStalled extends matterFailure<ClientStalled>()("CLIENT_STALLED", {
  message: "This device stopped reading what Matter sent it",
}) {}
/** A device's page that said it shows then said nothing for `SILENT_MS`:
 * a phone that slept, or a socket lost on the way, which sends no close. */
class ClientSilent extends matterFailure<ClientSilent>()("CLIENT_SILENT", {
  message: "This device stopped saying it is there",
}) {}
/** The WebSocket close code for a client that stopped reading, or a device
 * gone silent: a policy of the server's, which keeps nothing unread for it
 * past `OUTGOING_MAX`, and no device on screen that isn't. */
const STALLED_CLOSE = 1008;
/** How long a device's page that last said it shows may say nothing before
 * its connection ends: three of the paces it says its presence at while it
 * shows, so a phone that slept no longer reads as on screen. */
export const SILENT_MS = 3 * PRESENCE_PACE_MS;
/** How often a device is told that a message of its is still coming in: a
 * large one on a slow uplink holds the page's checks behind it, and a page
 * nothing comes back to for 15 seconds gives its socket up (`patienceAt`). */
const ARRIVING_MS = 2_000;
/** The most Matter holds for a client that hasn't read it yet, in bytes,
 * frames waiting to be written and the socket's own buffer together (one
 * being compressed is in neither, for the moment that takes): far
 * above the largest reply (a picture, a conversation), so only a client that
 * stopped reading reaches it. It protects Matter's memory. */
const OUTGOING_MAX = 64 * 1024 * 1024;
// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/httpResponseErrorGuard.ts
/** How long an idle connection stays open between requests. Tailscale Serve
 * keeps its own side open for 90 seconds; at Node's 5 the door closes one
 * first, Serve sends a request into it and answers 502, read as unreachable. */
const KEEP_ALIVE_MS = 95_000;

/** How long a closed socket may take to send what it still holds and finish
 * closing. A page that gave a slow socket up opens the next one at once, and
 * at `ws`'s own 30 seconds the megabytes it no longer wants hold its link. */
const CLOSE_MS = 2_000;
/** The upgraded `ws` socket behind each accepted HTTP upgrade's TCP socket,
 * so the door and loopback routes can send protocol-level pings. */
const upgradedByRaw = new WeakMap<IncomingMessage["socket"], NodeWebSocket>();

/** Returns the `ws` WebSocket upgraded from `raw`, if registered. */
export const upgradedSocket = (raw: IncomingMessage["socket"]): NodeWebSocket | undefined =>
  upgradedByRaw.get(raw);

/** Subclass of `ws`'s WebSocket that records the upgraded instance by its
 * underlying TCP socket when `ws` attaches it during `completeUpgrade`. */
class DoorSocket extends NodeWebSocket {
  setSocket(socket: IncomingMessage["socket"], head: Buffer, options: unknown) {
    // `ws` attaches the TCP socket via this internal method on server upgrades.
    (
      NodeWebSocket.prototype as unknown as {
        setSocket: (s: IncomingMessage["socket"], h: Buffer, o: unknown) => void;
      }
    ).setSocket.call(this, socket, head, options);
    upgradedByRaw.set(socket, this);
  }
}

/** Keeps an open `ws` WebSocket alive across proxies (Tailscale Serve) and
 * terminates dead peers that stop answering WebSocket pings (slept devices,
 * dropped networks, backgrounded tabs killed without TCP FIN). Any incoming
 * pong or data frame counts as alive, and with `raw`, the TCP socket under
 * it, any byte: a pong waits behind a large message still coming in. Answers
 * how to stop the heartbeat. */
export const keepWebSocketAlive = (
  socket: NodeWebSocket,
  paceMs: number,
  raw?: IncomingMessage["socket"],
): (() => void) => {
  let alive = true;
  const heard = () => {
    alive = true;
  };
  socket.on("pong", heard);
  socket.on("message", heard);
  raw?.on("data", heard);
  const beat = setInterval(() => {
    if (socket.readyState !== socket.OPEN) return;
    if (!alive) {
      socket.terminate();
      return;
    }
    alive = false;
    socket.ping();
  }, paceMs);
  beat.unref();
  const stop = () => {
    clearInterval(beat);
    socket.off("pong", heard);
    socket.off("message", heard);
    raw?.off("data", heard);
  };
  socket.once("close", stop);
  return stop;
};

/** How `ws` holds each socket, the close's time among it, which its types
 * don't list. Compressed: a conversation is megabytes of text that repeats
 * itself, and a frame too slow to arrive whole reads as a dead link
 * (`patienceAt`). */
// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/server.ts
const SOCKETS = {
  clientTracking: false,
  perMessageDeflate: true,
  closeTimeout: CLOSE_MS,
  WebSocket: DoorSocket,
};

/**
 * The door on a WebSocket at 127.0.0.1, on `port`, or one the system picks
 * for 0 (a port another program holds fails `ServeError`): it
 * upgrades a socket only for a ticket `entry` redeems, and an upgrade without
 * one gets nothing; any other request is `entry`'s routes' to answer. A page
 * of another build than main's is closed with `BUILD_CLOSE`. Each socket is
 * one connection, of the kind its ticket admits. A window's is sent its
 * snapshot first, then calls the table through `dispatch`, cancels its calls,
 * hears its pushes and answers the server's calls. The desk's is sent its own
 * snapshot first, what both sides hold (`DESK_HELD`), and no push: it answers
 * the server's calls of the desk's table, and calls `dispatch` only with that
 * table's events.
 * Closing the scope this runs in closes the listener and every connection,
 * each with `QUITTING_CLOSE`; `closePages` closes the windows' alone, so the
 * desk's outlives what stops after them, and from then on lets no page in
 * and answers every request 503.
 */
export const serveDoor = <R>(
  door: Door<R>,
  entry: Entry,
  port: number,
  outgoingMax = OUTGOING_MAX,
) =>
  Effect.gen(function* () {
    const connections = yield* Connections;
    const server = yield* NodeHttpServer.make(
      () => createServer({ keepAliveTimeout: KEEP_ALIVE_MS }),
      {
        host: "127.0.0.1",
        port,
        // The scope's end ends every connection at once, then the listener:
        // no grace in which a socket stays open. The connections are this
        // scope's to end, not `ws`'s to wait for: its server's close, which
        // runs first, would wait for clients that close only after it.
        disablePreemptiveShutdown: true,
        websocket: SOCKETS,
      },
    );
    // The windows' connections, made after the listener so they end before
    // it closes, which would wait for them.
    const pages = yield* FiberSet.make();
    /** Matter quits: its pages were closed, and none is let in again while
     * the rest of it stops, so no device hears its quarks stop and draws a
     * window anew from that (`closePages`); every other request is answered
     * as not available (503), so a page's comeback waits for the next one. */
    let quitting = false;
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        // Matter quits: what is asked of it now is not available, the page's
        // document included, so a page coming back waits for the Matter that
        // comes next rather than loading into this one.
        if (quitting && request.headers.upgrade?.toLowerCase() !== "websocket")
          return HttpServerResponse.empty({ status: 503 });
        if (request.headers.upgrade?.toLowerCase() !== "websocket") {
          // A client that goes before its answer aborts its request's signal:
          // a device that stops waiting for the person's answer ends its ask.
          const gone = new AbortController();
          const web = yield* HttpServerRequest.toWeb(request, { signal: gone.signal });
          return HttpServerResponse.fromWeb(
            yield* Effect.promise(() => entry.routes(web)).pipe(
              Effect.onInterrupt(() => Effect.sync(() => gone.abort())),
              Effect.interruptible,
            ),
          );
        }
        const url = new URL(request.url, "http://door");
        // A carrier, not a page: none is let in as Matter quits.
        if (url.pathname === COMPUTER_LOOPBACK_PATH)
          return quitting
            ? HttpServerResponse.empty({ status: 503 })
            : yield* Effect.flatMap(FiberSet.run(pages, entry.loopback(request, url)), (carried) =>
                Effect.interruptible(Fiber.join(carried)).pipe(
                  Effect.onInterrupt(() => Fiber.interrupt(carried)),
                ),
              );
        // Its URL carries the ticket: it never reaches a log or a failure's words.
        const asked = url.searchParams;
        const admitted = entry.admit(asked.get("ticket"), new Headers(request.headers));
        if (!admitted) return HttpServerResponse.empty({ status: 404 });
        const socket = yield* request.upgrade;
        // A page with no preload names only its own build.
        const preload = asked.get("preload");
        /** Closes this socket at once with `code`, sending nothing else. */
        const refuse = (code: number, reason: string) =>
          Effect.scoped(
            Effect.gen(function* () {
              // The reader opens the socket the writer writes to.
              yield* socket.reader;
              const { write } = yield* socket.writer;
              yield* Effect.ignore(write(new Socket.CloseEvent(code, reason)));
            }),
          );
        if (admitted.kind !== "desk" && quitting) {
          yield* refuse(QUITTING_CLOSE, "MATTER_QUITTING");
          return HttpServerResponse.empty();
        }
        if (
          admitted.kind !== "desk" &&
          (asked.get("renderer") !== entry.build || (preload !== null && preload !== entry.build))
        ) {
          yield* refuse(BUILD_CLOSE, BUILD_MISMATCH.code);
          return HttpServerResponse.empty();
        }
        // The server runs its handlers uninterruptibly; a connection lasts
        // until its client goes or the scope ends it. What its TCP socket
        // holds unsent counts against its client's bound.
        const raw = (request.source as IncomingMessage).socket;
        const connection = Effect.interruptible(
          connected(door, connections, socket, admitted, raw, outgoingMax),
        );
        // A page's lives among the pages, which close first as Matter
        // quits, and ends with this request too.
        yield* admitted.kind !== "desk"
          ? Effect.flatMap(FiberSet.run(pages, connection), (page) =>
              Effect.interruptible(Fiber.await(page)).pipe(
                Effect.onInterrupt(() => Fiber.interrupt(page)),
              ),
            )
          : connection;
        return HttpServerResponse.empty();
      }),
    );
    if (server.address._tag === "UnixPathAddress")
      return yield* Effect.die(new Error("The door listens on TCP"));
    return {
      port: server.address.port,
      /** Closes every window's connection, each with `QUITTING_CLOSE`, and
       * waits for each to end; from then on a page asked for is closed so
       * at once, before anything of it is sent. */
      closePages: Effect.andThen(
        Effect.sync(() => {
          quitting = true;
        }),
        FiberSet.clear(pages),
      ),
    };
  });

/** One socket's connection, a window's or the desk's, until either side
 * closes it, or its client stops reading. */
const connected = <R>(
  door: Door<R>,
  connections: Connections["Service"],
  socket: Socket.Socket,
  admitted: Admitted,
  raw: IncomingMessage["socket"],
  outgoingMax: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { pull } = yield* socket.reader;
      const { write } = yield* socket.writer;
      // A device's leaving is heard first: nothing is sent to one that is out.
      const left = admitted.kind === "device" ? yield* admitted.leaves : undefined;
      /** Why the connection ended, which a device's last line in Matter's
       * log says: interrupted, Matter is quitting, or its TCP socket went. */
      let why = "quitting";
      const ws = admitted.kind === "device" ? upgradedSocket(raw) : undefined;
      if (admitted.kind === "device") {
        yield* Effect.log(`${admitted.name()} connected`);
        yield* Effect.addFinalizer(() => Effect.log(`${admitted.name()} disconnected: ${why}`));
        if (ws) {
          const stopHeartbeat = keepWebSocketAlive(ws, PRESENCE_PACE_MS, raw);
          yield* Effect.addFinalizer(() => Effect.sync(stopHeartbeat));
        }
      }
      const out = () => left !== undefined && Deferred.isDoneUnsafe(left);
      const closeLeft = left
        ? Effect.flatMap(Deferred.await(left), ({ code, reason }) => {
            why = `let out with ${code}`;
            return Effect.ignore(write(new Socket.CloseEvent(code, reason)));
          })
        : Effect.void;
      if (out()) return yield* closeLeft;
      // In order, from whichever fiber sends: past `outgoingMax` unread, the
      // client has stopped reading, and its connection ends. Written only
      // once the snapshot is, so no push comes before it.
      const outgoing = yield* Queue.unbounded<Uint8Array>();
      let queued = 0;
      const stalled = yield* Deferred.make<void>();
      let open = true;
      /** Throws on a value the codec can't carry, in the sender's turn. */
      const send = (frame: ToClient) => {
        if (!open || out()) return false;
        const bytes = written(frame);
        queued += bytes.length;
        Queue.offerUnsafe(outgoing, bytes);
        if (queued + raw.writableLength > outgoingMax) {
          open = false;
          Deferred.doneUnsafe(stalled, Effect.void);
        }
        return true;
      };
      // The server's calls of this client, by the number it gave each.
      const asked = new Map<number, Deferred.Deferred<unknown, CodedFailure>>();
      let nextAsk = 0;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          open = false;
          for (const waiting of asked.values())
            Deferred.doneUnsafe(waiting, Effect.fail(new ClientGone()));
        }),
      );
      const ask: Sides["ask"] = (path, args) =>
        Effect.suspend(() => {
          const id = nextAsk++;
          return Effect.gen(function* () {
            const answered = yield* Deferred.make<unknown, CodedFailure>();
            asked.set(id, answered);
            if (!send({ type: "call", id, path, args })) return yield* new ClientGone();
            return yield* Deferred.await(answered);
          }).pipe(
            // Given up here, it is given up on the client: its answer, late, is dropped.
            Effect.onInterrupt(() => Effect.sync(() => send({ type: "cancel", id }))),
            Effect.ensuring(Effect.sync(() => asked.delete(id))),
          );
        });
      /** When bytes of a message still coming in were last answered. */
      let arrivedAt = Number.NEGATIVE_INFINITY;
      if (ws) {
        /** Since when bytes came that no whole message, ping or pong has ended. */
        let since: number | undefined;
        // Before `ws` reads the same bytes, so what they end is ended after.
        raw.prependListener("data", () => {
          const now = performance.now();
          since ??= now;
          if (now - since < ARRIVING_MS) return;
          since = arrivedAt = now;
          // Any frame says the link is alive. This one is of an ask never
          // made, which every page passes over.
          send({ type: "cancel", id: nextAsk });
        });
        const ended = () => {
          since = undefined;
        };
        ws.on("ping", ended).on("pong", ended).on("message", ended);
      }
      const connection = yield* opened(connections, admitted, {
        send: (path, args) => send({ type: "push", path, args: [...args] }),
        ask,
      });

      // The snapshot, read after the connection is live, so a change after
      // it is pushed or called, and written before anything sent meanwhile.
      // A desk's holds no shape: its table is its own.
      const first =
        admitted.kind === "desk"
          ? { shape: [], reads: { ...(yield* admitted.snapshot) } }
          : { shape: shape(), reads: yield* door.snapshot(connection) };
      // Out while it was read, it is sent nothing.
      if (out()) return yield* closeLeft;
      // A client gone before it is ends here.
      if (Exit.isFailure(yield* Effect.exit(write(written({ type: "snapshot", ...first }))))) {
        why = "closed before its snapshot";
        return;
      }
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.flatMap(Queue.take(outgoing), (bytes) =>
            Effect.ensuring(
              write(bytes),
              Effect.sync(() => {
                queued -= bytes.length;
              }),
            ),
          ),
        ),
      );
      if (admitted.kind === "window") yield* admitted.snapshotSent;

      // This client's calls of the server, by the number it gave each.
      const calls = yield* FiberMap.make<number>();
      const answer = (id: number, answered: Answer) => {
        try {
          send(
            answered.ok
              ? { type: "reply", id, value: answered.value }
              : { type: "failed", id, failure: answered.failure },
          );
        } catch (error) {
          // A reply the codec can't carry is the server's bug.
          send({
            type: "failed",
            id,
            failure: { [IPC_FAILURE]: true, message: UNEXPECTED_MESSAGE },
          });
          return Effect.logError(`${id} couldn't be sent`, error);
        }
        return Effect.void;
      };
      const received = (frame: ToServer) =>
        Effect.gen(function* () {
          switch (frame.type) {
            case "call": {
              if (yield* FiberMap.has(calls, frame.id)) return yield* new FrameUnreadable();
              yield* FiberMap.run(
                calls,
                frame.id,
                door.dispatch(connection, frame.path, frame.args).pipe(
                  Effect.flatMap((answered) => answer(frame.id, answered)),
                  // Cancelled, or ended with its connection.
                  Effect.onInterrupt(() => answer(frame.id, door.stopped(frame.path))),
                ),
              );
              return;
            }
            case "cancel":
              return yield* FiberMap.remove(calls, frame.id);
            case "reply":
            case "failed": {
              // A reply to a call never made; one to a call given up is late.
              if (frame.id >= nextAsk) return yield* new FrameUnreadable();
              const waiting = asked.get(frame.id);
              if (waiting)
                Deferred.doneUnsafe(
                  waiting,
                  frame.type === "reply"
                    ? Effect.succeed(frame.value)
                    : Effect.fail(matterFailureOf(frame.failure)),
                );
            }
          }
        });

      // A device's page that said it shows, then says nothing for
      // `SILENT_MS`, is gone. One that last said it is hidden, or never said
      // it shows, says nothing more until it shows again: it is kept until
      // its socket closes. Asked when the limit is reached, so a presence
      // its handler took meanwhile counts, and the limit goes on from the last
      // bytes of a message still coming in.
      const heardWithin = (
        ms: number,
      ): Effect.Effect<Effect.Success<typeof pull>, ClientSilent | Socket.SocketError> =>
        Effect.timeoutOrElse(pull, {
          duration: ms,
          orElse: () => {
            if (!connection.presence().visible) return pull;
            const left = arrivedAt + SILENT_MS - performance.now();
            return left > 0 ? heardWithin(left) : Effect.fail(new ClientSilent());
          },
        });
      const next = admitted.kind === "device" ? heardWithin(SILENT_MS) : pull;
      const reading = Effect.forever(
        Effect.flatMap(next, (batch) =>
          Effect.forEach(
            batch,
            (data) =>
              Effect.flatMap(
                Effect.try({ try: () => readToServer(data), catch: () => new FrameUnreadable() }),
                received,
              ),
            { discard: true },
          ),
        ),
      );
      // The client closed: the scope ends its calls. A frame it can't have
      // sent closes it, and so do its not reading, a device's silence and
      // its leaving (unpaired, or Remote access off), each with its own code.
      yield* Effect.raceAllFirst([
        reading,
        Effect.andThen(Deferred.await(stalled), Effect.fail(new ClientStalled())),
        left ? closeLeft : Effect.never,
      ]).pipe(
        Effect.catchTag("FRAME_UNREADABLE", (unreadable) => {
          why = "sent a frame Matter can't read";
          return Effect.ignore(write(new Socket.CloseEvent(UNREADABLE_CLOSE, unreadable.code)));
        }),
        // A silent device's page closes as a stalled client's, by its own code.
        Effect.catchTag(["CLIENT_STALLED", "CLIENT_SILENT"], (ended) => {
          why = ended.code === "CLIENT_SILENT" ? "silent" : "stalled";
          return Effect.ignore(write(new Socket.CloseEvent(STALLED_CLOSE, ended.code)));
        }),
        Effect.catchIf(Socket.isSocketError, ({ reason }) => {
          why = reason._tag === "SocketCloseError" ? `closed with ${reason.code}` : "closed";
          return Effect.void;
        }),
        // Matter is quitting: its page doesn't reload into it.
        Effect.onInterrupt(() => {
          if (raw.destroyed) why = "cut off";
          return Effect.ignore(write(new Socket.CloseEvent(QUITTING_CLOSE, "MATTER_QUITTING")));
        }),
      );
    }),
  );

/** The connection `admitted` opens, for the scope this runs in: a window's,
 * whose presence is its window's; the desk's, the one its ticket, issued
 * once, lets in; or a device's, whose presence is what its page last said. */
const opened = (
  connections: Connections["Service"],
  admitted: Admitted,
  reach: Pick<Sides, "send" | "ask">,
) => {
  switch (admitted.kind) {
    case "window":
      return connections.open("window", {
        ...reach,
        presence: admitted.presence,
        report: () => {},
      });
    case "device": {
      let said = NO_SCREEN;
      return connections.open(
        { device: admitted.device },
        {
          ...reach,
          presence: () => said,
          report: (presence) => {
            said = presence;
          },
        },
      );
    }
    case "desk":
      return connections.open("desk", {
        send: () => false,
        presence: () => NO_SCREEN,
        report: () => {},
        ask: reach.ask,
      });
  }
};
