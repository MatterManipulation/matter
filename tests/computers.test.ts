import { createHash } from "node:crypto";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it, test } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import {
  COMPUTER_ADD_BACK_PATH,
  COMPUTER_PAGE_BUNDLE_PATH,
  COMPUTER_PAGE_PATH,
  COMPUTER_PATH,
  COMPUTER_TICKET_PATH,
  COMPUTER_UNPAIR_PATH,
  type ComputerPage,
  NOT_PAIRED_HEADER,
} from "../src/contract/computer-paths.ts";
import type { Computer } from "../src/contract/computers.ts";
import { REMOVE_ASK_MS, REMOVE_SETTLE_MS } from "../src/contract/computers.ts";
import {
  computerOrigins,
  type Origins,
  originsAt,
  pageFile,
  pageListings,
} from "../src/contract/page-files.ts";
import { Connections } from "../src/door/connections.ts";
import { DEVICE_TICKET_MS, deviceTickets } from "../src/door/device-tickets.ts";
import type { Device } from "../src/door/devices.ts";
import { Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { ticketAdmitted } from "../src/door/session.ts";
import { nameFor, PLATFORM, startingName, ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { startHome } from "../src/home/home-format.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import { asThisPage, Computers } from "../src/server/computers.ts";
import { type Handled, registerDoorHandlers } from "../src/server/door-handlers.ts";
import { IMPORT_MAP, listenerServices, listening, NAME } from "./listener-fixture.ts";
import { owners } from "./main-owners.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

const paired = (id: string) => ({
  device: { id, name: "Matter on mac", paired: 0, origin: `https://${NAME}:4000` } as Device,
  token: `token-of-${id}`,
});

test("a device's ticket opens once, within its minute, and its next replaces it", () => {
  let now = 0;
  const tickets = deviceTickets(() => now);
  const first = tickets.issue(paired("a"));
  expect(tickets.redeem(first)?.device.id).toBe("a");
  expect(tickets.redeem(first)).toBeUndefined();

  const late = tickets.issue(paired("a"));
  now += DEVICE_TICKET_MS;
  expect(tickets.redeem(late)).toBeUndefined();

  const replaced = tickets.issue(paired("a"));
  const next = tickets.issue(paired("a"));
  const other = tickets.issue(paired("b"));
  expect(tickets.redeem(replaced)).toBeUndefined();
  expect(tickets.redeem(next)?.device.id).toBe("a");
  expect(tickets.redeem(other)?.device.id).toBe("b");
  expect(tickets.redeem("guessed")).toBeUndefined();
});

test("a computer's starting name is its host name's first label", () => {
  expect(startingName("studio.local")).toBe("studio");
  expect(startingName("laptop")).toBe("laptop");
  expect(startingName("")).toBe("Computer");
});

test("a computer starts with the name its system shows people: a Mac's Computer Name, Linux's pretty host name, else its host name's first label", () => {
  const host = "studio-f2d3.local";
  expect(nameFor({ platform: "darwin", host, macName: "Ada's MacBook Pro\n" })).toBe(
    "Ada's MacBook Pro",
  );
  expect(
    nameFor({
      platform: "linux",
      host,
      machineInfo: 'CHASSIS=desktop\nPRETTY_HOSTNAME="Ada\'s \\"Studio\\""\n',
    }),
  ).toBe('Ada\'s "Studio"');
  expect(nameFor({ platform: "linux", host, machineInfo: "PRETTY_HOSTNAME=Studio\n" })).toBe(
    "Studio",
  );
  // None set, an empty one, a read that failed, or Windows: the host name's first label.
  expect(nameFor({ platform: "linux", host, machineInfo: "CHASSIS=desktop\n" })).toBe(
    "studio-f2d3",
  );
  expect(nameFor({ platform: "linux", host, machineInfo: 'PRETTY_HOSTNAME=""\n' })).toBe(
    "studio-f2d3",
  );
  expect(nameFor({ platform: "darwin", host, macName: undefined })).toBe("studio-f2d3");
  expect(nameFor({ platform: "win32", host: "TOWER" })).toBe("TOWER");
  // As long as a name may be, counted in characters.
  expect(nameFor({ platform: "darwin", host, macName: "é".repeat(80) })).toBe("é".repeat(64));
  // Control characters are stripped and slicing never leaves trailing whitespace.
  expect(nameFor({ platform: "darwin", host, macName: `${"a".repeat(63)} b` })).toBe(
    "a".repeat(63),
  );
  expect(nameFor({ platform: "linux", host, machineInfo: 'PRETTY_HOSTNAME="Studio\tOne"\n' })).toBe(
    "Studio One",
  );
});

const thisComputer = (home: string) =>
  ThisComputer.layer.pipe(Layer.provideMerge(HomeFiles.layer), Layer.provide(Home.layerTest(home)));

const keptComputerIn = (home: string) =>
  Effect.promise(
    async () => JSON.parse(await readFile(join(home, "computer.json"), "utf8")) as unknown,
  );

it.effect(
  "a home that keeps no icon reads with its system's; a picked one is kept, told and read again, and picking the system's keeps none",
  () =>
    Effect.gen(function* () {
      const kept = { id: "00000000-0000-4000-8000-000000000001", name: "studio" };
      const home = yield* Effect.promise(() => tempFolder("computer-icon"));
      yield* Effect.promise(() => writeFile(join(home, "computer.json"), JSON.stringify(kept)));
      const detected = detectedIcon(PLATFORM);
      const other = detected === "server" ? "laptop" : "server";
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        expect(yield* self.now).toMatchObject({ ...kept, icon: detected });
        const told: Computer[] = [];
        yield* self.heard((computer) => void told.push(computer));
        expect(yield* self.change({ icon: other })).toMatchObject({ ...kept, icon: other });
        expect(yield* keptComputerIn(home)).toEqual({ ...kept, icon: other });
        expect(told.map(({ icon }) => icon)).toEqual([other]);
        // A rename keeps the icon picked.
        yield* self.change({ name: "workshop" });
        expect(yield* keptComputerIn(home)).toEqual({ ...kept, name: "workshop", icon: other });
      }).pipe(Effect.scoped, Effect.provide(thisComputer(home)));
      // Read again as Matter starts: the pick stands.
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        expect((yield* self.now).icon).toBe(other);
        yield* self.change({ icon: detected });
        expect(yield* keptComputerIn(home)).toEqual({ ...kept, name: "workshop" });
        expect((yield* self.now).icon).toBe(detected);
      }).pipe(Effect.provide(thisComputer(home)));
    }),
);

it.effect(
  "a name pairing would refuse is refused before it is kept: a break of any kind, a control character; one cut to its length ends in no space",
  () =>
    Effect.gen(function* () {
      const kept = { id: "00000000-0000-4000-8000-000000000001", name: "studio" };
      const home = yield* Effect.promise(() => tempFolder("computer-name"));
      yield* Effect.promise(() => writeFile(join(home, "computer.json"), JSON.stringify(kept)));
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        for (const name of [
          "a\nb",
          "a\r\nb",
          "a\tb",
          "a\u0000b",
          "a\u0085b",
          "a\u2028b",
          "a\u2029b",
        ])
          expect(yield* Effect.flip(self.change({ name }))).toMatchObject({
            code: "COMPUTER_NAME_NOT_ONE_LINE",
          });
        expect(yield* keptComputerIn(home)).toEqual(kept);
        expect((yield* self.now).name).toBe("studio");
        // At its edges a break is trimmed, as a space is.
        expect((yield* self.change({ name: " attic\n" })).name).toBe("attic");
        // The 64th character a space: the name ends before it.
        expect((yield* self.change({ name: `${"x".repeat(63)} y` })).name).toBe("x".repeat(63));
      }).pipe(Effect.provide(thisComputer(home)));
    }),
);

/** A home whose `tailscale` says the fixture's name, holding `computers`. */
async function homeWith(computers?: unknown) {
  const home = await tempFolder("computers");
  startHome(home);
  await tailscaleIn(home);
  if (computers !== undefined)
    await writeFile(join(home, "computers.json"), JSON.stringify({ computers }));
  return home;
}

const KEPT = {
  id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e",
  name: "studio",
  origin: "https://studio.example.ts.net:4100",
  session: "s".repeat(43),
};

/** A port nothing listens on: one the system gave and took back. */
const closedPort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

it.effect.skipIf(process.platform === "win32")(
  "only Matter's window lists, adds, removes and buys: a device paired here is told who this computer is and nothing of the computers it reaches",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([KEPT]));
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const connections = yield* Connections;
        const window = testSides();
        const phone = testSides();
        const page = yield* connections.open("window", window.sides);
        const device = yield* connections.open({ device: "a-device" }, phone.sides);
        const desk = yield* connections.open("desk", {
          ...testSides().sides,
          ask: () => Effect.void,
        });
        const door = makeDoor<Handled>(() => {});
        yield* registerDoorHandlers(door);
        const self = yield* (yield* ThisComputer).now;

        const first = yield* door.snapshot(device);
        expect(first["matter.computer"]).toEqual(self);
        // It says its system, which its record never keeps.
        expect(self.platform).toBe(`${process.platform}-${process.arch}`);
        const kept = JSON.parse(
          yield* Effect.promise(() => readFile(join(home, "computer.json"), "utf8")),
        );
        expect(Object.keys(kept).sort()).toEqual(["id", "name"]);
        expect(JSON.stringify(first)).not.toContain(KEPT.origin);
        for (const [path, args] of [
          ["matter.computers.snapshot", []],
          ["matter.computers.add", [`https://${NAME}:4000/pair#token`, CODE]],
          ["matter.computers.remove", [KEPT.id]],
          ["matter.computers.ticket", [KEPT.id]],
        ] as const)
          expect(yield* door.dispatch(device, path, args)).toMatchObject({
            ok: false,
            failure: { code: "ON_THE_COMPUTER" },
          });

        // What a picker in Matter's window or on a paired device calls: kept, and told to every connection.
        expect(yield* door.dispatch(page, "matter.computers.icon", ["cloud"])).toEqual({
          ok: true,
          value: { ...self, icon: "cloud" },
        });
        expect(heardOn(phone.heard, "matter.onComputer")).toEqual([[{ ...self, icon: "cloud" }]]);
        expect(yield* door.dispatch(device, "matter.computers.icon", ["laptop"])).toEqual({
          ok: true,
          value: { ...self, icon: "laptop" },
        });
        expect(heardOn(window.heard, "matter.onComputer")).toEqual([
          [{ ...self, icon: "cloud" }],
          [{ ...self, icon: "laptop" }],
        ]);
        expect(yield* door.dispatch(page, "matter.computers.icon", ["toaster"])).toMatchObject({
          ok: false,
        });
        expect((yield* (yield* ThisComputer).now).icon).toBe("laptop");

        const { session: _session, ...shown } = KEPT;
        // A name pairing would refuse is refused the window and a paired device alike.
        for (const asker of [page, device])
          expect(yield* door.dispatch(asker, "matter.computers.rename", ["a\nb"])).toMatchObject({
            ok: false,
            failure: { code: "COMPUTER_NAME_NOT_ONE_LINE" },
          });
        expect((yield* (yield* ThisComputer).now).name).toBe(self.name);

        // Desk connection is refused renaming and picking the icon.
        for (const [path, args] of [
          ["matter.computers.rename", ["nope"]],
          ["matter.computers.icon", ["laptop"]],
        ] as const)
          expect(yield* door.dispatch(desk, path, args)).toMatchObject({
            ok: false,
            failure: { code: "NOT_ALLOWED" },
          });

        expect(yield* door.dispatch(page, "matter.computers.snapshot", [])).toEqual({
          ok: true,
          value: { ok: true, computers: [shown] },
        });
        // Forgotten here: the window hears it, the phone doesn't. That
        // computer isn't there to answer: whether it still lists this one isn't known.
        expect(yield* door.dispatch(page, "matter.computers.remove", [KEPT.id])).toEqual({
          ok: true,
          value: { there: "unconfirmed" },
        });
        const none = { ok: true, computers: [] };
        expect(heardOn(window.heard, "matter.computers.onChange")).toEqual([[none]]);
        expect(heardOn(phone.heard, "matter.computers.onChange")).toEqual([]);
        const file = JSON.parse(
          yield* Effect.promise(() => readFile(join(home, "computers.json"), "utf8")),
        );
        expect(file).toEqual({ computers: [] });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "adding refuses what isn't a link and this computer's own link before anything is sent, and one of a computer added that can't be asked whether it still lets this one in; a computer that doesn't answer is unreachable; none of it says a session",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([KEPT]));
      const port = yield* Effect.promise(closedPort);
      const { layer } = yield* Effect.promise(() =>
        owners(home, { reach: () => new URL(`http://127.0.0.1:${port}`) }),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const devices = yield* Devices;
        yield* devices.listening({ address: ADDRESS_PORT, door: 4000 });
        const failed = (link: string) => Effect.flip(computers.add(link, CODE, null));

        for (const link of [
          "",
          "not a link",
          `http://${NAME}:4000/pair#token`,
          `https://${NAME}:4000/pair`,
        ])
          expect(yield* failed(link)).toMatchObject({ code: "COMPUTER_LINK_UNREADABLE" });
        const own = yield* devices.link("terminal", yes);
        expect(yield* failed(own)).toMatchObject({ code: "COMPUTER_IS_THIS_ONE" });
        // The link still works: refusing it spent nothing.
        expect(devices.isLink(new URL(own).hash.slice(1))).toBe(true);
        expect(yield* failed(`${KEPT.origin}/pair#token`)).toMatchObject({
          code: "COMPUTER_ALREADY_ADDED",
          message: "studio is already added.",
        });
        const unreachable = yield* failed(`https://${NAME}:4200/pair#token`);
        expect(unreachable).toMatchObject({ code: "COMPUTER_UNREACHABLE" });
        const ticket = yield* Effect.flip(computers.ticket(KEPT.id));
        expect(ticket).toMatchObject({
          code: "COMPUTER_UNREACHABLE",
          message: "Matter couldn't reach studio.",
        });
        for (const failure of [unreachable, ticket])
          expect(`${failure.message} ${failure.guidance} ${JSON.stringify(failure)}`).not.toContain(
            KEPT.session,
          );
        // Not added here: a plain 404, asked of nobody; only a read is asked.
        const x = { pathname: "/x", search: "" };
        const forward = (id: string, method = "GET") =>
          Effect.promise(() =>
            computers.forward(id, new Request("http://door/x", { method }), x),
          ).pipe(Effect.map(({ status }) => status));
        expect(yield* forward(KEPT.id.replace("6", "7"))).toBe(404);
        expect(yield* forward(KEPT.id)).toBe(502);
        expect(yield* forward(KEPT.id, "HEAD")).toBe(502);
        for (const method of ["POST", "PUT", "DELETE"])
          expect(yield* forward(KEPT.id, method)).toBe(405);
      }).pipe(Effect.provide(layer));
    }),
);

/** A computer asleep: it takes each connection and answers nothing, or (as an
 * older Matter that omits `computer` from its ticket) answers the ticket and
 * then nothing when asked who it is. `asked` hears each request. */
const asleep = (answersTicketOnly: boolean, asked: (path: string) => void) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<Server>((listening) => {
          const server = createHttpServer((request, response) => {
            asked(request.url ?? "");
            if (answersTicketOnly && request.url === COMPUTER_TICKET_PATH)
              response.end(JSON.stringify({ ticket: "t" }));
          });
          server.listen(0, "127.0.0.1", () => listening(server));
        }),
    ),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((closed) => {
            server.closeAllConnections();
            server.close(() => closed());
          }),
      ),
  );

it.effect.skipIf(process.platform === "win32")(
  "a ticket is bought with POST and sends no legacy computer-ID backfill header",
  () =>
    Effect.gen(function* () {
      const seen: { method?: string; header?: string | string[] }[] = [];
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<Server>((listening) => {
              const made = createHttpServer((request, response) => {
                if (request.url === COMPUTER_PATH)
                  return response.end(
                    JSON.stringify({ id: KEPT.id, name: "studio", build: __MATTER_BUILD__ }),
                  );
                seen.push({ method: request.method, header: request.headers["matter-computer"] });
                response.setHeader("content-type", "application/json");
                response.end(JSON.stringify({ ticket: "t" }));
              });
              made.listen(0, "127.0.0.1", () => listening(made));
            }),
        ),
        (made) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                made.closeAllConnections();
                made.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([KEPT]));
      const { layer } = yield* Effect.promise(() =>
        owners(home, { reach: () => new URL(`http://127.0.0.1:${port}`) }),
      );
      yield* Effect.gen(function* () {
        expect(yield* (yield* Computers).ticket(KEPT.id)).toMatchObject({ ticket: "t" });
        expect(seen).toEqual([{ method: "POST", header: undefined }]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

it.effect.skipIf(process.platform === "win32")(
  "a ticket is asked on connections of its own: one kept from before, dead since with no close, holds it up for nothing",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<Server>((listening) => {
              const asked = new WeakSet<object>();
              const made = createHttpServer((request, response) => {
                // A connection's second request is on one that died meanwhile.
                if (asked.has(request.socket)) return;
                asked.add(request.socket);
                response.end(
                  request.url === COMPUTER_PATH
                    ? JSON.stringify({ id: KEPT.id, name: "studio", build: __MATTER_BUILD__ })
                    : JSON.stringify({ ticket: "t" }),
                );
              });
              made.listen(0, "127.0.0.1", () => listening(made));
            }),
        ),
        (made) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                made.closeAllConnections();
                made.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([KEPT]));
      const { layer } = yield* Effect.promise(() =>
        owners(home, { reach: () => new URL(`http://127.0.0.1:${port}`) }),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        expect(yield* computers.ticket(KEPT.id)).toMatchObject({ ticket: "t" });
        expect(yield* computers.ticket(KEPT.id)).toMatchObject({ ticket: "t" });
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  5_000,
);

it.effect.skipIf(process.platform === "win32")(
  "a computer asleep reads as not reachable once ten seconds pass, by the clock, whether it says nothing of who it is or nothing of the ticket",
  () =>
    Effect.gen(function* () {
      for (const [answersTicketOnly, waitsAt] of [
        [false, COMPUTER_TICKET_PATH],
        [true, COMPUTER_PATH],
      ] as const) {
        const reached = yield* Deferred.make<void>();
        const server = yield* asleep(answersTicketOnly, (path) => {
          if (path === waitsAt) Deferred.doneUnsafe(reached, Effect.void);
        });
        const { port } = server.address() as { port: number };
        const home = yield* Effect.promise(() => homeWith([KEPT]));
        const { layer } = yield* Effect.promise(() =>
          owners(home, { reach: () => new URL(`http://127.0.0.1:${port}`) }),
        );
        yield* Effect.gen(function* () {
          const computers = yield* Computers;
          const ticket = yield* Effect.forkChild(Effect.flip(computers.ticket(KEPT.id)));
          yield* Deferred.await(reached);
          yield* TestClock.adjust("9999 millis");
          expect(ticket.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust("1 millis");
          expect(yield* Fiber.join(ticket)).toMatchObject({
            code: "COMPUTER_UNREACHABLE",
            message: "Matter couldn't reach studio.",
          });
        }).pipe(Effect.provide(layer));
      }
    }).pipe(Effect.scoped),
);

/** A page folder of three files, each modified at `modified` (seconds). */
const pageFolder = async (modified: number) => {
  const ui = await tempFolder("computers-page");
  await mkdir(join(ui, "vendor", "effect"), { recursive: true });
  const files = {
    "index.html": `<script type="importmap">${IMPORT_MAP}</script>`,
    "vendor/effect/Effect.js": "export const gen = 1;",
    "assets/chunk.js": "export const later = 1;",
  };
  await mkdir(join(ui, "assets"));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(ui, name), content);
    await utimes(join(ui, name), modified, modified);
  }
  return ui;
};

/** The page's listing in `ui`, through a reader that counts the files it reads. */
const countedListing = (ui: string) => {
  const reads: string[] = [];
  return Effect.map(
    pageListings(ui, (file) => {
      reads.push(file);
      return readFile(file);
    }),
    (listing) => ({ listing, reads }),
  );
};

it.effect("two page folders of the same bytes say the same page, whenever each was written", () =>
  Effect.gen(function* () {
    const [early, late] = yield* Effect.promise(() =>
      Promise.all([pageFolder(1_000_000), pageFolder(2_000_000)]),
    );
    const one = yield* (yield* pageListings(early))();
    const other = yield* (yield* pageListings(late))();
    expect(other).toEqual(one);
    expect(one).toEqual({
      page: "ey8cOK2FcXW_uKJD7L992zgToyMOxXCvrulKFWQXJ9Q",
      files: ["/", "/assets/chunk.js", "/vendor/effect/Effect"],
      sizes: [102, 23, 21],
      hashes: [
        "CAkY9YXEI1gfUhRTfJNh0hOn1PEbcCm9AbJpBrS5x-0",
        "Iqq7qywZk2w3IrwuUoPYGGlJyUo_alV28YVIAnt_jww",
        "4thfdSqPEzJLGmf3PyUMa7nKrZdbg9ZDsVYsJEw1VdY",
      ],
    });
  }),
);

it.effect(
  "the page is read once and kept while its files' stats stay; a rewrite of the same size is read again",
  () =>
    Effect.gen(function* () {
      const ui = yield* Effect.promise(() => pageFolder(1_000_000));
      const { listing, reads } = yield* countedListing(ui);
      const first = yield* listing();
      expect(reads).toHaveLength(3);
      expect(yield* listing()).toEqual(first);
      expect(reads).toHaveLength(3);
      // The same name and size, other bytes, written later, as a real write is.
      const chunk = join(ui, "assets", "chunk.js");
      yield* Effect.promise(async () => {
        await writeFile(chunk, "export const later = 2;");
        await utimes(chunk, 1_000_001, 1_000_001);
      });
      const rewritten = yield* listing();
      expect(reads).toHaveLength(6);
      expect(rewritten.files).toEqual(first.files);
      expect(rewritten.page).toBe("6GlZywg9WPcCJfEc0kNF8GAGezdW0vx52vKL3yHEuBQ");
      expect(rewritten.sizes).toEqual(first.sizes);
      expect(rewritten.hashes).toEqual([
        first.hashes[0],
        "w7GyXz7tpPLEO4qfif6nGc_Y8zFTnaxDlUPoAtPDlYQ",
        first.hashes[2],
      ]);
    }),
);

test("a forwarded answer names the origins this page loads it under, not the other computer's", async () => {
  const ui = await tempFolder("computers-page");
  await writeFile(join(ui, "index.html"), '<script type="importmap">{}</script>');
  const there = originsAt(KEPT.origin);
  const here = computerOrigins(KEPT.id);
  const page = (origins: Origins) =>
    Effect.runPromise(
      pageFile(ui, new URL("app://matter/index.html"), origins, { held: null, encodings: null }),
    );
  const answered = await page(there);
  if (!answered) throw new Error("No page");
  answered.headers.set("access-control-allow-origin", there.matter);
  const renamed = asThisPage(answered, there, here);
  expect(renamed.headers.get("content-security-policy")).toBe(
    (await page(here))?.headers.get("content-security-policy"),
  );
  expect(renamed.headers.get("content-security-policy")).toContain(
    `app://files/computers/${KEPT.id}/`,
  );
  expect(renamed.headers.get("access-control-allow-origin")).toBe("app://matter");
  // Another origin, one only beginning with this one's, is left as it is.
  const other = new Response(null, {
    headers: { "access-control-allow-origin": `${KEPT.origin}0` },
  });
  expect(asThisPage(other, there, here).headers.get("access-control-allow-origin")).toBe(
    `${KEPT.origin}0`,
  );
});

it.effect(
  "a paired device asks for the whole page: each of its own files, by the path the page asks, and nothing else; anyone else gets the 404",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, origin, files } = yield* listening;
      // A file in the page's folder where a package's path is: never the page's.
      yield* Effect.promise(async () => {
        await mkdir(join(files.ui, "quarks"));
        await writeFile(join(files.ui, "quarks", "stray.js"), "export {};");
      });
      const { cookie } = yield* device;
      const asDevice = { cookie, origin };
      for (const headers of [{}, signed, { cookie, origin: "https://elsewhere.example" }] as Record<
        string,
        string
      >[])
        expect((yield* Effect.promise(() => send("GET", COMPUTER_PAGE_PATH, headers))).status).toBe(
          404,
        );
      const read = () =>
        Effect.map(
          Effect.promise(() => send("GET", COMPUTER_PAGE_PATH, asDevice)),
          (answered) => JSON.parse(answered.body.toString()) as ComputerPage,
        );
      const page = yield* read();
      expect(page).toEqual({
        build: __MATTER_BUILD__,
        page: expect.any(String),
        sizes: expect.any(Array),
        hashes: expect.any(Array),
        files: [
          "/",
          "/assets/chunk-c1.js",
          "/fonts/face.woff2",
          "/vendor/effect/Effect",
          "/vendor/react.js",
          "/vendor/words.js",
        ],
      });
      const sizes: number[] = [];
      const hashes: string[] = [];
      for (const path of page.files) {
        const answer = yield* Effect.promise(() => send("GET", path, asDevice));
        expect(answer.status, path).toBe(200);
        sizes.push(answer.body.length);
        hashes.push(createHash("sha256").update(answer.body).digest("base64url"));
      }
      expect(page.sizes).toEqual(sizes);
      expect(page.hashes).toEqual(hashes);
      const head = yield* Effect.promise(() => send("HEAD", "/vendor/effect/Effect", asDevice));
      expect(head.status).toBe(200);
      expect(head.body.length).toBe(0);
      expect(head.headers["content-type"]).toBe("text/javascript");
      expect(head.headers["content-length"]).toBe(String(sizes[3]));
      expect((yield* Effect.promise(() => send("GET", "/quarks/stray.js", asDevice))).status).toBe(
        404,
      );
      // The fingerprint names the files: the same for an unchanged folder, and
      // another once a listed file's content changes under the same name.
      expect((yield* read()).page).toBe(page.page);
      yield* Effect.promise(() =>
        writeFile(join(files.ui, "assets", "chunk-c1.js"), "export const later = 2, again = 3;"),
      );
      const changed = yield* read();
      expect(changed.files).toEqual(page.files);
      expect(changed.sizes[1]).toBe(Buffer.byteLength("export const later = 2, again = 3;"));
      expect(changed.page).not.toBe(page.page);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

const unpackBundle = (raw: Buffer) => {
  const entries: Array<{
    path: string;
    length: number;
    headers: Record<string, string>;
    body: Buffer;
  }> = [];
  let offset = 0;
  while (offset < raw.byteLength) {
    const headerLen = raw.readUInt32BE(offset);
    offset += 4;
    const meta = JSON.parse(raw.subarray(offset, offset + headerLen).toString("utf8")) as {
      path: string;
      length: number;
      headers: Record<string, string>;
    };
    offset += headerLen;
    const body = raw.subarray(offset, offset + meta.length);
    offset += meta.length;
    entries.push({ ...meta, body });
  }
  return entries;
};

it.effect(
  "a paired device downloads missing page files in one compressed bundle; invalid requests get 400, stale fingerprints 409, and anyone else 404",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, origin, files } = yield* listening;
      const { cookie } = yield* device;
      const asDevice = { cookie, origin, "content-type": "application/json" };
      const page = JSON.parse(
        (yield* Effect.promise(() => send("GET", COMPUTER_PAGE_PATH, asDevice))).body.toString(),
      ) as ComputerPage;
      const payload = JSON.stringify({ page: page.page, files: page.files });

      for (const headers of [{}, signed, { cookie, origin: "https://elsewhere.example" }] as Record<
        string,
        string
      >[]) {
        expect(
          (yield* Effect.promise(() => send("POST", COMPUTER_PAGE_BUNDLE_PATH, headers, payload)))
            .status,
        ).toBe(404);
      }

      // Gzip and brotli streams both decode to the exact requested files and headers.
      for (const [accept, decode] of [
        ["gzip", gunzipSync],
        ["br, gzip", brotliDecompressSync],
      ] as const) {
        const res = yield* Effect.promise(() =>
          send(
            "POST",
            COMPUTER_PAGE_BUNDLE_PATH,
            { ...asDevice, "accept-encoding": accept },
            payload,
          ),
        );
        expect(res.status).toBe(200);
        expect(res.headers["content-encoding"]).toBe(accept.startsWith("br") ? "br" : "gzip");
        expect(res.headers["content-type"]).toBe("application/octet-stream");
        const unpacked = unpackBundle(decode(res.body));
        expect(unpacked.map((entry) => entry.path)).toEqual(page.files);
        expect(unpacked.map((entry) => entry.body.byteLength)).toEqual(page.sizes);
        expect(
          unpacked.map((entry) => createHash("sha256").update(entry.body).digest("base64url")),
        ).toEqual(page.hashes);
        const directRoot = yield* Effect.promise(() => send("GET", "/", { cookie, origin }));
        expect(unpacked[0]?.headers["content-security-policy"]).toBe(
          directRoot.headers["content-security-policy"],
        );
        expect(unpacked[0]?.headers["matter-insets"]).toBe("css");
        expect(unpacked[1]?.headers["content-type"]).toBe("text/javascript");
      }

      // Bad payloads: empty list, duplicate path, unknown path.
      for (const bad of [
        JSON.stringify({ page: page.page, files: [] }),
        JSON.stringify({ page: page.page, files: ["/", "/"] }),
        JSON.stringify({ page: page.page, files: ["/quarks/stray.js"] }),
        JSON.stringify({ page: page.page, files: ["/../index.html"] }),
      ]) {
        expect(
          (yield* Effect.promise(() => send("POST", COMPUTER_PAGE_BUNDLE_PATH, asDevice, bad)))
            .status,
        ).toBe(400);
      }

      // A stale fingerprint after a file changes on disk answers 409.
      yield* Effect.promise(() =>
        writeFile(join(files.ui, "assets", "chunk-c1.js"), "export const changed = 9;"),
      );
      expect(
        (yield* Effect.promise(() => send("POST", COMPUTER_PAGE_BUNDLE_PATH, asDevice, payload)))
          .status,
      ).toBe(409);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "a paired device asks who the computer is and buys a ticket; anyone else gets the 404; a program that pairs names itself in one plain line",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, origin, self, tickets, devices } = yield* listening;
      const { cookie, device: paired } = yield* device;
      const asDevice = { cookie, origin };
      for (const headers of [{}, signed, { cookie, origin: "https://elsewhere.example" }] as Record<
        string,
        string
      >[]) {
        expect((yield* Effect.promise(() => send("GET", COMPUTER_PATH, headers))).status).toBe(404);
        expect(
          (yield* Effect.promise(() => send("POST", COMPUTER_TICKET_PATH, headers))).status,
        ).toBe(404);
      }
      const said = yield* Effect.promise(() => send("GET", COMPUTER_PATH, asDevice));
      const saidBody = JSON.parse(said.body.toString());
      // A development run's: its version orders nothing.
      expect(saidBody).toEqual({
        ...self,
        build: __MATTER_BUILD__,
        version: "0.0.0-test",
        release: false,
        platform: `${process.platform}-${process.arch}`,
        // The ID it knows the asker by: its device's here.
        you: paired.id,
      });
      expect(said.headers["set-cookie"]).toBeUndefined();
      const bought = yield* Effect.promise(() => send("POST", COMPUTER_TICKET_PATH, asDevice));
      const { ticket, computer } = JSON.parse(bought.body.toString()) as {
        ticket: string;
        computer: unknown;
      };
      expect(computer).toEqual(saidBody);
      expect(ticketAdmitted(devices, tickets.redeem(ticket), new Headers())).toMatchObject({
        kind: "device",
        device: paired.id,
      });
      // Bought, then unpaired: it admits nothing at the upgrade.
      const unpairedTicket = JSON.parse(
        (yield* Effect.promise(() => send("POST", COMPUTER_TICKET_PATH, asDevice))).body.toString(),
      ).ticket as string;
      yield* devices.unpair(paired.id);
      expect(
        ticketAdmitted(devices, tickets.redeem(unpairedTicket), new Headers()),
      ).toBeUndefined();

      // The name a program gives itself, or none: one of control characters,
      // spaces around it or past 80 characters is refused before the link is spent.
      const host = `${NAME}:${ADDRESS_PORT}`;
      const link = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
      for (const name of ["", " Matter", "Matter\non mac", "m".repeat(81)])
        expect(
          (yield* Effect.promise(() =>
            send(
              "POST",
              "/pair",
              { origin, host },
              new URLSearchParams({ token: link, code: CODE, name }).toString(),
            ),
          )).status,
          JSON.stringify(name),
        ).toBe(404);
      const named = yield* Effect.promise(() =>
        send(
          "POST",
          "/pair",
          { origin, host },
          new URLSearchParams({ token: link, code: CODE, name: "Matter on mac" }).toString(),
        ),
      );
      expect(named.status).toBe(204);
      const view = yield* devices.view;
      expect(view.ok && view.devices.map(({ name }) => name)).toEqual(["Matter on mac"]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "a paired session unpairs its own device by one request, whatever it sends, and no other; anyone else gets the 404",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, origin, devices } = yield* listening;
      const mine = yield* device;
      const other = yield* device;
      const unpair = (headers: Record<string, string>, body?: string) =>
        Effect.promise(() => send("POST", COMPUTER_UNPAIR_PATH, headers, body));
      const pairedNow = () =>
        [mine, other].filter(({ token }) => devices.whose(token) !== undefined).length;
      for (const headers of [
        {},
        signed,
        { cookie: mine.cookie, origin: "https://elsewhere.example" },
      ] as Record<string, string>[])
        expect((yield* unpair(headers)).status).toBe(404);
      // Only its post: a read of the path is the page's, and changes nothing.
      expect(
        (yield* Effect.promise(() =>
          send("GET", COMPUTER_UNPAIR_PATH, { cookie: mine.cookie, origin }),
        )).status,
      ).toBe(404);
      expect(pairedNow()).toBe(2);
      // The device its session is, whatever its body names.
      const done = yield* unpair(
        { cookie: mine.cookie, origin, "content-type": "application/json" },
        JSON.stringify({ device: other.device.id }),
      );
      expect({ status: done.status, body: done.body.toString() }).toEqual({
        status: 204,
        body: "",
      });
      expect(devices.whose(mine.token)).toBeUndefined();
      expect(devices.whose(other.token)?.id).toBe(other.device.id);
      // Asked again, it is told in Matter's own word that it isn't paired.
      const again = yield* unpair({ cookie: mine.cookie, origin });
      expect({ status: again.status, marked: again.headers[NOT_PAIRED_HEADER] }).toEqual({
        status: 404,
        marked: "1",
      });
      expect(devices.whose(other.token)?.id).toBe(other.device.id);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "the add-back route takes one link from a paired computer's session and nothing else: anyone else gets the 404, a phone the 403, any other body the 400, and a link it can't add adds nothing",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, computerDevice, origin, computers } = yield* listening;
      const phone = yield* device;
      const mine = yield* computerDevice("7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928");
      const post = (headers: Record<string, string>, body: string) =>
        Effect.map(
          Effect.promise(() =>
            send(
              "POST",
              COMPUTER_ADD_BACK_PATH,
              { "content-type": "application/json", ...headers },
              body,
            ),
          ),
          ({ status }) => status,
        );
      const asDevice = { cookie: mine.cookie, origin };
      const link = JSON.stringify({ link: "https://elsewhere.example.ts.net:7345/pair#token" });
      for (const headers of [
        {},
        signed,
        { cookie: mine.cookie, origin: "https://elsewhere.example" },
      ] as Record<string, string>[])
        expect(yield* post(headers, link)).toBe(404);
      // A phone's session: no computer to add back.
      expect(yield* post({ cookie: phone.cookie, origin }, link)).toBe(403);
      for (const body of [
        "not json",
        "{}",
        JSON.stringify({ link: "https://a.example.ts.net:7345/pair#t", also: "more" }),
        JSON.stringify({ link: "x".repeat(5000) }),
      ])
        expect(yield* post(asDevice, body), body.slice(0, 40)).toBe(400);
      // A word that isn't a link, or a link outside the person's network: refused, nothing kept.
      expect(yield* post(asDevice, JSON.stringify({ link: "not a link" }))).toBe(500);
      expect(
        yield* post(asDevice, JSON.stringify({ link: "https://example.com:7345/pair#t" })),
      ).toBe(500);
      expect(yield* computers.listed).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

/** A computer that takes the connection and never answers: an add waits on
 * it, and `arrived` says the add reached it. */
const takesAndSaysNothing = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ port: number; close: () => void; arrived: Promise<void> }>((ready) => {
        let arrive: () => void = () => {};
        const arrived = new Promise<void>((done) => {
          arrive = done;
        });
        const sockets: import("node:net").Socket[] = [];
        const server = createServer((socket) => {
          sockets.push(socket);
          arrive();
        });
        server.listen(0, "127.0.0.1", () =>
          ready({
            port: (server.address() as { port: number }).port,
            arrived,
            close: () => {
              for (const socket of sockets) socket.destroy();
              server.close();
            },
          }),
        );
      }),
  ),
  ({ close }) => Effect.sync(close),
);

it.effect(
  "an add-back lives as long as its session: the device unpaired while its add runs is answered not paired, Remote access turned off is answered away, and nothing is kept",
  () =>
    Effect.gen(function* () {
      const { send, computerDevice, origin, computers, devices } = yield* listening;
      const mine = yield* computerDevice("7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928");
      const addBackWhile = (lets: Effect.Effect<unknown, unknown>) =>
        Effect.gen(function* () {
          const held = yield* takesAndSaysNothing;
          const answer = yield* Effect.forkChild(
            Effect.promise(() =>
              send(
                "POST",
                COMPUTER_ADD_BACK_PATH,
                { "content-type": "application/json", cookie: mine.cookie, origin },
                JSON.stringify({ link: `https://127.0.0.1:${held.port}/pair#token` }),
              ),
            ),
          );
          yield* Effect.promise(() => held.arrived);
          yield* lets;
          const said = yield* Fiber.join(answer);
          return { status: said.status, marked: said.headers[NOT_PAIRED_HEADER] };
        }).pipe(Effect.scoped);
      // Off unpairs nothing: away, which that computer tries again.
      expect(yield* addBackWhile(devices.serve(false))).toEqual({
        status: 503,
        marked: undefined,
      });
      expect(yield* computers.listed).toEqual([]);
      yield* devices.serve(true);
      expect(yield* addBackWhile(devices.unpair(mine.device.id))).toEqual({
        status: 404,
        marked: "1",
      });
      expect(yield* computers.listed).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

/** Another computer on loopback: `unpair` answers Remove's one request, and
 * every other path its own word that this one isn't paired. `asked` hears
 * each request's method and path. */
const unpairing = (unpair: number | "notPaired", asked: string[]) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<Server>((listening) => {
          const server = createHttpServer((request, response) => {
            asked.push(`${request.method} ${request.url}`);
            request.resume();
            const answer = request.url === COMPUTER_UNPAIR_PATH ? unpair : "notPaired";
            if (answer === "notPaired")
              return response.writeHead(404, { [NOT_PAIRED_HEADER]: "1" }).end();
            response.writeHead(answer).end();
          });
          server.listen(0, "127.0.0.1", () => listening(server));
        }),
    ),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((closed) => {
            server.closeAllConnections();
            server.close(() => closed());
          }),
      ),
  );

it.live.skipIf(process.platform === "win32")(
  "Remove ends this computer's pairing there by one request, takes its own word that this one isn't paired as ended already, and only a plain 404, a Matter from before that request, goes the socket's way",
  () =>
    Effect.gen(function* () {
      const removed = (unpair: number | "notPaired") =>
        Effect.gen(function* () {
          const asked: string[] = [];
          const server = yield* unpairing(unpair, asked);
          const { port } = server.address() as { port: number };
          const home = yield* Effect.promise(() => homeWith([KEPT]));
          const { layer } = yield* Effect.promise(() =>
            owners(home, { reach: () => new URL(`http://127.0.0.1:${port}`) }),
          );
          const { there } = yield* Computers.use((computers) => computers.remove(KEPT.id)).pipe(
            Effect.provide(layer),
          );
          return { there, asked };
        }).pipe(Effect.scoped);
      const once = [`POST ${COMPUTER_UNPAIR_PATH}`];
      expect(yield* removed(204)).toEqual({ there: "unpaired", asked: once });
      expect(yield* removed("notPaired")).toEqual({ there: "already", asked: once });
      // Away, or unpaired there and not saved: unknown, and nothing more is asked.
      expect(yield* removed(503)).toEqual({ there: "unconfirmed", asked: once });
      expect(yield* removed(500)).toEqual({ there: "unconfirmed", asked: once });
      // Asked for a ticket, as the socket fallback first asks: here, it no longer lets this one in.
      expect(yield* removed(404)).toEqual({
        there: "already",
        asked: [...once, `POST ${COMPUTER_TICKET_PATH}`],
      });
    }),
);

// The agent that hears of a removal may never answer (its process busy, or
// quitting): Remove waits for it only where helpers work there, as long as
// their stop takes at most, and never for "removed", which follows the stop.
const neverAnswers = (heard: string[]) => (_id: string, change: string) =>
  Effect.andThen(
    Effect.sync(() => void heard.push(change)),
    Effect.never,
  );

it.live.skipIf(process.platform === "win32")(
  "Remove with no helper there waits for nothing the agent says: it goes as fast as the unpair there answers",
  () =>
    Effect.gen(function* () {
      const away = { ...KEPT, origin: `https://127.0.0.1:${yield* Effect.promise(closedPort)}` };
      const home = yield* Effect.promise(() => homeWith([away]));
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const heard: string[] = [];
        yield* computers.onLeaving(neverAnswers(heard));
        // Bounded well under the stop's own 15 s: nothing waits for it.
        const removed = yield* computers.remove(KEPT.id).pipe(Effect.timeoutOption("5 seconds"));
        expect(removed).toEqual(Option.some({ there: "unconfirmed" }));
        // Admission closed at the press all the same.
        expect(heard).toEqual(["stop"]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "Remove waits for its helpers' stop where any work there, at most as long as that stop takes, then says removed",
  () =>
    Effect.gen(function* () {
      // On loopback, at a port the test closed: the unpair there is refused
      // at once, an answer the test holds, and nothing is looked up by name.
      const away = { ...KEPT, origin: `https://127.0.0.1:${yield* Effect.promise(closedPort)}` };
      const home = yield* Effect.promise(() => homeWith([away]));
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const heard: string[] = [];
        yield* computers.onLeaving(neverAnswers(heard));
        yield* computers.helpersOpen({ [KEPT.id]: 1 });
        const one = yield* Effect.forkChild(computers.remove(KEPT.id));
        yield* TestClock.adjust(REMOVE_SETTLE_MS + REMOVE_ASK_MS - 1);
        expect(one.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        expect(yield* Fiber.join(one)).toEqual({ there: "unconfirmed" });
        for (let turn = 0; turn < 5; turn++) yield* Effect.yieldNow;
        expect(heard).toEqual(["stop", "removed"]);
      }).pipe(Effect.provide(layer));
    }),
);
