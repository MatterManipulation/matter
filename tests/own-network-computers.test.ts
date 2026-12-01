// Matter reaches another computer only at an address inside the person's own
// network: refused where its connection is made, before anything is sent,
// as Add's own failure, and for a computer added whose address is outside
// now, as its row's "not reachable" with why.
import { writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, it, test } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { COMPUTER_PATH } from "../src/contract/computer-paths.ts";
import { standingOfFailure, standingWords } from "../src/contract/computers.ts";
import { OutsideNetwork, ownLookup } from "../src/contract/forwarded.ts";
import { Devices } from "../src/door/devices.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { startHome } from "../src/home/home-format.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { Computers } from "../src/server/computers.ts";
import { Updates } from "../src/updates/updates.ts";
import { owners } from "./main-owners.ts";
import { CODE } from "./pairing-fixture.ts";
import { fakeTailscale, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const KEPT = {
  id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e",
  name: "studio",
  origin: "https://studio.example.ts.net:4100",
  session: "s".repeat(43),
};

/** A port on this computer that someone listens on: a connection there is
 * taken, so only the rule keeps it from being asked. */
const listened = () =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ port: number; taken: () => number; close: () => Promise<void> }>((ready) => {
          let taken = 0;
          const server = createServer((socket) => {
            taken += 1;
            socket.destroy();
          });
          server.listen(0, "127.0.0.1", () =>
            ready({
              port: (server.address() as { port: number }).port,
              taken: () => taken,
              close: () => new Promise((closed) => server.close(() => closed())),
            }),
          );
        }),
    ),
    (server) => Effect.promise(() => server.close()),
  );

it.live.skipIf(process.platform === "win32")(
  "a link, or a computer added, whose address is outside the person's own network is refused before anything is asked of it: Add says so, and the row stands not reachable, saying why",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("own-network"));
      startHome(home);
      yield* Effect.promise(() => tailscaleIn(home));
      yield* Effect.promise(() =>
        writeFile(join(home, "computers.json"), JSON.stringify({ computers: [KEPT] })),
      );
      // Reached at 192.0.2.1 (TEST-NET-1, documentation's own): an address of
      // no one's network, refused by its text, so never dialled.
      const { layer } = yield* Effect.promise(() =>
        owners(home, { reach: () => new URL("http://192.0.2.1:4100") }),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        yield* (yield* Devices).listening({ address: ADDRESS_PORT, door: 4000 });
        // A link of another domain, refused as it is read; one under ts.net
        // reached at an address outside, refused where it would connect.
        for (const link of [
          "https://somewhere.example.com:4200/pair#token",
          "https://evilts.net:4200/pair#token",
          "https://studio.example.ts.net:4200/pair#token",
        ])
          expect(yield* Effect.flip(computers.add(link, CODE, null)), link).toMatchObject({
            code: "COMPUTER_LINK_OUTSIDE",
            message: "That link isn't for a computer in your Tailscale network.",
          });
        const ticket = yield* Effect.flip(computers.ticket(KEPT.id));
        expect(ticket).toMatchObject({ code: "COMPUTER_OUTSIDE_NETWORK" });
        expect(standingWords(standingOfFailure(ticket.code), "studio", "link")).toEqual({
          short: "Not reachable",
          said: "studio isn't reachable.",
          check:
            "Its address is outside your Tailscale network now, so Matter doesn't connect to it.",
        });
        const standings = yield* computers.standings;
        expect(standings.map(({ standing }) => standing)).toEqual([
          { kind: "unreachable", outside: true },
        ]);
        const forwarded = yield* Effect.promise(() =>
          computers.forward(KEPT.id, new Request("http://door/x"), { pathname: "/x", search: "" }),
        );
        expect(forwarded.status).toBe(502);
      }).pipe(Effect.provide(layer));
    }),
);

it.live.skipIf(process.platform === "win32")(
  "a link of another domain is refused as it is read, before anything is asked, even where its computer would be reached inside",
  () =>
    Effect.gen(function* () {
      const server = yield* listened();
      const home = yield* Effect.promise(() => tempFolder("own-network-parse"));
      startHome(home);
      yield* Effect.promise(() => tailscaleIn(home));
      // Reached on loopback, inside: only the link's own name can refuse it.
      const { layer } = yield* Effect.promise(() =>
        owners(home, { reach: () => new URL(`http://127.0.0.1:${server.port}`) }),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        yield* (yield* Devices).listening({ address: ADDRESS_PORT, door: 4000 });
        for (const link of [
          "https://somewhere.example.com:4200/pair#token",
          "https://evilts.net:4200/pair#token",
          "https://203.0.113.7:4200/pair#token",
        ])
          expect(yield* Effect.flip(computers.add(link, CODE, null)), link).toMatchObject({
            code: "COMPUTER_LINK_OUTSIDE",
          });
      }).pipe(Effect.provide(layer));
      expect(server.taken()).toBe(0);
    }),
);

test("a name is reached only where every address it resolves to is the person's own", async () => {
  const resolving =
    (addresses: readonly string[]) =>
    (
      _name: string,
      _options: object,
      done: (error: Error | null, found: readonly { address: string; family: number }[]) => void,
    ) =>
      done(
        null,
        addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
      );
  const asked = (addresses: readonly string[], all: boolean, name = "studio.example.ts.net") =>
    new Promise<{ error: Error | null; found: unknown }>((done) =>
      ownLookup(resolving(addresses))(name, { all }, (error, found) => done({ error, found })),
    );
  expect(await asked(["100.101.102.103", "fd7a:115c:a1e0::1"], true)).toEqual({
    error: null,
    found: [
      { address: "100.101.102.103", family: 4 },
      { address: "fd7a:115c:a1e0::1", family: 6 },
    ],
  });
  expect((await asked(["100.101.102.103"], false)).found).toBe("100.101.102.103");
  // A Funnel's public ingress beside the tailnet's, and another domain that
  // resolves inside: neither is the person's own.
  const funnel = await asked(["100.101.102.103", "203.0.113.7"], true);
  expect(funnel.error).toBeInstanceOf(OutsideNetwork);
  const elsewhere = await asked(["100.101.102.103"], true, "studio.example.com");
  expect(elsewhere.error).toBeInstanceOf(OutsideNetwork);
  // `localhost` is inside only by what it resolves to: loopback alone.
  expect((await asked(["127.0.0.1", "::1"], true, "localhost")).error).toBeNull();
  for (const addresses of [["192.0.2.1"], ["127.0.0.1", "192.0.2.1"], ["100.101.102.103"]])
    expect((await asked(addresses, true, "localhost")).error, String(addresses)).toBeInstanceOf(
      OutsideNetwork,
    );
  expect((await asked([], true, "localhost")).error).toMatchObject({ code: "ENOTFOUND" });
  // Resolved to no address, as with Tailscale off: not reachable, never outside.
  const none = await asked([], true);
  expect(none.error).not.toBeInstanceOf(OutsideNetwork);
  expect(none.error).toMatchObject({ code: "ENOTFOUND" });
});

it.live.skipIf(process.platform === "win32")(
  "a computer that answered and now resolves outside says so to an agent's call, a helper's follow and Add: never unreachable, or added already",
  () =>
    Effect.gen(function* () {
      // It answers on loopback as this Matter, then its name resolves outside.
      const there = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<{ port: number; close: () => Promise<void> }>((ready) => {
              const server = createHttpServer((request, response) => {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(
                  request.url === COMPUTER_PATH
                    ? JSON.stringify({ id: KEPT.id, name: KEPT.name, build: "tests" })
                    : JSON.stringify({ content: [{ type: "text", text: "Started." }] }),
                );
              });
              server.listen(0, "127.0.0.1", () =>
                ready({
                  port: (server.address() as { port: number }).port,
                  close: () =>
                    new Promise((closed) => {
                      server.closeAllConnections();
                      server.close(() => closed());
                    }),
                }),
              );
            }),
        ),
        (server) => Effect.promise(() => server.close()),
      );
      const home = yield* Effect.promise(() => tempFolder("own-network-agents"));
      yield* Effect.promise(() =>
        writeFile(join(home, "computers.json"), JSON.stringify({ computers: [KEPT] })),
      );
      let reached = new URL(`http://127.0.0.1:${there.port}`);
      const layer = Computers.layerWith(() => reached).pipe(
        Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
        Layer.provideMerge(ThisComputer.layer),
        Layer.provideMerge(Devices.layerWith(fakeTailscale())),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        yield* (yield* Devices).listening({ address: ADDRESS_PORT, door: 4000 });
        const call = {
          tool: MATTER_TOOLS.subagentStart,
          input: { engine: "codex", description: "Fix", prompt: "Fix it." },
          origin: {
            conversation: { kind: "matter" as const },
            call: "call-1",
            helper: "a".repeat(32),
            bound: { access: "asks" as const, run: 1, at: 1 },
          },
        };
        // Asked once inside, so it is known to run this Matter.
        yield* computers.tool(KEPT.id, call, Duration.seconds(30));
        reached = new URL("http://192.0.2.1:4100");
        expect(
          yield* Effect.flip(computers.tool(KEPT.id, call, Duration.seconds(30))),
        ).toMatchObject({ _tag: "COMPUTER_OUTSIDE_NETWORK" });
        expect(
          yield* Effect.flip(
            computers.follow(KEPT.id, {
              helpers: [{ helper: "a".repeat(32), bound: call.origin.bound, stop: false }],
              waitMs: 0,
            }),
          ),
        ).toMatchObject({ _tag: "COMPUTER_OUTSIDE_NETWORK" });
        // Its own link again, at its saved address.
        expect(
          yield* Effect.flip(computers.add(`${KEPT.origin}/pair#token`, CODE, null)),
        ).toMatchObject({ code: "COMPUTER_LINK_OUTSIDE" });
      }).pipe(Effect.provide(layer));
    }),
);
