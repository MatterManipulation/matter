// What Matter's log says as another computer goes away and comes back: a
// line at each change of whether its ticket could be bought, none per try.
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { COMPUTER_PATH, COMPUTER_TICKET_PATH } from "../src/contract/computer-paths.ts";
import { Devices } from "../src/door/devices.ts";
import { TailscaleMissing } from "../src/door/tailnet.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { Computers } from "../src/server/computers.ts";
import { Updates } from "../src/updates/updates.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const STUDIO = { id: "00000000-0000-4000-8000-000000000001", name: "studio" };
const MAC = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "mac",
  origin: "https://mac.example.ts.net:4100",
  session: "2".repeat(43),
};

/** Where the Mac fails now: asked who it is, buying a ticket, or nowhere. */
type Down = "who" | "ticket" | undefined;

/** A loopback Mac that answers as `down()` says: a gateway's 502 where it fails. */
const mac = (down: () => Down) =>
  new Promise<Server>((listening) => {
    const server = createServer((request, response) => {
      const asked = request.url === COMPUTER_PATH ? "who" : "ticket";
      if (down() === asked || (asked === "ticket" && request.url !== COMPUTER_TICKET_PATH)) {
        response.writeHead(502).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          asked === "who" ? { id: MAC.id, name: MAC.name, build: "tests" } : { ticket: "t" },
        ),
      );
    });
    server.listen(0, "127.0.0.1", () => listening(server));
  });

const layerAt = (home: string, port: number, tailnet = fakeTailscale()) =>
  Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
    Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
    Layer.provideMerge(ThisComputer.layer),
    Layer.provideMerge(Devices.layerWith(tailnet)),
    Layer.provideMerge(HomeFiles.layer),
    Layer.provide(Home.layerTest(home)),
  );

it.effect(
  "a computer that goes away is logged once, with the step that failed and its code, and once as it comes back",
  () => {
    const logged: string[] = [];
    return Effect.gen(function* () {
      let down: Down = "who";
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => mac(() => down)),
        (each) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                each.closeAllConnections();
                each.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => tempFolder("computers-log"));
      yield* Effect.promise(() =>
        Promise.all([
          writeFile(join(home, "computer.json"), JSON.stringify(STUDIO)),
          writeFile(join(home, "computers.json"), JSON.stringify({ computers: [MAC] })),
        ]),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const ticket = Effect.ignore(computers.ticket(MAC.id));
        // Away from the start, tried twice: one line.
        yield* ticket;
        yield* ticket;
        expect(logged).toEqual(["mac went away: asking who it is failed, COMPUTER_UNREACHABLE"]);
        down = undefined;
        yield* ticket;
        yield* ticket;
        expect(logged.slice(1)).toEqual(["mac is back"]);
        down = "ticket";
        yield* ticket;
        yield* ticket;
        expect(logged.slice(2)).toEqual([
          "mac went away: buying a ticket failed, COMPUTER_UNREACHABLE",
        ]);
      }).pipe(Effect.provide(layerAt(home, port)));
      // There from the start: nothing to say.
      down = undefined;
      logged.length = 0;
      yield* Effect.gen(function* () {
        yield* (yield* Computers).ticket(MAC.id);
      }).pipe(Effect.provide(layerAt(home, port)));
      expect(logged).toEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            logged.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
          }),
        ]),
      ),
    );
  },
);

it.effect(
  "a computer that answers over Tailscale has this computer's forward that waits for Tailscale set; one at a loopback address says nothing of it",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => mac(() => undefined)),
        (each) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                each.closeAllConnections();
                each.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      for (const [origin, tries] of [
        [MAC.origin, 2],
        ["https://127.0.0.1:4100", 1],
      ] as const) {
        const home = yield* Effect.promise(() => tempFolder("computers-log"));
        yield* Effect.promise(() =>
          Promise.all([
            writeFile(join(home, "computer.json"), JSON.stringify(STUDIO)),
            writeFile(
              join(home, "computers.json"),
              JSON.stringify({ computers: [{ ...MAC, origin }] }),
            ),
          ]),
        );
        let reads = 0;
        const tailnet = fakeTailscale(
          Effect.suspend(() => {
            reads++;
            return Effect.fail(new TailscaleMissing());
          }),
        );
        yield* Effect.gen(function* () {
          yield* (yield* Devices).listening({ address: ADDRESS_PORT, door: 5000, forward: true });
          yield* (yield* Devices).forward;
          yield* TestClock.adjust("1 second");
          expect(reads).toBe(1);
          yield* (yield* Computers).ticket(MAC.id);
          yield* TestClock.adjust("1 second");
          expect(reads).toBe(tries);
        }).pipe(Effect.scoped, Effect.provide(layerAt(home, port, tailnet)));
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "a computer whose socket the page gave up is logged once, with why and what was under way, and once as it comes back",
  () => {
    const logged: string[] = [];
    return Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => mac(() => undefined)),
        (each) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                each.closeAllConnections();
                each.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => tempFolder("computers-lost"));
      yield* Effect.promise(() =>
        Promise.all([
          writeFile(join(home, "computer.json"), JSON.stringify(STUDIO)),
          writeFile(join(home, "computers.json"), JSON.stringify({ computers: [MAC] })),
        ]),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        // What its forwards end by, with no ask of their own.
        const away: string[] = [];
        yield* computers.wentAway((id) => away.push(id));
        yield* computers.ticket(MAC.id);
        expect(logged).toEqual([]);
        expect(away).toEqual([]);
        yield* computers.lost(MAC.id, "unanswered", 0);
        expect(away).toEqual([MAC.id]);
        yield* computers.lost(MAC.id, "closed", 1);
        yield* computers.ticket(MAC.id);
        expect(logged).toEqual([
          "mac went away: its checks went unanswered",
          "mac went away: its connection closed, with 1 request under way that may have reached it",
          "mac is back",
        ]);
      }).pipe(Effect.provide(layerAt(home, port)));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            logged.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
          }),
        ]),
      ),
    );
  },
);
