import { createServer as createHttpServer } from "node:http";
import { connect, createServer, Server, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { WebSocket } from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { vi } from "vitest";
import type { ComputersView, ReachedComputer } from "../src/contract/computers.ts";
import { Connection } from "../src/door/connection.ts";
import type { Device, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { loopbackRoute } from "../src/door/loopback.ts";
import { leftOf, pairedBy, sessionCookieName } from "../src/door/session.ts";
import { listeners } from "../src/listeners.ts";
import { Computers } from "../src/server/computers.ts";
import { FORWARDS_MAX, LoopbackPorts } from "../src/server/loopback-ports.ts";
import { OwnPorts } from "../src/server/own-ports.ts";
import { served } from "./served-door.ts";

const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
const LAPTOP = "1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b";
const ORIGIN = "https://studio.example.ts.net:4000";
const TOKEN = "mac-on-studio";
/** The installation of the quark whose run there offers the port. */
const RUN = "devices-1";
const DEVICE_TOKEN = "the-device-view's-token";

/** Studio: its door with the real route, the Mac paired there until `unpair`. */
const studio = (own: readonly number[] = [], most?: number) =>
  Effect.promise(async () => {
    const unpaired = listeners<string>();
    let paired = true;
    // Every port is offered by its run, until `withdraw`.
    let gone: Deferred.Deferred<void> | undefined = Deferred.makeUnsafe<void>();
    const offer = () => gone;
    const devices = {
      address: () => 4000,
      whose: (token: string) =>
        paired && token === TOKEN
          ? ({ id: "mac", name: "Matter on mac", origin: ORIGIN, computer: LAPTOP } as Device)
          : undefined,
      open: () => true,
      unpaired: unpaired.heard,
      off: listeners<void>().heard,
    } as unknown as Devices["Service"];
    const door = await served(
      makeDoor<never>(() => {}),
      undefined,
      undefined,
      false,
      {
        loopback: loopbackRoute(
          {
            paired: (headers) => pairedBy(headers, devices),
            leaves: (each) => leftOf(devices, each),
            own: Effect.succeed(new Set(own)),
            offered: (installation) =>
              Effect.sync(() => (installation === RUN ? offer() : undefined)),
          },
          most,
        ),
      },
    );
    return {
      port: door.port,
      unpair: () => {
        paired = false;
        unpaired.tellNow("mac");
      },
      withdraw: () => {
        if (gone) Deferred.doneUnsafe(gone, Effect.void);
        gone = undefined;
      },
    };
  });

/** A server of a quark's there, which takes only its own token: a page, and
 * a stream that never ends by itself. */
const streaming = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = createHttpServer((request, response) => {
      const token = new URL(request.url ?? "/", "http://x").searchParams.get("token");
      if (token !== DEVICE_TOKEN) return void response.writeHead(403).end();
      response.writeHead(200);
      response.write("frame");
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    return { server, port: (server.address() as { port: number }).port };
  }),
  ({ server }) =>
    Effect.sync(() => {
      server.closeAllConnections();
      server.close();
    }),
);

/** The Mac's own: studio added and laptop off, changed as the test says;
 * what it dials on studio counted. */
const mac = (door: number) =>
  Effect.gen(function* () {
    const changed = listeners<ComputersView>();
    const wentAway = listeners<string>();
    let computers: readonly ReachedComputer[] = [
      { id: STUDIO, name: "studio", origin: ORIGIN } as ReachedComputer,
      { id: LAPTOP, name: "laptop", origin: ORIGIN, off: true } as ReachedComputer,
    ];
    const dialled: number[] = [];
    const stands = {
      listed: Effect.sync(() => computers),
      heard: changed.heard,
      wentAway: wentAway.heard,
      loopback: (id: string, port: number, installation?: string) => {
        if (!computers.some((each) => each.id === id && !each.off)) return undefined;
        dialled.push(port);
        return new WebSocket(
          `ws://127.0.0.1:${door}/computer/loopback?port=${port}${installation ? `&installation=${installation}` : ""}`,
          {
            headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
          },
        );
      },
    } as unknown as Computers["Service"];
    const scope = yield* Effect.scope;
    const server = yield* Scope.fork(scope);
    const context = yield* Scope.provide(
      Layer.build(
        LoopbackPorts.layer.pipe(
          Layer.provideMerge(OwnPorts.layer),
          Layer.provide(Layer.succeed(Computers, stands)),
        ),
      ),
      server,
    );
    return {
      ports: Context.get(context, LoopbackPorts),
      own: Context.get(context, OwnPorts).now,
      dialled,
      become: (next: readonly ReachedComputer[]) => {
        computers = next;
        changed.tellNow({ ok: true, computers: next });
      },
      now: () => computers,
      /** The server learned that computer is away: its page's connection there ended. */
      away: (id: string) => wentAway.tellNow(id),
      /** Matter's quit, as the layer's scope ends. */
      quit: Scope.close(server, Exit.void),
    };
  });

/** A window's page's connection, until `end`. */
const page = Effect.gen(function* () {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const connection = yield* Scope.provide(
    Connection.make("window", {
      send: () => true,
      ask: () => Effect.never,
      presence: () => ({ visible: true, focused: true }),
      report: () => {},
    }),
    scope,
  );
  return { connection, end: Scope.close(scope, Exit.void) };
});
const on = (asker: { readonly connection: Connection["Service"] }) =>
  Effect.provideService(Connection, asker.connection);

const listens = (port: number, host = "127.0.0.1") =>
  Effect.promise(
    () =>
      new Promise<boolean>((resolve) => {
        const socket = connect(port, host, () => {
          socket.destroy();
          resolve(true);
        });
        socket.on("error", () => resolve(false));
      }),
  );

/** A live stream through the forward: its status line, and its end. */
const stream = (port: number, token = DEVICE_TOKEN) =>
  Effect.promise(
    () =>
      new Promise<{ status: string; socket: Socket; ended: Promise<void> }>((resolve) => {
        const socket = connect(port, "127.0.0.1", () =>
          socket.write(`GET /?token=${encodeURIComponent(token)} HTTP/1.1\r\nHost: x\r\n\r\n`),
        );
        const ended = new Promise<void>((done) => socket.on("close", () => done()));
        socket.on("error", () => {});
        let got = "";
        socket.on("data", (data) => {
          got += data.toString("latin1");
          if (got.includes("\r\n\r\n"))
            resolve({ status: got.split("\r\n")[0] ?? "", socket, ended });
        });
        socket.on("close", () => resolve({ status: got.split("\r\n")[0] ?? "", socket, ended }));
      }),
  );

it.live("a forward listens on 127.0.0.1 alone, and what asks it meets the server's own token", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const there = yield* streaming;
      const { ports, own } = yield* mac((yield* studio()).port);
      const window = yield* page;
      const { port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
      expect(port).not.toBe(there.port);
      // A second hop through this computer is refused as Matter's own port.
      expect([...(yield* own)]).toEqual([port]);
      for (const addresses of Object.values(networkInterfaces()))
        for (const { address, family, internal } of addresses ?? [])
          if (!internal && family === "IPv4") expect(yield* listens(port, address)).toBe(false);
      expect((yield* stream(port, "another")).status).toBe("HTTP/1.1 403 Forbidden");
      const live = yield* stream(port);
      expect(live.status).toBe("HTTP/1.1 200 OK");
      live.socket.destroy();
    }),
  ),
);

/** Each way a forward and its live stream end, by whose doing. */
const ENDS: Readonly<
  Record<
    string,
    (its: {
      readonly window: Effect.Success<typeof page>;
      readonly here: Effect.Success<ReturnType<typeof mac>>;
      readonly id: string;
      readonly port: number;
    }) => Effect.Effect<unknown>
  >
> = {
  "the window lets it go": ({ window, here, id }) => on(window)(here.ports.unforward(id)),
  "the page's connection ends": ({ window }) => window.end,
  "its computer is turned off here": ({ here }) =>
    Effect.sync(() => here.become(here.now().map((each) => ({ ...each, off: true as const })))),
  "its computer is removed here": ({ here }) =>
    Effect.sync(() => here.become(here.now().filter((each) => each.id !== STUDIO))),
  "this server learns its computer is away": ({ here }) => Effect.sync(() => here.away(STUDIO)),
  "Matter quits": ({ here }) => here.quit,
};
for (const [end, ends] of Object.entries(ENDS))
  it.live(`as ${end}, its listener closes and its live stream ends`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const there = yield* streaming;
        const here = yield* mac((yield* studio()).port);
        const window = yield* page;
        const { id, port } = yield* on(window)(here.ports.forward(STUDIO, RUN, there.port));
        const live = yield* stream(port);
        expect(live.status).toBe("HTTP/1.1 200 OK");
        yield* ends({ window, here, id, port });
        yield* Effect.promise(() => live.ended);
        expect(yield* listens(port)).toBe(false);
        expect([...(yield* here.own)]).toEqual([]);
      }),
    ),
  );

it.live("unpaired there, its live stream ends, and the next connection closes it, saying why", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const there = yield* streaming;
      const door = yield* studio();
      const { ports } = yield* mac(door.port);
      const window = yield* page;
      const { id, port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
      const ended = yield* Effect.forkScoped(Effect.flip(on(window)(ports.ends(id))));
      const live = yield* stream(port);
      door.unpair();
      yield* Effect.promise(() => live.ended);
      yield* stream(port);
      const why = yield* Fiber.join(ended);
      expect([why.code, why.message]).toEqual([
        "LOOPBACK_AWAY",
        "Matter can't reach studio right now.",
      ]);
      expect(yield* listens(port)).toBe(false);
    }),
  ),
);

it.live("as its server there stops, its live stream ends, and the next connection closes it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const there = yield* streaming;
      const { ports } = yield* mac((yield* studio()).port);
      const window = yield* page;
      const { id, port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
      const live = yield* stream(port);
      // The quark's run ended there, as it is turned off or removed.
      there.server.closeAllConnections();
      there.server.close();
      yield* Effect.promise(() => live.ended);
      yield* stream(port);
      // Asked after it ended, it says why all the same.
      const why = yield* Effect.flip(on(window)(ports.ends(id)));
      expect(why.code).toBe("LOOPBACK_STOPPED");
      expect(yield* listens(port)).toBe(false);
    }),
  ),
);

it.live(
  "a connection past that computer's bound is closed alone, and what streams streams on",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const there = yield* streaming;
        // Two, as the forward's own first connection may not have left yet.
        const { ports } = yield* mac((yield* studio([], 2)).port);
        const window = yield* page;
        const { port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
        const live = yield* stream(port);
        expect(live.status).toBe("HTTP/1.1 200 OK");
        yield* stream(port);
        expect((yield* stream(port)).status).toBe("");
        expect(yield* listens(port)).toBe(true);
        expect(live.socket.destroyed).toBe(false);
        live.socket.destroy();
      }),
    ),
);

it.live(
  "none opens to a computer not added or off, to Matter's own port, or where nothing answers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const there = yield* streaming;
        const closed = yield* Effect.promise(
          () =>
            new Promise<number>((found) => {
              const server = createServer();
              server.listen(0, "127.0.0.1", () => {
                const { port } = server.address() as { port: number };
                server.close(() => found(port));
              });
            }),
        );
        const { ports, own, dialled } = yield* mac((yield* studio([there.port])).port);
        const window = yield* page;
        const refused = (computer: string, port: number) =>
          Effect.map(
            Effect.flip(on(window)(ports.forward(computer, RUN, port))),
            (why) => why.code,
          );
        expect(yield* refused(LAPTOP, 5173)).toBe("LOOPBACK_UNREACHABLE");
        expect(yield* refused("2e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b", 5173)).toBe(
          "LOOPBACK_UNREACHABLE",
        );
        expect(dialled).toEqual([]);
        expect(yield* refused(STUDIO, there.port)).toBe("LOOPBACK_STOPPED");
        expect(yield* refused(STUDIO, closed)).toBe("LOOPBACK_STOPPED");
        expect([...(yield* own)]).toEqual([]);
      }),
    ),
);

it.live("another page's forward is none of a connection's to hear or let go", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const there = yield* streaming;
      const { ports } = yield* mac((yield* studio()).port);
      const window = yield* page;
      const another = yield* page;
      const { id, port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
      yield* on(another)(ports.unforward(id));
      yield* on(another)(ports.ends(id));
      yield* another.end;
      expect(yield* listens(port)).toBe(true);
    }),
  ),
);

it.live(
  "as its quark there offers the port no more, its live stream ends and the next connection closes it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const there = yield* streaming;
        const door = yield* studio();
        const { ports } = yield* mac(door.port);
        const window = yield* page;
        const { id, port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
        const live = yield* stream(port);
        door.withdraw();
        yield* Effect.promise(() => live.ended);
        yield* stream(port);
        expect((yield* Effect.flip(on(window)(ports.ends(id)))).code).toBe("LOOPBACK_STOPPED");
        expect(yield* listens(port)).toBe(false);
        const again = yield* Effect.flip(on(window)(ports.forward(STUDIO, RUN, there.port)));
        expect(again.code).toBe("LOOPBACK_STOPPED");
      }),
    ),
);

it.live("a listener that can't start is said, let go, and asked for again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const there = yield* streaming;
      const { ports, own } = yield* mac((yield* studio()).port);
      const window = yield* page;
      const closed = vi.spyOn(Server.prototype, "close");
      const listen = vi.spyOn(Server.prototype, "listen").mockImplementationOnce(function (
        this: Server,
      ) {
        process.nextTick(() => this.emit("error", Object.assign(new Error(), { code: "EMFILE" })));
        return this;
      });
      const failed = yield* Effect.flip(on(window)(ports.forward(STUDIO, RUN, there.port)));
      expect(failed.code).toBe("LOOPBACK_NO_PORT");
      expect(closed).toHaveBeenCalled();
      expect([...(yield* own)]).toEqual([]);
      listen.mockRestore();
      closed.mockRestore();
      const { port } = yield* on(window)(ports.forward(STUDIO, RUN, there.port));
      expect(yield* listens(port)).toBe(true);
    }),
  ),
);

it.live(
  "a page holds at most its bound, what is still opening counted, and one let go makes room",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const there = yield* streaming;
        const { ports, own } = yield* mac((yield* studio()).port);
        const window = yield* page;
        const another = yield* page;
        const open = on(window)(ports.forward(STUDIO, RUN, there.port));
        const all = yield* Effect.all(
          Array.from({ length: FORWARDS_MAX + 1 }, () => Effect.exit(open)),
          { concurrency: "unbounded" },
        );
        const opened = all.flatMap((exit) => (Exit.isSuccess(exit) ? [exit.value] : []));
        expect(opened).toHaveLength(FORWARDS_MAX);
        expect([...(yield* own)]).toHaveLength(FORWARDS_MAX);
        expect((yield* Effect.flip(open)).code).toBe("LOOPBACK_TOO_MANY");
        // Another page's are its own.
        yield* on(another)(ports.forward(STUDIO, RUN, there.port));
        yield* on(window)(ports.unforward(opened[0]?.id ?? ""));
        yield* open;
        // One that couldn't open holds no place.
        yield* on(window)(ports.unforward(opened[1]?.id ?? ""));
        yield* Effect.flip(on(window)(ports.forward(STUDIO, "another-run", there.port)));
        yield* open;
      }),
    ),
);

for (const [end, ends] of Object.entries({
  "this server learns its computer is away": (here: Effect.Success<ReturnType<typeof mac>>) =>
    here.away(STUDIO),
  "its computer is turned off here": (here: Effect.Success<ReturnType<typeof mac>>) =>
    here.become(here.now().map((each) => ({ ...each, off: true as const }))),
}))
  it.live(`a forward still opening ends as ${end}, and is never there`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        // That computer's door, which takes the connection and says nothing.
        const silent = createServer();
        yield* Effect.acquireRelease(
          Effect.promise(() => new Promise<void>((up) => silent.listen(0, "127.0.0.1", up))),
          () => Effect.sync(() => silent.close()),
        );
        const asked = new Promise<void>((come) => silent.once("connection", () => come()));
        const here = yield* mac((silent.address() as { port: number }).port);
        const window = yield* page;
        const opening = yield* Effect.forkScoped(
          Effect.flip(on(window)(here.ports.forward(STUDIO, RUN, 4100))),
        );
        yield* Effect.promise(() => asked);
        ends(here);
        expect((yield* Fiber.join(opening)).code).toMatch(/^LOOPBACK_(AWAY|UNREACHABLE)$/);
        expect([...(yield* here.own)]).toEqual([]);
      }),
    ),
  );
