// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/desktop/src/preview/LoopbackTunnel.ts
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo, Server as NetServer } from "node:net";
import type { Duplex } from "node:stream";
import { createWebSocketStream, type WebSocket } from "@effect/platform-node/NodeWS";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { PRESENCE_PACE_MS } from "../contract/start.ts";
import { Connection, perConnection } from "../door/connection.ts";
import type { Answers } from "../door/dispatch.ts";
import { keepWebSocketAlive } from "../door/socket.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { loopbackPartition, loopbackUrl, portOf } from "../sdk/loopback.ts";
import { Computers } from "./computers.ts";
import { WebDesk } from "./desks.ts";
import { OwnPorts } from "./own-ports.ts";

/** What the listener forwards of a request's own headers: none that speak
 * to the proxy or of its connection, which each side keeps its own. */
const HOP = new Set([
  "proxy-authorization",
  "proxy-connection",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
]);
const passed = (headers: IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP.has(name)));

/** A carrier says it is there at the pace a device's page says its presence
 * at the door, while it is open, and terminates dead peers that stop answering
 * pings: an idle one (a hot-reload socket between two edits) stays open across
 * Tailscale Serve, and a dead one after sleep or disconnect ends cleanly. */
const keptOpen = (socket: WebSocket) => {
  keepWebSocketAlive(socket, PRESENCE_PACE_MS);
  return socket;
};

/** The computer a request's `Proxy-Authorization` names, when it carries
 * Matter's own credential and that computer's view shows now; none otherwise. */
const computerOf = (
  header: string | undefined,
  secret: Redacted.Redacted<string>,
  shows: (computer: string) => boolean,
): string | undefined => {
  if (!header?.startsWith("Basic ")) return undefined;
  const said = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  const colon = said.indexOf(":");
  if (colon < 0) return undefined;
  const given = Buffer.from(said.slice(colon + 1));
  const expected = Buffer.from(Redacted.value(secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  const computer = said.slice(0, colon);
  return shows(computer) ? computer : undefined;
};

/** Where a `CONNECT` asks to go, as Chromium writes it (`host:port`), when
 * that is written as loopback: its port. */
const connectPort = (authority: string | undefined): number | undefined => {
  const url = loopbackUrl(`http://${authority ?? ""}`);
  // A URL drops its scheme's own port: `localhost:80` reads as no port at all.
  return url && portOf(url);
};

const ASK =
  'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Matter"\r\nContent-Length: 0\r\n\r\n';
const FORBIDDEN = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n";
const UNREACHED = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";

/** The listener, with a way to end every carrier it holds (or one computer's):
 * a `CONNECT`'s socket is no longer the HTTP server's to close once it is a tunnel. */
export type LoopbackListener = Server & {
  readonly endCarriers: () => void;
  readonly endComputer: (computer: string) => void;
};

/** The carriers one listener holds open now, keyed by the computer each serves,
 * which end with their computer (`endComputer`) or with the listener (`end`). */
export const carriersOf = () => {
  /** How each carrier open now ends, mapped to the computer it serves. */
  const carriers = new Map<() => void, string>();
  return {
    /** `socket`, kept open while idle, ended by `ends` and with its computer or
     * the listener: the function that ends it, which forgets it. */
    opened: (socket: WebSocket | undefined, ends: () => void, computer = "") => {
      if (!socket) return undefined;
      keptOpen(socket);
      // Ended before or after its handshake, a socket says so here, not as a crash.
      socket.on("error", () => {});
      const end = () => {
        carriers.delete(end);
        ends();
        socket.terminate();
      };
      carriers.set(end, computer);
      socket.once("close", () => carriers.delete(end));
      return { socket, end };
    },
    endComputer: (computer: string) => {
      for (const [end, owner] of [...carriers]) if (owner === computer) end();
    },
    end: () => {
      for (const end of [...carriers.keys()]) end();
    },
  };
};

/**
 * The HTTP proxy a view's session goes through: on 127.0.0.1, it takes only
 * a request that carries Matter's own credential for a computer whose view
 * shows (407 otherwise), and only to an address written as loopback (403
 * otherwise): never one sent direct, never one sent elsewhere. Of the address
 * only its port goes on, through `tunnel` to that computer's loopback. An
 * ordinary request (`http:`) is forwarded on a tunnel of its own; a
 * `CONNECT`, which a WebSocket and `https:` take, is the tunnel itself. Each
 * carrier ends as its consumer leaves, whenever that is, and all of them as
 * the listener goes (`endCarriers`).
 */
export const loopbackProxy = (
  secret: Redacted.Redacted<string>,
  shows: (computer: string) => boolean,
  tunnel: (computer: string, port: number) => WebSocket | undefined,
): LoopbackListener => {
  const carriers = carriersOf();
  const opened = (computer: string, port: number, ends: () => void) =>
    carriers.opened(tunnel(computer, port), ends, computer);
  const server = createServer((request, response) => {
    const computer = computerOf(request.headers["proxy-authorization"], secret, shows);
    if (computer === undefined) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="Matter"' }).end();
      return;
    }
    const target = loopbackUrl(request.url ?? "");
    if (target?.protocol !== "http:") {
      response.writeHead(403).end();
      return;
    }
    // A top-level page that can't load gets no answer at all, so Chromium says
    // it failed to load and the view says why (`check`); a page's own
    // request gets 502, the page's own business.
    const topLevel = request.headers["sec-fetch-dest"] === "document";
    const unanswered = () => {
      if (topLevel) response.destroy();
      else response.writeHead(502).end();
    };
    const carrier = opened(computer, portOf(target), () => response.destroy());
    if (!carrier) return unanswered();
    const upstream = createWebSocketStream(carrier.socket);
    upstream.on("error", () => {});
    const forwarded = httpRequest(
      {
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers: passed(request.headers),
        createConnection: () => upstream,
      },
      (answer) => {
        // A 407 from the page's own server would read to Chromium as this
        // listener's ask, which main answers again and again.
        if (answer.statusCode === 407) {
          answer.resume();
          response.writeHead(502).end();
          return;
        }
        const headers = Object.fromEntries(
          Object.entries(answer.headers).filter(([name]) => !HOP.has(name)),
        );
        response.writeHead(answer.statusCode ?? 502, headers);
        answer.pipe(response);
      },
    );
    forwarded.on("error", () => {
      if (!response.headersSent) return unanswered();
      response.end();
    });
    // Answered or given up (an event stream the page closed): the carrier goes.
    response.once("close", () => {
      forwarded.destroy();
      carrier.end();
    });
    request.pipe(forwarded);
  });
  server.on("connect", (request: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    const computer = computerOf(request.headers["proxy-authorization"], secret, shows);
    if (computer === undefined) return void client.end(ASK);
    const port = connectPort(request.url);
    if (port === undefined) return void client.end(FORBIDDEN);
    const carrier = opened(computer, port, () => client.destroy());
    if (!carrier) return void client.end(UNREACHED);
    const { socket } = carrier;
    // Given up from its first moment, before that computer answers too.
    client.once("close", carrier.end);
    // Refused before it opened (nothing listening there): said as Chromium reads it.
    const unopened = () => client.end(UNREACHED);
    socket.once("unexpected-response", unopened).once("error", unopened);
    socket.once("open", () => {
      socket.off("error", unopened).off("unexpected-response", unopened);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const stream = createWebSocketStream(socket);
      stream.on("error", () => client.destroy());
      if (head.length > 0) stream.write(head);
      stream.pipe(client).pipe(stream);
    });
  });
  // An upgrade written whole goes nowhere: Chromium sends a WebSocket as a `CONNECT`.
  server.on("upgrade", (_request, socket: Duplex) => socket.end(FORBIDDEN));
  return Object.assign(server, {
    endCarriers: carriers.end,
    endComputer: carriers.endComputer,
  });
};

/** What Matter's page asks of the views: one shows, one went; each view a
 * connection showed goes with it as it ends. */
export const registerLoopbackIpc = (answer: Answers<never>["answer"]) =>
  Effect.gen(function* () {
    const views = yield* LoopbackProxy;
    const viewers = yield* perConnection<string | undefined>(
      () => undefined,
      (connection) => (connection === undefined ? Effect.void : views.gone(connection)),
    );
    answer("matter.loopback.show", (computer) =>
      Effect.gen(function* () {
        const asker = (yield* Connection).id;
        yield* viewers.modify(() => [undefined, asker] as const);
        return yield* views.show(asker, computer);
      }),
    );
    answer("matter.loopback.check", (computer, url) => views.check(computer, url));
    answer("matter.loopback.hide", (computer) =>
      Effect.flatMap(Connection, (connection) => views.hide(connection.id, computer)),
    );
  });

/** No view of that computer's `localhost` can show: it isn't added here, or
 * it is turned off. */
export class LoopbackUnreachable extends matterFailure<LoopbackUnreachable>()(
  "LOOPBACK_UNREACHABLE",
  {
    message: "Matter can't reach that computer: it isn't added here, or it's turned off.",
    guidance: "Turn it on in Settings → Connections, then try again.",
  },
) {}

/** Who and where a page didn't load, as its failure says it. */
const where = { computer: Schema.String, address: Schema.String };

/** A listener here couldn't start, as with no file left to open. */
export class LoopbackNoPort extends matterFailure<LoopbackNoPort>()("LOOPBACK_NO_PORT", {
  fields: { cause: Schema.Defect() },
  message: "Matter couldn't open a connection on this computer.",
  guidance: "Close some apps, then try again.",
}) {}

/** `server` listening on 127.0.0.1, at a port the system picks, or let go
 * with why it couldn't. A connection it can't take later is that one's alone. */
export const started = (server: NetServer) =>
  Effect.callback<number, LoopbackNoPort>((resume) => {
    const failed = (cause: Error) => {
      server.close();
      resume(Effect.fail(new LoopbackNoPort({ cause })));
    };
    server.on("error", () => {}).once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", failed);
      resume(Effect.succeed((server.address() as AddressInfo).port));
    });
  });

/** That computer doesn't answer: it is off, away, or its Matter can't be reached. */
export class LoopbackAway extends matterFailure<LoopbackAway>()("LOOPBACK_AWAY", {
  fields: where,
  message: ({ computer }) => `Matter can't reach ${computer} right now.`,
  guidance: "Try again once it's on and connected.",
}) {}

/** Nothing listens at that port there: its dev server isn't running. */
class LoopbackNothingAnswers extends matterFailure<LoopbackNothingAnswers>()(
  "LOOPBACK_NOTHING_ANSWERS",
  {
    fields: where,
    message: ({ computer, address }) => `Nothing answers at ${computer}'s ${address}.`,
    guidance: "Start its dev server there, then try again.",
  },
) {}

/** That port is one of Matter's own there, which no carrier reaches. */
class LoopbackRefused extends matterFailure<LoopbackRefused>()("LOOPBACK_REFUSED", {
  fields: where,
  message: ({ computer, address }) => `${computer} keeps ${address} to Matter itself.`,
}) {}

/** This computer holds as many connections there as that computer allows. */
export class LoopbackBusy extends matterFailure<LoopbackBusy>()("LOOPBACK_BUSY", {
  fields: where,
  message: ({ computer }) => `${computer} has too many connections open from here.`,
  guidance: "Close some of its pages here, then try again.",
}) {}

/** Why a view's page can't load. */
export type LoopbackFailure =
  | LoopbackUnreachable
  | LoopbackAway
  | LoopbackNothingAnswers
  | LoopbackRefused
  | LoopbackBusy;

/** How that computer's route answered a carrier's handshake (`loopbackRoute`):
 * opened, refused with a status, or not at all. */
export const reached = (socket: WebSocket | undefined) =>
  Effect.callback<"open" | number | "away">((resume) => {
    if (!socket) return resume(Effect.succeed("away"));
    socket.on("error", () => {});
    socket.once("open", () => {
      socket.close();
      resume(Effect.succeed("open"));
    });
    socket.once("unexpected-response", (_request, response) => {
      socket.terminate();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    socket.once("error", () => resume(Effect.succeed("away")));
    return Effect.sync(() => socket.terminate());
  });

/** Computer `id`, added here and on: where a view or a forward may reach. */
export const reachable = (computers: Computers["Service"], id: string) =>
  Effect.gen(function* () {
    const found = (yield* Effect.orElseSucceed(computers.listed, () => [])).find(
      (each) => each.id === id,
    );
    return found && !found.off ? found : yield* new LoopbackUnreachable();
  });

/** One view shown on connection `asker`'s page of computer `computer`'s loopback. */
interface Shown {
  readonly asker: string;
  readonly computer: string;
}

/**
 * The views on this computer of other computers' `localhost`: their one
 * listener (`loopbackProxy`), there only while at least one shows, and each
 * computer's session in the shell routed through it while a view of it shows.
 * The credential it takes is made as Matter starts and held in memory, here
 * and in the shell alone (`DoorReach.loopback`): it reaches no page, file or log.
 */
export class LoopbackProxy extends Context.Service<
  LoopbackProxy,
  {
    readonly secret: Redacted.Redacted<string>;
    /** A view of `computer`'s loopback shows on connection `asker`'s page:
     * answered with its session's partition once the shell routes it. */
    readonly show: (
      asker: string,
      computer: string,
    ) => Effect.Effect<string, LoopbackUnreachable | LoopbackNoPort>;
    /** That view went. */
    readonly hide: (asker: string, computer: string) => Effect.Effect<void>;
    /** Whether a page at `url` on `computer`'s loopback can load now, by one
     * carrier's handshake there: why not, by that computer's name and the
     * address, which the view says in place of the page. */
    readonly check: (computer: string, url: string) => Effect.Effect<void, LoopbackFailure>;
    /** Connection `asker` ended: each view it showed went with it. */
    readonly gone: (asker: string) => Effect.Effect<void>;
  }
>()("@matter/LoopbackProxy") {
  static readonly layer = Layer.effect(
    LoopbackProxy,
    Effect.gen(function* () {
      const computers = yield* Computers;
      const desk = yield* WebDesk;
      const own = yield* OwnPorts;
      const scope = yield* Effect.scope;
      const secret = Redacted.make(randomBytes(32).toString("base64url"), {
        label: "loopback credential",
      });
      const shown = yield* Ref.make<readonly Shown[]>([]);
      /** The listener while a view shows: its scope, its port, and how to end one computer's carriers. */
      const listening = yield* Ref.make<
        | {
            readonly scope: Scope.Closeable;
            readonly port: number;
            readonly endComputer: (computer: string) => void;
          }
        | undefined
      >(undefined);
      // One change at a time, so the listener and the routes follow the views in order.
      const lane = yield* Semaphore.make(1);
      const shows = (computer: string) =>
        Ref.getUnsafe(shown).some((view) => view.computer === computer);

      const listen = Effect.gen(function* () {
        const open = yield* Ref.get(listening);
        if (open) return open.port;
        const opened = yield* Scope.fork(scope);
        const server = loopbackProxy(secret, shows, computers.loopback);
        const port = yield* Scope.provide(
          Effect.acquireRelease(started(server), () =>
            Effect.callback<void>((resume) => {
              server.endCarriers();
              server.closeAllConnections();
              server.close(() => resume(Effect.void));
            }),
          ),
          opened,
        ).pipe(Effect.onError(() => Scope.close(opened, Exit.void)));
        yield* Scope.provide(own.hold(port), opened);
        yield* Ref.set(listening, { scope: opened, port, endComputer: server.endComputer });
        return port;
      });

      /** What follows views going: a computer none shows has its carriers ended
       * and is routed no more, and with none at all the listener closes. */
      const went = (before: readonly Shown[]) =>
        Effect.gen(function* () {
          const now = yield* Ref.get(shown);
          const left = new Set(before.map((view) => view.computer));
          for (const view of now) left.delete(view.computer);
          const open = yield* Ref.get(listening);
          for (const computer of left) {
            open?.endComputer(computer);
            yield* Effect.ignore(desk.loopback({ computer, port: null }));
          }
          if (now.length === 0 && open) {
            yield* Ref.set(listening, undefined);
            yield* Scope.close(open.scope, Exit.void);
          }
        });

      // A computer turned off, removed, or gone away: end its active carriers immediately
      // so HMR/WebSocket tunnels don't stay open or hang behind a dead route.
      yield* computers.heard((view) => {
        if (!view.ok) return;
        const active = new Set(view.computers.filter((c) => !c.off).map((c) => c.id));
        const open = Ref.getUnsafe(listening);
        if (!open) return;
        for (const computer of new Set(Ref.getUnsafe(shown).map((each) => each.computer)))
          if (!active.has(computer)) open.endComputer(computer);
      });
      yield* computers.wentAway((computer) => {
        Ref.getUnsafe(listening)?.endComputer(computer);
      });

      return LoopbackProxy.of({
        secret,
        show: (asker, computer) =>
          lane.withPermit(
            Effect.gen(function* () {
              yield* reachable(computers, computer);
              const port = yield* listen;
              if (!shows(computer))
                yield* desk
                  .loopback({ computer, port })
                  .pipe(
                    Effect.catch(() =>
                      Effect.andThen(went(Ref.getUnsafe(shown)), new LoopbackUnreachable()),
                    ),
                  );
              yield* Ref.update(shown, (all) => [...all, { asker, computer }]);
              return loopbackPartition(computer);
            }),
          ),
        check: (computer, url) =>
          Effect.gen(function* () {
            const address = loopbackUrl(url);
            if (!address) return;
            const found = yield* reachable(computers, computer);
            const said = { computer: found.name, address: address.host };
            const answer = yield* reached(computers.loopback(computer, portOf(address)));
            if (answer === "open") return;
            if (answer === 502) return yield* new LoopbackNothingAnswers(said);
            if (answer === 403) return yield* new LoopbackRefused(said);
            if (answer === 429) return yield* new LoopbackBusy(said);
            return yield* new LoopbackAway(said);
          }),
        hide: (asker, computer) =>
          lane.withPermit(
            Effect.gen(function* () {
              const before = yield* Ref.get(shown);
              const at = before.findIndex(
                (view) => view.asker === asker && view.computer === computer,
              );
              if (at < 0) return;
              yield* Ref.set(shown, [...before.slice(0, at), ...before.slice(at + 1)]);
              yield* went(before);
            }),
          ),
        gone: (asker) =>
          lane.withPermit(
            Effect.gen(function* () {
              const before = yield* Ref.get(shown);
              yield* Ref.set(
                shown,
                before.filter((view) => view.asker !== asker),
              );
              yield* went(before);
            }),
          ),
      });
    }),
  );
}
