// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/preview/PreviewTunnel.ts
import type { IncomingMessage } from "node:http";
import type { Socket as NetSocket } from "node:net";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import { NOT_PAIRED_HEADER } from "../contract/computer-paths.ts";
import { PRESENCE_PACE_MS } from "../contract/start.ts";
import { installationSchema } from "../sdk/quark-id.ts";
import type { Device } from "./devices.ts";
import { CLOSED } from "./session.ts";
import { keepWebSocketAlive, type Leaving, upgradedSocket } from "./socket.ts";

/** The most connections one device holds open at once: a dev page's
 * requests and sockets, never a flood of dials into this computer. */
export const LOOPBACK_OPEN_MAX = 64;
/** How long a dial of one address may take before the next is tried. */
const CONNECT_MS = 5_000;
/** The most a slow device leaves unread here before this side stops reading,
 * beside what the system holds of each connection on the way: little, so a
 * server that drops what its reader can't keep up with (a screen's stream)
 * hears of a slow link sooner. A download is as fast at it as at 1 MiB. */
const UNREAD_MAX = 64 * 1024;

/** A device the door let in by its session. */
interface Paired {
  readonly device: Device;
  readonly token: string;
}

/** What the route asks of the door: who asks, when they are let out, and
 * which ports are Matter's own here. */
export interface LoopbackReach {
  /** The device a request is, by its session; `CLOSED` while Remote access is off. */
  readonly paired: (headers: Headers) => Paired | typeof CLOSED | undefined;
  /** Done once `paired` is let out: unpaired, or Remote access turned off. */
  readonly leaves: (
    paired: Paired,
  ) => Effect.Effect<Deferred.Deferred<Leaving>, never, Scope.Scope>;
  /** Every port a listener of Matter's holds on this computer now. */
  readonly own: Effect.Effect<ReadonlySet<number>>;
  /** The end of the offer of `port` that installation's run makes now; none
   * when it makes none (`LoopbackOffers`). */
  readonly offered: (
    installation: string,
    port: number,
  ) => Effect.Effect<Deferred.Deferred<void> | undefined>;
}

/** What a request asks for: `port`, a whole number of a TCP port, and the
 * quark's `installation` whose run must offer it, when it is for a window of
 * that quark; nothing else, and neither twice. */
const askedOf = (url: URL) => {
  const { port, installation, ...rest } = Object.fromEntries(url.searchParams);
  if (Object.keys(rest).length > 0 || url.searchParams.size > (installation === undefined ? 1 : 2))
    return undefined;
  if (port === undefined || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65_535)
    return undefined;
  if (installation !== undefined && !Schema.is(installationSchema)(installation)) return undefined;
  return { port: Number(port), installation };
};

/** A slow device: wait until the TCP socket under its WebSocket drains. */
const drained = (connection: NetSocket) =>
  Effect.callback<void>((resume) => {
    if (connection.writableLength <= UNREAD_MAX || connection.destroyed) return resume(Effect.void);
    const done = () => {
      connection.off("drain", done).off("close", done);
      resume(Effect.void);
    };
    connection.on("drain", done).on("close", done);
    return Effect.sync(() => connection.off("drain", done).off("close", done));
  });

const pump = Effect.fnUntraced(function* (
  pull: Effect.Effect<readonly [Uint8Array, ...Uint8Array[]], Socket.SocketError>,
  writer: Socket.Writer,
  backpressure: Effect.Effect<void> = Effect.void,
) {
  while (true) {
    yield* writer.writeAll(yield* pull);
    yield* backpressure;
  }
});

/** This computer's own loopback at `port`, dialled by number: 127.0.0.1, then ::1. */
const dial = (port: number) => {
  // The socket opens as it is first read: each address is read here.
  const at = (host: string) =>
    Effect.gen(function* () {
      const socket = yield* NodeSocket.makeNet({ host, port, openTimeout: CONNECT_MS });
      return { pull: yield* Socket.readerBytes(socket), writer: yield* socket.writer };
    });
  return Effect.catch(at("127.0.0.1"), () => at("::1"));
};

const answer = (status: number, headers: Record<string, string> = {}) =>
  HttpServerResponse.empty({ status, headers: { "cache-control": "no-store", ...headers } });

/**
 * `GET /computer/loopback?port=N` upgraded to a WebSocket that carries one
 * TCP connection's bytes to this computer's own loopback at port N: so
 * Matter's window on another of the person's computers shows this one's
 * `localhost` pages. Only a paired device's session asks it (404 with
 * Matter's not-paired word otherwise, 503 while Remote access is off), and
 * only a computer's: a device whose record carries no computer's ID (a
 * phone's page, any browser's) is refused 403, never told it is unpaired,
 * which it isn't. That ID is the device's own word at pairing, so
 * this keeps out pages that never said one, not a page's script that does. A
 * port one of this Matter's own listeners holds here is refused (403), so
 * the carrier never reaches this Matter itself, nor a second hop through its
 * listener for views. With `&installation=I` it is for a window of that
 * quark, and only a port its run offers here now is carried (403), and no
 * longer than it offers it. At most `most` open per device (429). The connection is dialled
 * before the upgrade, so nothing listening there fails the handshake (502),
 * and it ends, or is refused while it opens, as its device is let out.
 */
export const loopbackRoute = (reach: LoopbackReach, most = LOOPBACK_OPEN_MAX) => {
  const open = new Map<string, number>();
  return (request: HttpServerRequest.HttpServerRequest, url: URL) =>
    Effect.gen(function* () {
      const asked = askedOf(url);
      if (asked === undefined) return answer(400);
      const { port, installation } = asked;
      const paired = reach.paired(new Headers(request.headers));
      if (paired === CLOSED) return answer(503);
      if (paired === undefined) return answer(404, { [NOT_PAIRED_HEADER]: "1" });
      if (paired.device.computer === undefined) return answer(403);
      if ((yield* reach.own).has(port)) return answer(403);
      const offer =
        installation === undefined ? undefined : yield* reach.offered(installation, port);
      if (installation !== undefined && offer === undefined) return answer(403);
      const id = paired.device.id;
      const holds = open.get(id) ?? 0;
      if (holds >= most) return answer(429);
      open.set(id, holds + 1);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          const left = (open.get(id) ?? 1) - 1;
          if (left > 0) open.set(id, left);
          else open.delete(id);
        }),
      );
      // Heard before the dial: one let out meanwhile is out all the same.
      const leaves = yield* reach.leaves(paired);
      const carried = Effect.gen(function* () {
        const upstream = yield* Effect.option(dial(port));
        if (upstream._tag === "None") return answer(502);
        const client = yield* request.upgrade;
        const writer = yield* client.writer;
        // Acquire the reader first: `Socket.fromWebSocket` runs `wss.handleUpgrade`
        // (and registers the `DoorSocket` for `raw`) lazily on reader acquisition.
        const reader = yield* Socket.readerBytes(client);
        const raw = (request.source as IncomingMessage).socket;
        const ws = upgradedSocket(raw);
        if (ws) {
          const stopHeartbeat = keepWebSocketAlive(ws, PRESENCE_PACE_MS);
          yield* Effect.addFinalizer(() => Effect.sync(stopHeartbeat));
        }
        yield* Effect.raceFirst(
          pump(upstream.value.pull, writer, drained(raw)),
          pump(reader, upstream.value.writer),
        ).pipe(Effect.ignoreCause);
        return HttpServerResponse.empty();
      }).pipe(Effect.scoped);
      // Over all of it, the dial and the upgrade too: ended before the upgrade
      // it is refused, and the answer is nobody's once it is upgraded.
      const ended = Effect.raceFirst(
        Effect.as(Deferred.await(leaves), answer(503)),
        offer ? Effect.as(Deferred.await(offer), answer(403)) : Effect.never,
      );
      return yield* Effect.raceFirst(ended, carried);
    }).pipe(
      Effect.scoped,
      // The handshake or a socket failed before anything was carried.
      Effect.catch(() => Effect.succeed(answer(502))),
    );
};
