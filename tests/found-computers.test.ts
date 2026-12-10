import { readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { COMPUTER_PATH, PAIR_HEADER, PAIR_PATH } from "../src/contract/computer-paths.ts";
import type { FoundView } from "../src/contract/computers.ts";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { startHome } from "../src/home/home-format.ts";
import { type Handled, registerDoorHandlers } from "../src/server/door-handlers.ts";
import { FoundComputers } from "../src/server/found-computers.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { NAME, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const STUDIO = "studio.example.ts.net";
const STUDIO_AT = "100.70.0.2";
const STUDIO_ID = "6f0c5b8e-2f43-4d55-9a83-0c1d2e3f4a5b";

/** What `tailscale status` prints: this computer, owned by user 1, and its
 * peers, each `[name, more]`. */
const statusWith = (peers: readonly (readonly [string, object])[]) =>
  JSON.stringify({
    BackendState: "Running",
    Self: { DNSName: `${NAME}.`, CapMap: { https: null }, UserID: 1 },
    Peer: Object.fromEntries(
      peers.map(([name, more], at) => [
        `nodekey:${at}`,
        {
          DNSName: `${name}.`,
          TailscaleIPs: [`100.70.0.${at + 2}`],
          Online: true,
          UserID: 1,
          ...more,
        },
      ]),
    ),
  });

/** One computer of the test's, at a loopback port of its own: `answer`
 * answers each request, which it keeps. */
const computerAt = (
  answer: (request: IncomingMessage, body: string, response: ServerResponse) => void,
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const asked: { method: string; url: string; body: string }[] = [];
      const server = createServer((request, response) => {
        const parts: Buffer[] = [];
        request.on("data", (part: Buffer) => parts.push(part));
        request.on("end", () => {
          const body = Buffer.concat(parts).toString();
          asked.push({ method: request.method ?? "", url: request.url ?? "", body });
          answer(request, body, response);
        });
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const { port } = server.address() as { port: number };
      return { server, port, asked };
    }),
    ({ server }) =>
      Effect.promise(
        () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      ),
  );

/** Matter's answer at its pairing path: 200 and `PAIR_HEADER`. */
const matterThere = (answer: (body: string, response: ServerResponse) => void) =>
  computerAt((request, body, response) => {
    if (request.method === "HEAD" && request.url === PAIR_PATH) {
      response.writeHead(200, { [PAIR_HEADER]: "1" }).end();
      return;
    }
    answer(body, response);
  });

/** The owners of a home whose Tailscale prints `status`, reaching each
 * computer by its name at the port `ports` gives it, with Matter's window
 * and a device connected, and `body`. */
const withWindow = <A>(
  status: string,
  ports: Readonly<Record<string, number>>,
  body: (parts: {
    dispatch: (path: string, ...args: unknown[]) => Effect.Effect<unknown, never, Handled>;
    device: (path: string, ...args: unknown[]) => Effect.Effect<unknown, never, Handled>;
    home: string;
  }) => Effect.Effect<A, unknown, Handled | Scope.Scope>,
  computers?: unknown,
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("found-computers"));
    startHome(home);
    yield* Effect.promise(() => tailscaleIn(home, { status }));
    if (computers !== undefined)
      yield* Effect.promise(() =>
        writeFile(join(home, "computers.json"), JSON.stringify({ computers })),
      );
    const { layer } = yield* Effect.promise(() =>
      owners(home, {
        reach: (origin) => new URL(`http://127.0.0.1:${ports[new URL(origin).hostname] ?? 1}`),
      }),
    );
    return yield* Effect.gen(function* () {
      const connections = yield* Connections;
      const page = yield* connections.open("window", testSides().sides);
      const phone = yield* connections.open({ device: "a-device" }, testSides().sides);
      const door = makeDoor<Handled>(() => {});
      yield* registerDoorHandlers(door);
      return yield* body({
        dispatch: (path, ...args) => door.dispatch(page, path, args),
        device: (path, ...args) => door.dispatch(phone, path, args),
        home,
      });
    }).pipe(Effect.provide(layer));
  });

/** How many times `tailscale status` ran in `home`. */
const statusReads = (home: string) =>
  Effect.promise(async () => {
    const asked = await readFile(join(home, "bin", "tailscale.asked"), "utf8").catch(() => "");
    return asked.split("\n").filter((line) => line.startsWith("status")).length;
  });

it.effect.skipIf(process.platform === "win32")(
  "Add a computer finds the person's own computers that answer as Matter, not those added, and looks only while it shows, every 15 seconds",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const studio = yield* matterThere(() => {});
        const added = yield* matterThere(() => {});
        // Answers, but not as Matter: never listed.
        const web = yield* computerAt((_request, _body, response) => response.writeHead(200).end());
        const status = statusWith([
          [STUDIO, {}],
          ["added.example.ts.net", {}],
          ["web.example.ts.net", {}],
          ["asleep.example.ts.net", { Online: false }],
          ["anas.example.ts.net", { UserID: 2 }],
          ["shared.example.ts.net", { ShareeNode: true }],
        ]);
        const ports = {
          [STUDIO]: studio.port,
          "added.example.ts.net": added.port,
          "web.example.ts.net": web.port,
        };
        const kept = {
          id: STUDIO_ID,
          name: "Added",
          origin: `https://added.example.ts.net:${ADDRESS_PORT}`,
          session: "s".repeat(43),
        };
        yield* withWindow(
          status,
          ports,
          ({ dispatch, device, home }) =>
            Effect.gen(function* () {
              const views = yield* Queue.unbounded<FoundView>();
              yield* (yield* FoundComputers).heard((view) => Queue.offerUnsafe(views, view));
              // Shut, nothing is read.
              yield* TestClock.adjust("1 minute");
              expect(yield* statusReads(home)).toBe(0);
              expect(yield* dispatch("matter.computers.found")).toEqual({
                ok: true,
                value: { kind: "looking" },
              });

              yield* dispatch("matter.computers.addShown", null);
              const found = {
                kind: "found",
                computers: [{ name: "studio", peer: STUDIO }],
              };
              expect(yield* Queue.take(views)).toEqual(found);
              expect(yield* dispatch("matter.computers.found")).toEqual({ ok: true, value: found });
              expect(yield* statusReads(home)).toBe(1);
              // Only its pairing path is asked, and of the added one, nothing.
              expect(studio.asked).toEqual([{ method: "HEAD", url: PAIR_PATH, body: "" }]);
              expect(added.asked).toEqual([]);

              yield* TestClock.adjust("15 seconds");
              expect(yield* Queue.take(views)).toEqual(found);
              expect(yield* statusReads(home)).toBe(2);

              // Closed: looking again, and nothing read however long it stays shut.
              yield* dispatch("matter.computers.addClosed", null);
              expect(yield* Queue.take(views)).toEqual({ kind: "looking" });
              yield* TestClock.adjust("5 minutes");
              expect(yield* statusReads(home)).toBe(2);

              // A device paired here neither finds nor knocks.
              for (const [path, args] of [
                ["matter.computers.found", []],
                ["matter.computers.knock", [STUDIO, CODE, null, null]],
              ] as const)
                expect(yield* device(path, ...args)).toMatchObject({
                  ok: false,
                  failure: { code: "ON_THE_COMPUTER" },
                });
            }),
          [kept],
        );
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "a knock posts this computer's name, ID and code and no token, and is added as a link adds it; each refusal there says its own words",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        /** How Studio answers the next knock. */
        let next = 204;
        const studio = yield* matterThere((body, response) => {
          if (body !== "") {
            if (next !== 204) return void response.writeHead(next).end();
            response
              .writeHead(204, {
                "set-cookie": `${sessionCookieName(ADDRESS_PORT)}=${"t".repeat(43)}; Path=/; Secure; HttpOnly`,
              })
              .end();
            return;
          }
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ id: STUDIO_ID, name: "Studio", build: __MATTER_BUILD__ }));
        });
        const status = statusWith([
          [STUDIO, {}],
          ["anas.example.ts.net", { UserID: 2 }],
        ]);
        yield* withWindow(status, { [STUDIO]: studio.port }, ({ dispatch, home }) =>
          Effect.gen(function* () {
            const self = yield* (yield* ThisComputer).now;
            const refusal = (status: number) =>
              Effect.gen(function* () {
                next = status;
                const said = yield* dispatch("matter.computers.knock", STUDIO, CODE, null, null);
                return (said as { failure: { code: string; message: string } }).failure;
              });
            expect(yield* refusal(403)).toMatchObject({
              code: "COMPUTER_KNOCK_REFUSED",
              message: "studio didn't let this computer in.",
            });
            expect(yield* refusal(408)).toMatchObject({
              code: "COMPUTER_KNOCK_UNANSWERED",
              message: "studio didn't answer in two minutes.",
            });
            expect((yield* refusal(409)).code).toBe("COMPUTER_KNOCK_BUSY");
            // Asked again within its minute: the wait, never the person's no.
            expect(yield* refusal(429)).toMatchObject({
              code: "COMPUTER_KNOCK_WAITS",
              message: "studio takes another ask from this computer only after a minute.",
            });
            // Not one of the person's own: nothing is sent.
            const before = studio.asked.length;
            expect(
              yield* dispatch("matter.computers.knock", "anas.example.ts.net", CODE, null, null),
            ).toMatchObject({ ok: false, failure: { code: "COMPUTER_NOT_ON_NETWORK" } });
            expect(studio.asked.length).toBe(before);

            // A card's knock for another computer, whose address the Studio holds
            // now: refused once the Studio says who it is, and nothing kept.
            next = 204;
            const OTHER_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
            expect(
              yield* dispatch("matter.computers.knock", STUDIO_AT, CODE, null, OTHER_ID),
            ).toMatchObject({ ok: false, failure: { code: "COMPUTER_NOT_THE_SAME" } });
            const none = yield* Effect.promise(() =>
              readFile(join(home, "computers.json"), "utf8").catch(() => '{"computers":[]}'),
            );
            expect(JSON.parse(none).computers).toEqual([]);
            // Which computer holds that address now, by Tailscale's names for it.
            expect(yield* dispatch("matter.computers.knockAt", STUDIO_AT)).toEqual({
              ok: true,
              value: { peer: STUDIO, name: "studio" },
            });

            // Allowed there: by its address as Tailscale says it, for that card's computer.
            expect(
              yield* dispatch("matter.computers.knock", STUDIO_AT, CODE, null, STUDIO_ID),
            ).toEqual({
              ok: true,
              value: {
                id: STUDIO_ID,
                name: "Studio",
                origin: `https://${STUDIO}:${ADDRESS_PORT}`,
              },
            });
            const knocked = studio.asked.filter(({ method }) => method === "POST");
            const posted = new URLSearchParams(knocked.at(-1)?.body);
            expect(Object.fromEntries(posted)).toEqual({
              code: CODE,
              name: `Matter on ${self.name}`,
              computer: self.id,
            });
            expect(studio.asked.at(-1)?.url).toBe(COMPUTER_PATH);
            const kept = JSON.parse(
              yield* Effect.promise(() => readFile(join(home, "computers.json"), "utf8")),
            );
            expect(kept.computers).toMatchObject([
              { id: STUDIO_ID, origin: `https://${STUDIO}:${ADDRESS_PORT}` },
            ]);
            // Added: knocked again, it is refused as added, asking nothing.
            const asked = studio.asked.length;
            expect(
              yield* dispatch("matter.computers.knock", STUDIO, CODE, null, null),
            ).toMatchObject({
              ok: false,
              failure: { code: "COMPUTER_ALREADY_ADDED" },
            });
            expect(studio.asked.length).toBe(asked);
          }),
        );
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "Cancel ends the knock's request there, so its card closes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const arrived = yield* Queue.unbounded<void>();
        const closed = yield* Queue.unbounded<void>();
        const studio = yield* computerAt((_request, _body, response) => {
          // Held: the person there hasn't answered.
          response.on("close", () => Queue.offerUnsafe(closed, undefined));
          Queue.offerUnsafe(arrived, undefined);
        });
        yield* withWindow(statusWith([[STUDIO, {}]]), { [STUDIO]: studio.port }, ({ dispatch }) =>
          Effect.gen(function* () {
            const waiting = yield* Effect.forkChild(
              dispatch("matter.computers.knock", STUDIO, CODE, null, null),
            );
            yield* Queue.take(arrived);
            yield* Fiber.interrupt(waiting);
            yield* Queue.take(closed);
          }),
        );
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "the last sheet closed ends the read under way: nothing is asked after it and nothing replaces looking; reopened, it reads once the gap since the last has passed",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const arrived = yield* Queue.unbounded<void>();
        const gone = yield* Queue.unbounded<void>();
        // The Studio takes each ask and holds it, unanswered.
        const studio = yield* computerAt((_request, _body, response) => {
          response.on("close", () => Queue.offerUnsafe(gone, undefined));
          Queue.offerUnsafe(arrived, undefined);
        });
        yield* withWindow(
          statusWith([[STUDIO, {}]]),
          { [STUDIO]: studio.port },
          ({ dispatch, home }) =>
            Effect.gen(function* () {
              const views = yield* Queue.unbounded<FoundView>();
              yield* (yield* FoundComputers).heard((view) => Queue.offerUnsafe(views, view));
              yield* dispatch("matter.computers.addShown", null);
              yield* Queue.take(arrived);
              yield* dispatch("matter.computers.addClosed", null);
              expect(yield* Queue.take(views)).toEqual({ kind: "looking" });
              // Its ask there ends with it, and its three seconds pass with nothing said.
              yield* Queue.take(gone);
              yield* TestClock.adjust("3 seconds");
              expect(yield* Queue.size(views)).toBe(0);
              expect(yield* dispatch("matter.computers.found")).toEqual({
                ok: true,
                value: { kind: "looking" },
              });

              // Open again within the gap: no read until the gap has passed.
              yield* dispatch("matter.computers.addShown", null);
              yield* TestClock.adjust("11 seconds");
              expect(yield* statusReads(home)).toBe(1);
              yield* TestClock.adjust("1 second");
              yield* Queue.take(arrived);
              expect(yield* statusReads(home)).toBe(2);
              yield* dispatch("matter.computers.addClosed", null);
            }),
        );
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "Tailscale signed out is said in its own words, never as no other computer found",
  () =>
    Effect.scoped(
      withWindow(JSON.stringify({ BackendState: "NeedsLogin", Self: null }), {}, ({ dispatch }) =>
        Effect.gen(function* () {
          const views = yield* Queue.unbounded<FoundView>();
          yield* (yield* FoundComputers).heard((view) => Queue.offerUnsafe(views, view));
          yield* dispatch("matter.computers.addShown", null);
          expect(yield* Queue.take(views)).toMatchObject({
            kind: "failed",
            problem: {
              code: "TAILSCALE_OFF",
              message: "Open Tailscale on this computer and sign in.",
            },
          });
          yield* dispatch("matter.computers.addClosed", null);
          expect(yield* Queue.take(views)).toEqual({ kind: "looking" });
          // Reopening after a Tailscale failure checks immediately instead of waiting out backoff.
          yield* dispatch("matter.computers.addShown", null);
          expect(yield* Queue.take(views)).toMatchObject({
            kind: "failed",
            problem: { code: "TAILSCALE_OFF" },
          });
          yield* dispatch("matter.computers.addClosed", null);
        }),
      ),
    ),
);
