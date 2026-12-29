import { createServer, type Server } from "node:net";
import { WebSocket } from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { NOT_PAIRED_HEADER } from "../src/contract/computer-paths.ts";
import type { QuarkIdentity } from "../src/contract/quark-identity.ts";
import type { Device, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { loopbackRoute } from "../src/door/loopback.ts";
import { leftOf, pairedBy, sessionCookieName } from "../src/door/session.ts";
import { listeners } from "../src/listeners.ts";
import { LoopbackOffers } from "../src/quark-host/ports.ts";
import { loopbackOffersLayer } from "../src/server/loopback-offers.ts";
import { served } from "./served-door.ts";

const ORIGIN = "https://studio.example.ts.net:4000";
const TOKEN = "a-device-token";
const DEVICE = {
  id: "a-device",
  name: "Matter on mac",
  origin: ORIGIN,
  computer: "6b1f0e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b",
} as Device;
/** A phone's browser, paired as the person: no computer of Matter's. */
const PHONE = { id: "a-phone", name: "iPhone, Safari", origin: ORIGIN } as Device;
const PHONE_TOKEN = "a-phone-token";

/** The devices as the door reads them: one paired, unpaired and the switch
 * turned off at the test's word. */
function pairedDevices() {
  const unpaired = listeners<string>();
  const off = listeners<void>();
  let paired = true;
  let open = true;
  const devices = {
    address: () => 4000,
    whose: (token: string) =>
      paired && token === TOKEN ? DEVICE : token === PHONE_TOKEN ? PHONE : undefined,
    open: () => open,
    unpaired: unpaired.heard,
    off: off.heard,
  } as unknown as Devices["Service"];
  return {
    devices,
    unpair: () => {
      paired = false;
      unpaired.tellNow(DEVICE.id);
    },
    switchOff: () => {
      open = false;
      off.tellNow();
    },
  };
}

/** The door with studio's route, its own ports (`own`) refused, `most` open at once. */
async function studioDoor(own: number[] = [], most?: number) {
  const { devices, unpair, switchOff } = pairedDevices();
  /** The ports offered now, by `<installation> <port>`, with each one's end. */
  const offers = new Map<string, Deferred.Deferred<void>>();
  const ports = new Set(own);
  /** Runs as a carrier is opening: its offer read, its dial still to come. */
  let opening = () => {};
  const door = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      loopback: loopbackRoute(
        {
          paired: (headers) => pairedBy(headers, devices),
          leaves: (paired) =>
            Effect.tap(leftOf(devices, paired), () => Effect.sync(() => opening())),
          own: Effect.sync(() => ports),
          offered: (installation, port) => Effect.sync(() => offers.get(`${installation} ${port}`)),
        },
        most,
      ),
    },
  );
  ports.add(door.port);
  const offer = (installation: string, port: number) => {
    const gone = Deferred.makeUnsafe<void>();
    offers.set(`${installation} ${port}`, gone);
    return () => {
      offers.delete(`${installation} ${port}`);
      Deferred.doneUnsafe(gone, Effect.void);
    };
  };
  const asOpening = (run: () => void) => {
    opening = run;
  };
  return { door, unpair, switchOff, offer, asOpening };
}

const DEVICE_HEADERS = { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN };

/** A carrier opened at the door to `query`: its socket, and how its
 * handshake ended (`open`, or the status it was refused with, and whether
 * Matter said not paired). */
function carrier(port: number, query: string, headers: Record<string, string> = DEVICE_HEADERS) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/computer/loopback${query}`, { headers });
  const opened = new Promise<{ status: number | "open"; notPaired?: boolean }>((resolve) => {
    socket.once("open", () => resolve({ status: "open" }));
    socket.once("unexpected-response", (_request, response) => {
      resolve({
        status: response.statusCode ?? 0,
        notPaired: response.headers[NOT_PAIRED_HEADER] === "1",
      });
      socket.terminate();
    });
    socket.once("error", () => resolve({ status: 0 }));
  });
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  return { socket, opened, closed };
}

/** A TCP server at `host` that answers each chunk with it upper-cased. */
async function echo(host: string): Promise<Server & { port: number }> {
  const server = createServer((socket) =>
    socket.on("data", (data) => socket.write(data.toString().toUpperCase())),
  );
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return Object.assign(server, { port: (server.address() as { port: number }).port });
}

const said = (socket: WebSocket, text: string) =>
  new Promise<string>((resolve) => {
    socket.once("message", (data) => resolve(data.toString()));
    socket.send(text);
  });

it.live("a port is one whole number and nothing else", () =>
  Effect.promise(async () => {
    const { door } = await studioDoor();
    for (const query of [
      "?port=0",
      "?port=abc",
      "?port=70000",
      "?port=08080",
      "?port=80&host=x",
      "?port=80&installation=",
      "?port=80&installation=a/b",
      "?port=80&installation=a&installation=b",
      "?port=80&installation=a&host=x",
      "?installation=a",
      "",
    ])
      expect((await carrier(door.port, query).opened).status, query).toBe(400);
  }),
);

it.live("only a paired computer's session is carried, and none while Remote access is off", () =>
  Effect.promise(async () => {
    const { door, switchOff } = await studioDoor();
    const target = await echo("127.0.0.1");
    try {
      expect(await carrier(door.port, `?port=${target.port}`, {}).opened).toEqual({
        status: 404,
        notPaired: true,
      });
      // The cookie from another origin is no session.
      expect(
        (
          await carrier(door.port, `?port=${target.port}`, {
            ...DEVICE_HEADERS,
            origin: "https://x.example",
          }).opened
        ).status,
      ).toBe(404);
      // A device that isn't a computer (a phone's page, any browser's) isn't carried.
      expect(
        await carrier(door.port, `?port=${target.port}`, {
          ...DEVICE_HEADERS,
          cookie: `${sessionCookieName(4000)}=${PHONE_TOKEN}`,
        }).opened,
      ).toEqual({ status: 403, notPaired: false });
      switchOff();
      expect((await carrier(door.port, `?port=${target.port}`).opened).status).toBe(503);
    } finally {
      target.close();
    }
  }),
);

it.live("each port Matter listens on here is refused, the door's among them", () =>
  Effect.promise(async () => {
    const endpoint = await echo("127.0.0.1");
    const { door } = await studioDoor([endpoint.port]);
    try {
      for (const port of [door.port, endpoint.port])
        expect((await carrier(door.port, `?port=${port}`).opened).status, `${port}`).toBe(403);
    } finally {
      endpoint.close();
    }
  }),
);

it.live(
  "for a quark's run, only a port that run offers now is carried, and no longer than it does",
  () =>
    Effect.promise(async () => {
      const target = await echo("127.0.0.1");
      const other = await echo("127.0.0.1");
      const matters = await echo("127.0.0.1");
      const { door, offer } = await studioDoor([matters.port]);
      const asked = (port: number, installation: string) =>
        carrier(door.port, `?port=${port}&installation=${installation}`);
      try {
        const withdraw = offer("devices-1", target.port);
        offer("browser-1", other.port);
        offer("devices-1", matters.port);
        expect((await asked(other.port, "devices-1").opened).status).toBe(403);
        expect((await asked(target.port, "browser-1").opened).status).toBe(403);
        // One of Matter's own is none a quark can offer.
        expect((await asked(matters.port, "devices-1").opened).status).toBe(403);
        const live = asked(target.port, "devices-1");
        expect((await live.opened).status).toBe("open");
        expect(await said(live.socket, "live")).toBe("LIVE");
        withdraw();
        await live.closed;
        expect((await asked(target.port, "devices-1").opened).status).toBe(403);
        // A view of a dev server's page asks for no quark's run: as it was.
        const view = carrier(door.port, `?port=${target.port}`);
        expect((await view.opened).status).toBe("open");
        view.socket.close();
      } finally {
        for (const each of [target, other, matters]) each.close();
      }
    }),
);

it.live("an offer withdrawn, or a device let out, as a carrier opens refuses its handshake", () =>
  Effect.promise(async () => {
    const target = await echo("127.0.0.1");
    try {
      const { door, offer, unpair, asOpening } = await studioDoor();
      const asked = () => carrier(door.port, `?port=${target.port}&installation=devices-1`);
      asOpening(offer("devices-1", target.port));
      expect((await asked().opened).status).toBe(403);
      offer("devices-1", target.port);
      asOpening(unpair);
      expect((await asked().opened).status).toBe(503);
    } finally {
      target.close();
    }
  }),
);

it.live(
  "bytes go both ways to 127.0.0.1, then to ::1 by number, and nothing listening fails the handshake",
  () =>
    Effect.promise(async () => {
      const { door } = await studioDoor();
      const four = await echo("127.0.0.1");
      const six = await echo("::1");
      try {
        const first = carrier(door.port, `?port=${four.port}`);
        expect((await first.opened).status).toBe("open");
        expect(await said(first.socket, "hello")).toBe("HELLO");
        first.socket.close();
        const second = carrier(door.port, `?port=${six.port}`);
        expect((await second.opened).status).toBe("open");
        expect(await said(second.socket, "over six")).toBe("OVER SIX");
        second.socket.close();
        four.close();
        await new Promise((resolve) => four.once("close", resolve));
        expect((await carrier(door.port, `?port=${four.port}`).opened).status).toBe(502);
      } finally {
        four.close();
        six.close();
      }
    }),
);

it.live("a device holds at most its bound open at once", () =>
  Effect.promise(async () => {
    const { door } = await studioDoor([], 2);
    const target = await echo("127.0.0.1");
    try {
      const held = [
        carrier(door.port, `?port=${target.port}`),
        carrier(door.port, `?port=${target.port}`),
      ];
      for (const each of held) expect((await each.opened).status).toBe("open");
      expect((await carrier(door.port, `?port=${target.port}`).opened).status).toBe(429);
      held[0]?.socket.close();
      await held[0]?.closed;
      const again = carrier(door.port, `?port=${target.port}`);
      expect((await again.opened).status).toBe("open");
      expect(await said(again.socket, "room")).toBe("ROOM");
    } finally {
      target.close();
    }
  }),
);

it.live("what a device holds ends as it is unpaired, and as Remote access goes off", () =>
  Effect.promise(async () => {
    const target = await echo("127.0.0.1");
    try {
      for (const end of ["unpair", "switchOff"] as const) {
        const studio = await studioDoor();
        const held = carrier(studio.door.port, `?port=${target.port}`);
        expect((await held.opened).status).toBe("open");
        expect(await said(held.socket, "before")).toBe("BEFORE");
        studio[end]();
        await held.closed;
        expect(held.socket.readyState, end).toBe(WebSocket.CLOSED);
      }
    } finally {
      target.close();
    }
  }),
);

it.effect(
  "a port is offered for its scope, by its own installation alone, and its end is heard",
  () => {
    const run = (installation: string): QuarkIdentity => ({
      id: "devices",
      installation,
      revision: "1",
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const offers = Context.get(yield* Layer.build(loopbackOffersLayer), LoopbackOffers);
        const scope = yield* Scope.make();
        yield* Scope.provide(offers.offer(run("one"), 4100), scope);
        const gone = yield* offers.offered("one", 4100);
        if (!gone) throw new Error("Not offered");
        expect(yield* Deferred.isDone(gone)).toBe(false);
        expect(yield* offers.offered("two", 4100)).toBeUndefined();
        expect(yield* offers.offered("one", 4101)).toBeUndefined();
        yield* Scope.close(scope, Exit.void);
        expect(yield* Deferred.isDone(gone)).toBe(true);
        expect(yield* offers.offered("one", 4100)).toBeUndefined();
      }),
    );
  },
);
