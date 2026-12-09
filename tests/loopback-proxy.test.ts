import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import { connect, createServer, Server as NetServer } from "node:net";
import { WebSocket, WebSocketServer } from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { vi } from "vitest";
import type { ComputersView } from "../src/contract/computers.ts";
import { PRESENCE_PACE_MS } from "../src/contract/start.ts";
import type { Device, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { loopbackRoute } from "../src/door/loopback.ts";
import { leftOf, pairedBy, sessionCookieName } from "../src/door/session.ts";
import { listeners } from "../src/listeners.ts";
import { Computers } from "../src/server/computers.ts";
import { WebDesk } from "../src/server/desks.ts";
import { LoopbackProxy, loopbackProxy } from "../src/server/loopback-proxy.ts";
import { OwnPorts } from "../src/server/own-ports.ts";
import { served } from "./served-door.ts";

const SECRET = Redacted.make("the-views-credential");
const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
const ORIGIN = "https://studio.example.ts.net:4000";
const TOKEN = "mac-on-studio";
/** The Mac's own ID, which its device's record on studio carries. */
const MAC = "6b1f0e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b";

/** Studio's door with its real route, the Mac paired there as a device, at
 * most `most` carriers open for it at once. */
async function studioDoor(most?: number, own: readonly number[] = []) {
  const devices = {
    address: () => 4000,
    whose: (token: string) =>
      token === TOKEN
        ? ({ id: "mac", name: "Matter on mac", origin: ORIGIN, computer: MAC } as Device)
        : undefined,
    open: () => true,
    unpaired: listeners<string>().heard,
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
          leaves: (paired) => leftOf(devices, paired),
          own: Effect.succeed(new Set(own)),
          offered: () => Effect.succeed(undefined),
        },
        most,
      ),
    },
  );
  return door.port;
}

/** A dev server on studio: a page, what each request's headers were, and a TCP echo. */
async function devServer() {
  const heard: IncomingHttpHeaders[] = [];
  const page = createHttpServer((request, response) => {
    heard.push(request.headers);
    // A dev server that asks for a proxy's sign-in itself.
    // An event stream, which never ends by itself.
    if (request.url === "/events") {
      response.writeHead(200, { "content-type": "text/event-stream" }).write("data: one\n\n");
      return;
    }
    if (request.url === "/proxy-sign-in") {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="dev"' }).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" }).end(`page at ${request.url}`);
  });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const echo = createServer((socket) =>
    socket.on("data", (data) => socket.write(data.toString().toUpperCase())),
  );
  await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
  return {
    heard,
    page: (page.address() as { port: number }).port,
    echo: (echo.address() as { port: number }).port,
    close: () => {
      page.close();
      echo.close();
    },
  };
}

const credential = (computer: string, secret = Redacted.value(SECRET)) =>
  `Basic ${Buffer.from(`${computer}:${secret}`).toString("base64")}`;

/** What the listener answers `text` with, as it arrives: its first chunk. */
const asked = (proxy: number, text: string) =>
  new Promise<string>((resolve) => {
    const socket = connect(proxy, "127.0.0.1", () => socket.write(text));
    let got = "";
    socket.on("data", (data) => {
      got += data.toString("latin1");
      if (got.includes("\r\n\r\n")) resolve(got);
    });
    socket.on("end", () => resolve(got));
    socket.on("error", () => resolve(got));
  });
const statusOf = (answer: string) => answer.split("\r\n")[0];

/** The listener, carried by studio's route, with views of `showing` shown;
 * each tunnel it asks for counted. */
async function macListener(
  showing: readonly string[] = [STUDIO],
  reachable = true,
  { most, opening }: { most?: number; opening?: () => void } = {},
) {
  const door = await studioDoor(most);
  const tunnels: number[] = [];
  const server = loopbackProxy(
    SECRET,
    (computer) => showing.includes(computer),
    (_computer, port) => {
      tunnels.push(port);
      opening?.();
      return reachable
        ? new WebSocket(`ws://127.0.0.1:${door}/computer/loopback?port=${port}`, {
            headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
          })
        : undefined;
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, tunnels, server };
}

it.live("only Matter's credential for a view that shows is taken", () =>
  Effect.promise(async () => {
    const dev = await devServer();
    const mac = await macListener();
    try {
      const get = (auth?: string) =>
        asked(
          mac.port,
          `GET http://localhost:${dev.page}/ HTTP/1.1\r\nHost: localhost:${dev.page}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`,
        );
      const tunnel = (auth?: string) =>
        asked(
          mac.port,
          `CONNECT localhost:${dev.echo} HTTP/1.1\r\nHost: localhost:${dev.echo}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`,
        );
      for (const auth of [undefined, credential(STUDIO, "wrong"), credential("another-computer")]) {
        expect(statusOf(await get(auth))).toBe("HTTP/1.1 407 Proxy Authentication Required");
        expect(statusOf(await tunnel(auth))).toBe("HTTP/1.1 407 Proxy Authentication Required");
      }
      expect(mac.tunnels).toEqual([]);
      expect(statusOf(await get(credential(STUDIO)))).toBe("HTTP/1.1 200 OK");
    } finally {
      mac.server.close();
      dev.close();
    }
  }),
);

it.live("only an address written as loopback is taken, and only its port goes on", () =>
  Effect.promise(async () => {
    const dev = await devServer();
    const mac = await macListener();
    try {
      const auth = `Proxy-Authorization: ${credential(STUDIO)}\r\n`;
      for (const target of [
        "http://example.com/",
        "http://192.0.2.1/",
        "http://10.0.0.1:80/",
        "ftp://localhost/",
      ])
        expect(
          statusOf(await asked(mac.port, `GET ${target} HTTP/1.1\r\nHost: x\r\n${auth}\r\n`)),
          target,
        ).toBe("HTTP/1.1 403 Forbidden");
      for (const authority of ["example.com:443", "192.0.2.1:80", "studio.example.ts.net:4000"])
        expect(
          statusOf(await asked(mac.port, `CONNECT ${authority} HTTP/1.1\r\n${auth}\r\n`)),
          authority,
        ).toBe("HTTP/1.1 403 Forbidden");
      expect(mac.tunnels).toEqual([]);
      // Each loopback spelling reaches studio's page, its credential left behind.
      for (const host of ["localhost", "127.0.0.1", "127.0.0.2", "[::1]", "app.localhost"]) {
        const answer = await asked(
          mac.port,
          `GET http://${host}:${dev.page}/src/main.ts?t=1 HTTP/1.1\r\nHost: ${host}:${dev.page}\r\n${auth}\r\n`,
        );
        expect(statusOf(answer), host).toBe("HTTP/1.1 200 OK");
        expect(answer).toContain("page at /src/main.ts?t=1");
      }
      expect(mac.tunnels).toEqual(Array(5).fill(dev.page));
      expect(dev.heard.every((headers) => headers["proxy-authorization"] === undefined)).toBe(true);
    } finally {
      mac.server.close();
      dev.close();
    }
  }),
);

it.live("a CONNECT is the tunnel itself, and with studio out of reach nothing goes direct", () =>
  Effect.promise(async () => {
    const dev = await devServer();
    const mac = await macListener();
    try {
      const answer = await new Promise<string>((resolve) => {
        const socket = connect(mac.port, "127.0.0.1", () =>
          socket.write(
            `CONNECT localhost:${dev.echo} HTTP/1.1\r\nProxy-Authorization: ${credential(STUDIO)}\r\n\r\n`,
          ),
        );
        let got = "";
        socket.on("data", (data) => {
          got += data.toString();
          if (got.endsWith("\r\n\r\n")) socket.write("over the carrier");
          if (got.includes("OVER THE CARRIER")) {
            socket.destroy();
            resolve(got);
          }
        });
      });
      expect(answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\nOVER THE CARRIER");
    } finally {
      mac.server.close();
    }
    // The page is here on this machine too: a direct try would answer it.
    const away = await macListener([STUDIO], false);
    try {
      const auth = `Proxy-Authorization: ${credential(STUDIO)}\r\n`;
      expect(
        statusOf(
          await asked(
            away.port,
            `GET http://localhost:${dev.page}/ HTTP/1.1\r\nHost: localhost\r\n${auth}\r\n`,
          ),
        ),
      ).toBe("HTTP/1.1 502 Bad Gateway");
      expect(
        statusOf(await asked(away.port, `CONNECT localhost:${dev.echo} HTTP/1.1\r\n${auth}\r\n`)),
      ).toBe("HTTP/1.1 502 Bad Gateway");
      expect(dev.heard).toEqual([]);
    } finally {
      away.server.close();
      dev.close();
    }
  }),
);

/** The views' owner on stand-ins: studio added and one computer off, the
 * desk's routes kept as told. */
const viewsOn = (loopback: Computers["Service"]["loopback"] = () => undefined) =>
  Effect.gen(function* () {
    const routed: { computer: string; port: number | null }[] = [];
    const computerChanged = listeners<ComputersView>();
    const computerAway = listeners<string>();
    const context = yield* Layer.build(
      LoopbackProxy.layer.pipe(
        Layer.provideMerge(OwnPorts.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Computers, {
              listed: Effect.succeed([
                { id: STUDIO, name: "studio", origin: ORIGIN },
                {
                  id: "1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b",
                  name: "laptop",
                  origin: ORIGIN,
                  off: true,
                },
              ]),
              heard: computerChanged.heard,
              wentAway: computerAway.heard,
              loopback,
            } as unknown as Computers["Service"]),
            Layer.succeed(WebDesk, {
              loopback: (input: { computer: string; port: number | null }) =>
                Effect.sync(() => void routed.push(input)),
            } as unknown as WebDesk["Service"]),
          ),
        ),
      ),
    );
    return {
      views: Context.get(context, LoopbackProxy),
      own: Context.get(context, OwnPorts),
      routed,
      computerChanged,
      computerAway,
    };
  });

const listens = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });

it.live("a views' listener that can't start is said, and the next view asks for it again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { views, own, routed } = yield* viewsOn();
      const listen = vi.spyOn(NetServer.prototype, "listen").mockImplementationOnce(function (
        this: NetServer,
      ) {
        process.nextTick(() => this.emit("error", Object.assign(new Error(), { code: "EMFILE" })));
        return this;
      });
      expect((yield* Effect.flip(views.show("page-1", STUDIO))).code).toBe("LOOPBACK_NO_PORT");
      expect([...(yield* own.now)]).toEqual([]);
      expect(routed).toEqual([]);
      listen.mockRestore();
      expect(yield* views.show("page-1", STUDIO)).toBe(`loopback:${STUDIO}`);
    }),
  ),
);

it.live("nothing listens while no view shows, and the session is routed only while one does", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { views, own, routed } = yield* viewsOn();
      expect([...(yield* own.now)]).toEqual([]);
      const refused = yield* Effect.flip(
        views.show("page-1", "1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b"),
      );
      expect(refused.code).toBe("LOOPBACK_UNREACHABLE");
      expect([...(yield* own.now)]).toEqual([]);

      expect(yield* views.show("page-1", STUDIO)).toBe(`loopback:${STUDIO}`);
      yield* views.show("page-2", STUDIO);
      const [port] = [...(yield* own.now)];
      expect(routed).toEqual([{ computer: STUDIO, port }]);
      expect(yield* Effect.promise(() => listens(port as number))).toBe(true);

      yield* views.hide("page-1", STUDIO);
      expect(routed).toHaveLength(1);
      yield* views.gone("page-2");
      expect(routed).toEqual([
        { computer: STUDIO, port },
        { computer: STUDIO, port: null },
      ]);
      expect([...(yield* own.now)]).toEqual([]);
      expect(yield* Effect.promise(() => listens(port as number))).toBe(false);
    }),
  ),
);

it.live(
  "a dev server's own 407 is answered 502, and port 80 is the port a WebSocket names by none",
  () =>
    Effect.promise(async () => {
      const dev = await devServer();
      const mac = await macListener();
      try {
        const auth = `Proxy-Authorization: ${credential(STUDIO)}\r\n`;
        const signIn = await asked(
          mac.port,
          `GET http://localhost:${dev.page}/proxy-sign-in HTTP/1.1\r\nHost: localhost\r\n${auth}\r\n`,
        );
        // Chromium would read it as the listener's own ask, and answer it again.
        expect(statusOf(signIn)).toBe("HTTP/1.1 502 Bad Gateway");
        expect(signIn.toLowerCase()).not.toContain("proxy-authenticate");
        // Every address, as a dev server prints it, is read as localhost.
        await asked(mac.port, `CONNECT 0.0.0.0:5173 HTTP/1.1\r\n${auth}\r\n`);
        await asked(mac.port, `CONNECT [::]:5174 HTTP/1.1\r\n${auth}\r\n`);
        // `ws://localhost/` arrives as a CONNECT to port 80, as `http://localhost/` does.
        await asked(mac.port, `CONNECT localhost:80 HTTP/1.1\r\n${auth}\r\n`);
        await asked(mac.port, `GET http://localhost/ HTTP/1.1\r\nHost: localhost\r\n${auth}\r\n`);
        expect(mac.tunnels).toEqual([dev.page, 5173, 5174, 80, 80]);
      } finally {
        mac.server.close();
        dev.close();
      }
    }),
);

it.live(
  "an idle carrier says it is there at the door's pace, so nothing between closes it as idle",
  () =>
    Effect.promise(async () => {
      // Studio's side, standing in: it hears each ping on the carrier.
      const studio = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await new Promise((ready) => studio.once("listening", ready));
      let pinged: () => void = () => {};
      const pings = new Promise<void>((heard) => {
        pinged = heard;
      });
      studio.on("connection", (socket) => socket.on("ping", () => pinged()));
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const server = loopbackProxy(
        SECRET,
        () => true,
        () => new WebSocket(`ws://127.0.0.1:${(studio.address() as { port: number }).port}/`),
      );
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const port = (server.address() as { port: number }).port;
        const opened = await asked(
          port,
          `CONNECT localhost:5173 HTTP/1.1\r\nProxy-Authorization: ${credential(STUDIO)}\r\n\r\n`,
        );
        expect(statusOf(opened)).toBe("HTTP/1.1 200 Connection Established");
        // Nothing passes either way; at the door's pace the carrier pings.
        vi.advanceTimersByTime(PRESENCE_PACE_MS);
        await pings;
      } finally {
        vi.useRealTimers();
        server.closeAllConnections();
        server.close();
        studio.close();
      }
    }),
);

/** A request for studio's event stream through the listener, given up once its
 * first event arrives: its status line. */
const streamedOnce = (proxy: number, page: number) =>
  new Promise<string>((resolve) => {
    const socket = connect(proxy, "127.0.0.1", () =>
      socket.write(
        `GET http://localhost:${page}/events HTTP/1.1\r\nHost: localhost\r\nProxy-Authorization: ${credential(STUDIO)}\r\n\r\n`,
      ),
    );
    let got = "";
    socket.on("data", (data) => {
      got += data.toString("latin1");
      if (got.includes("data: one") || got.startsWith("HTTP/1.1 5")) {
        socket.destroy();
        resolve(statusOf(got) ?? "");
      }
    });
    socket.on("error", () => resolve(statusOf(got) ?? ""));
  });

it.live(
  "a carrier ends as its consumer leaves: an event stream given up, a CONNECT given up before its handshake",
  () =>
    Effect.promise(async () => {
      const dev = await devServer();
      let giveUp: (() => void) | undefined;
      // Studio holds at most three for the Mac: one more left open is refused.
      const mac = await macListener([STUDIO], true, { most: 3, opening: () => giveUp?.() });
      try {
        for (let time = 0; time < 6; time++)
          expect(await streamedOnce(mac.port, dev.page), `stream ${time}`).toBe("HTTP/1.1 200 OK");
        for (let time = 0; time < 6; time++)
          await new Promise<void>((done) => {
            const socket = connect(mac.port, "127.0.0.1", () =>
              socket.write(
                `CONNECT localhost:${dev.echo} HTTP/1.1\r\nProxy-Authorization: ${credential(STUDIO)}\r\n\r\n`,
              ),
            );
            // Gone as its carrier is asked for, before that computer answers it.
            giveUp = () => socket.destroy();
            socket.on("close", () => done());
            socket.on("error", () => {});
          });
        giveUp = undefined;
        expect(
          statusOf(
            await asked(
              mac.port,
              `CONNECT localhost:${dev.echo} HTTP/1.1\r\nProxy-Authorization: ${credential(STUDIO)}\r\n\r\n`,
            ),
          ),
        ).toBe("HTTP/1.1 200 Connection Established");
      } finally {
        mac.server.close();
        dev.close();
      }
    }),
);

it.live("the listener going down ends every carrier it holds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dev = yield* Effect.promise(devServer);
      const door = yield* Effect.promise(() => studioDoor());
      const { views, own } = yield* viewsOn(
        (_computer, port) =>
          new WebSocket(`ws://127.0.0.1:${door}/computer/loopback?port=${port}`, {
            headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
          }),
      );
      yield* views.show("page-1", STUDIO);
      const [listener] = [...(yield* own.now)];
      const held = connect(listener as number, "127.0.0.1");
      const ended = new Promise<void>((done) => held.on("close", () => done()));
      held.on("error", () => {});
      const opened = yield* Effect.promise(
        () =>
          new Promise<string>((resolve) => {
            held.on("connect", () =>
              held.write(
                `CONNECT localhost:${dev.echo} HTTP/1.1\r\nProxy-Authorization: ${credential(STUDIO, Redacted.value(views.secret))}\r\n\r\n`,
              ),
            );
            held.once("data", (data) => resolve(data.toString("latin1")));
          }),
      );
      expect(statusOf(opened)).toBe("HTTP/1.1 200 Connection Established");
      yield* views.gone("page-1");
      yield* Effect.promise(() => ended);
      dev.close();
    }),
  ),
);

/** A loopback port no one listens on now: one listened on and closed. */
const closedPort = () =>
  new Promise<number>((found) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => found(port));
    });
  });

it.live(
  "a top-level page that can't load fails as a load, and a page's own request is answered 502",
  () =>
    Effect.promise(async () => {
      const mac = await macListener();
      const port = await closedPort();
      try {
        const auth = `Proxy-Authorization: ${credential(STUDIO)}\r\n`;
        const page = await asked(
          mac.port,
          `GET http://localhost:${port}/ HTTP/1.1\r\nHost: localhost\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n${auth}\r\n`,
        );
        // No answer at all: Chromium says the page didn't load, which the view hears.
        expect(page).toBe("");
        const script = await asked(
          mac.port,
          `GET http://localhost:${port}/main.js HTTP/1.1\r\nHost: localhost\r\nSec-Fetch-Dest: script\r\n${auth}\r\n`,
        );
        expect(statusOf(script)).toBe("HTTP/1.1 502 Bad Gateway");
      } finally {
        mac.server.close();
      }
    }),
);

it.live("why a page can't load is said by its computer's name and address", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dev = yield* Effect.promise(devServer);
      const closed = yield* Effect.promise(closedPort);
      const reaching = (door: number) => (_computer: string, port: number) =>
        new WebSocket(`ws://127.0.0.1:${door}/computer/loopback?port=${port}`, {
          headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
        });
      const words = (failure: { code: string; message: string }) => [failure.code, failure.message];
      const open = yield* viewsOn(
        reaching(yield* Effect.promise(() => studioDoor(64, [dev.echo]))),
      );
      yield* open.views.check(STUDIO, `http://localhost:${dev.page}/`);
      expect(
        words(yield* Effect.flip(open.views.check(STUDIO, `http://localhost:${closed}/`))),
      ).toEqual(["LOOPBACK_NOTHING_ANSWERS", `Nothing answers at studio's localhost:${closed}.`]);
      expect(
        words(yield* Effect.flip(open.views.check(STUDIO, `http://127.0.0.1:${dev.echo}/`))),
      ).toEqual(["LOOPBACK_REFUSED", `studio keeps 127.0.0.1:${dev.echo} to Matter itself.`]);
      const busy = yield* viewsOn(reaching(yield* Effect.promise(() => studioDoor(0))));
      expect(
        words(yield* Effect.flip(busy.views.check(STUDIO, `http://localhost:${dev.page}/`))),
      ).toEqual(["LOOPBACK_BUSY", "studio has too many connections open from here."]);
      const away = yield* viewsOn(reaching(closed));
      expect(
        words(yield* Effect.flip(away.views.check(STUDIO, `http://localhost:${dev.page}/`))),
      ).toEqual(["LOOPBACK_AWAY", "Matter can't reach studio right now."]);
      expect(
        (yield* Effect.flip(
          open.views.check("1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b", `http://localhost:${dev.page}/`),
        )).code,
      ).toBe("LOOPBACK_UNREACHABLE");
      dev.close();
    }),
  ),
);
