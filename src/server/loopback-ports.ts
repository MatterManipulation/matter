import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:net";
import { createWebSocketStream, type WebSocket } from "@effect/platform-node/NodeWS";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { type Connection, perConnection } from "../door/connection.ts";
import type { Answers } from "../door/dispatch.ts";
import { LOOPBACK_OPEN_MAX } from "../door/loopback.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { Computers } from "./computers.ts";
import {
  carriersOf,
  LoopbackAway,
  LoopbackBusy,
  type LoopbackNoPort,
  type LoopbackUnreachable,
  reachable,
  reached,
  started,
} from "./loopback-proxy.ts";
import { OwnPorts } from "./own-ports.ts";

/** The most forwards one page holds at once, those still opening counted:
 * four times the screens a full stage shows, and each is a listener here that
 * stays while its page says so, never one left open for every ask. */
export const FORWARDS_MAX = 16;

/** The page holds as many forwards as it may (`FORWARDS_MAX`). */
class LoopbackTooMany extends matterFailure<LoopbackTooMany>()("LOOPBACK_TOO_MANY", {
  message: "Too much from your other computers shows here at once.",
  guidance: "Close some of it, then try again.",
}) {}

/** Nothing is carried of that port there: its quark's run offers it no more,
 * or its server stopped. */
class LoopbackStopped extends matterFailure<LoopbackStopped>()("LOOPBACK_STOPPED", {
  fields: { computer: Schema.String, address: Schema.String },
  message: ({ computer }) => `Nothing on ${computer} answers this window.`,
  guidance: "Try again.",
}) {}

/** Why a port of another computer's loopback isn't carried here. */
type ForwardFailure =
  | LoopbackUnreachable
  | LoopbackAway
  | LoopbackStopped
  | LoopbackBusy
  | LoopbackNoPort
  | LoopbackTooMany;

/** How that computer's route answers a carrier past what this computer may
 * hold open there (`LOOPBACK_OPEN_MAX`). */
const TOO_MANY = 429;

/** Why a carrier's handshake was refused as it was (`loopbackRoute`). */
const refusalOf = (
  answer: number | "away",
  said: { readonly computer: string; readonly address: string },
): ForwardFailure => {
  if (answer === 502 || answer === 403) return new LoopbackStopped(said);
  if (answer === TOO_MANY) return new LoopbackBusy(said);
  return new LoopbackAway(said);
};

/**
 * A listener here for one port of another computer's loopback, not yet
 * listening: each connection is one carrier (`tunnel`), its bytes as they
 * are, ended as either side leaves and all of them by `endCarriers`. It asks
 * for no credential, so any program here reaches what that port serves, which
 * authenticates each connection itself. `refused` hears a carrier that
 * computer didn't open, which its connection ends with.
 */
const forwarding = (
  tunnel: () => WebSocket | undefined,
  refused: (answer: number | "away") => void,
): Server & { readonly endCarriers: () => void } => {
  const carriers = carriersOf();
  const server = createServer({ noDelay: true }, (client) => {
    client.on("error", () => client.destroy());
    const unopened = (answer: number | "away") => {
      // It left before that computer answered: no word of that computer's.
      if (client.destroyed) return;
      client.destroy();
      refused(answer);
    };
    const carrier = carriers.opened(tunnel(), () => client.destroy());
    if (!carrier) return unopened("away");
    const { socket } = carrier;
    client.once("close", carrier.end);
    const away = () => unopened("away");
    socket.once("error", away);
    socket.once("unexpected-response", (_request, response) => unopened(response.statusCode ?? 0));
    socket.once("open", () => {
      socket.off("error", away);
      const stream = createWebSocketStream(socket);
      stream.on("error", () => client.destroy());
      // What that computer sent last still reaches the client.
      socket.once("close", () => client.destroySoon());
      stream.pipe(client).pipe(stream);
    });
  });
  server.maxConnections = LOOPBACK_OPEN_MAX;
  return Object.assign(server, { endCarriers: carriers.end });
};

/** What Matter's page asks of the forwards. */
export const registerForwardIpc = (answer: Answers<never>["answer"]) =>
  Effect.map(LoopbackPorts, (ports) => {
    answer("matter.loopback.forward", (computer, installation, port) =>
      ports.forward(computer, installation, port),
    );
    answer("matter.loopback.forwardEnds", (id) => ports.ends(id));
    answer("matter.loopback.unforward", (id) => ports.unforward(id));
  });

const without = <A>(all: ReadonlyMap<string, A>, id: string): ReadonlyMap<string, A> =>
  new Map([...all].filter(([each]) => each !== id));

/** One port of computer `computer`'s loopback carried here. */
interface Forward {
  readonly computer: string;
  /** Who and where it reaches, as its failure says it. */
  readonly said: { readonly computer: string; readonly address: string };
  /** Its listener's, and all it carries. */
  readonly scope: Scope.Closeable;
  /** Done as it ends: let go, or why it ended by itself. */
  readonly ended: Deferred.Deferred<void, ForwardFailure>;
}

/**
 * The ports of other computers' loopback carried here for Matter's windows
 * (`useLoopbackPort`): each a listener on 127.0.0.1, at a port the system
 * picks, for one port of one computer that a quark's run there offers, held
 * by the connection whose page asked for it, at most `FORWARDS_MAX` each. It
 * closes, ending what it carries, as the page lets it go, as that connection
 * ends, as its computer is turned off or removed here, as this server learns
 * that computer is away (it unpaired this one, say), as that computer refuses
 * a connection through it (nothing offered or listening there any more), and
 * as Matter quits. What that computer carries is its route's to decide, the
 * run's own offer alone (`loopbackRoute`, `LoopbackOffers`), and
 * this computer's own carrier route never reaches a listener here
 * (`OwnPorts`). It takes a port, never a host, and only Matter's own window
 * asks: no tool, no quark's process and no paired device reaches this.
 */
export class LoopbackPorts extends Context.Service<
  LoopbackPorts,
  {
    /** Carries port `port` of computer `computer`'s loopback here, which the
     * run of quark `installation` there offers, at the port answered, once
     * that computer opens a connection there. */
    readonly forward: (
      computer: string,
      installation: string,
      port: number,
    ) => Effect.Effect<{ readonly id: string; readonly port: number }, ForwardFailure, Connection>;
    /** Answers once the asking connection's forward `id` was let go, or with
     * why it ended by itself, then or before. */
    readonly ends: (id: string) => Effect.Effect<void, ForwardFailure, Connection>;
    /** Lets the asking connection's forward `id` go. */
    readonly unforward: (id: string) => Effect.Effect<void, never, Connection>;
  }
>()("@matter/LoopbackPorts") {
  static readonly layer = Layer.effect(
    LoopbackPorts,
    Effect.gen(function* () {
      const computers = yield* Computers;
      const own = yield* OwnPorts;
      const scope = yield* Effect.scope;
      const run = yield* FiberSet.makeRuntime<never>();

      /** Ends `forward` as `how`: the first end is the one said. */
      const end = (forward: Forward, how: Exit.Exit<void, ForwardFailure>) =>
        Effect.andThen(Deferred.done(forward.ended, how), Scope.close(forward.scope, Exit.void));
      const letGo = (forward: Forward) => end(forward, Exit.void);

      /** Each page's, by ID, from before it opens. */
      const forwards = yield* perConnection<ReadonlyMap<string, Forward>>(
        () => new Map(),
        (held) => Effect.forEach(held.values(), letGo, { discard: true }),
      );
      /** Every forward `goesOn` refuses now ends as it says. */
      const sweep = (goesOn: (forward: Forward) => Effect.Effect<unknown, ForwardFailure>) =>
        run(
          Effect.gen(function* () {
            for (const [, held] of yield* forwards.all)
              for (const forward of held.values())
                yield* goesOn(forward).pipe(Effect.catch((why) => end(forward, Exit.fail(why))));
          }),
        );
      // A computer turned off or removed here: its forwards end with it.
      yield* computers.heard(() => void sweep(({ computer }) => reachable(computers, computer)));
      // One this server learned is away, as when it unpaired this one.
      yield* computers.wentAway(
        (id) =>
          void sweep(({ computer, said }) =>
            computer === id ? Effect.fail(new LoopbackAway(said)) : Effect.void,
          ),
      );

      /** `server` listening on 127.0.0.1 in `scope`, at a port Matter's own. */
      const listen = (server: ReturnType<typeof forwarding>) =>
        Effect.gen(function* () {
          const port = yield* Effect.acquireRelease(
            started(server),
            // In this turn: no connection is taken after it.
            () =>
              Effect.sync(() => {
                server.close();
                server.endCarriers();
              }),
          );
          yield* own.hold(port);
          return port;
        });

      return LoopbackPorts.of({
        forward: Effect.fn("LoopbackPorts.forward")(function* (
          computer: string,
          installation: string,
          port: number,
        ) {
          const found = yield* reachable(computers, computer);
          const said = { computer: found.name, address: `localhost:${port}` };
          const id = randomUUID();
          const forward: Forward = {
            computer,
            said,
            scope: yield* Scope.fork(scope),
            ended: yield* Deferred.make<void, ForwardFailure>(),
          };
          const room = yield* forwards.modify((held) =>
            held.size < FORWARDS_MAX ? [true, new Map([...held, [id, forward]])] : [false, held],
          );
          if (!room) return yield* Effect.andThen(letGo(forward), new LoopbackTooMany());
          const tunnel = () => computers.loopback(computer, port, installation);
          const server = forwarding(tunnel, (answer) => {
            // Too many for now: what streams streams on.
            if (answer !== TOO_MANY) run(end(forward, Exit.fail(refusalOf(answer, said))));
          });
          const opened = Effect.gen(function* () {
            const answered = yield* reached(tunnel());
            if (answered !== "open") return yield* refusalOf(answered, said);
            return { id, port: yield* Scope.provide(listen(server), forward.scope) };
          });
          // Ended while it opens, as any forward is, it never opens.
          const ended = Effect.andThen(Deferred.await(forward.ended), Effect.never);
          return yield* Effect.raceFirst(ended, opened).pipe(
            Effect.onError(() =>
              Effect.andThen(
                letGo(forward),
                forwards.modify((held) => [undefined, without(held, id)]),
              ),
            ),
          );
        }),
        ends: Effect.fn("LoopbackPorts.ends")(function* (id: string) {
          const forward = (yield* forwards.own).get(id);
          if (forward) yield* Deferred.await(forward.ended);
        }),
        unforward: Effect.fn("LoopbackPorts.unforward")(function* (id: string) {
          const forward = yield* forwards.modify((held) => [held.get(id), without(held, id)]);
          if (forward) yield* letGo(forward);
        }),
      });
    }),
  );
}
