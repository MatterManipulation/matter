import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, onTestFinished, test } from "vitest";
import { COMPUTER_PATH, NOT_PAIRED_HEADER } from "../src/contract/computer-paths.ts";
import { Devices } from "../src/door/devices.ts";
import { PLATFORM, ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { detectedIcon } from "../src/sdk/computer-icons.ts";
import type { ConfirmationInput, ConfirmationOutcome } from "../src/sdk/confirmations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import type { UpdatesView } from "../src/sdk/updates.ts";
import { agentComputers } from "../src/server/agent-computers.ts";
import { Computers } from "../src/server/computers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Updates } from "../src/updates/updates.ts";
import { askOf } from "./confirmations-of.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** This computer, as its home keeps it. */
const TOWER = { id: "00000000-0000-4000-8000-000000000001", name: "tower" };
/** Its icon, the one its system gives it: the person picked none. */
const HERE_ICON = detectedIcon(PLATFORM);

/** A computer added here, at `host`, answering as `how` does. */
const added = (n: number, name: string, host: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name,
  origin: `https://${host}:4100`,
  session: String(n).repeat(43),
});
const STUDIO = added(2, "studio", "studio.example.ts.net");
const MINI = added(3, "mini", "mini.example.ts.net");
const OLD = added(4, "old", "old.example.ts.net");
const GONE = added(5, "gone", "gone.example.ts.net");

const FAR = added(6, "far", "far.example.ts.net");

/** How each computer's Matter answers who it is, by its address: as Matter
 * of this build, of another build, as one that no longer lets this one in,
 * not at all, or by closing the connection. */
type Answers = "now" | "other build" | "unpaired" | "silent" | "cut";
const ANSWERS: { [host: string]: Answers } = {
  [new URL(STUDIO.origin).host]: "now",
  [new URL(MINI.origin).host]: "silent",
  [new URL(OLD.origin).host]: "other build",
  [new URL(GONE.origin).host]: "unpaired",
  [new URL(FAR.origin).host]: "cut",
};
const BY_HOST = Object.fromEntries(
  [STUDIO, MINI, OLD, GONE, FAR].map((each) => [new URL(each.origin).host, each]),
);

/** `each` answers who it is for this test, by the name it has here. */
const answering = (each: typeof STUDIO) => {
  const host = new URL(each.origin).host;
  const [was, how] = [BY_HOST[host], ANSWERS[host]];
  BY_HOST[host] = each;
  ANSWERS[host] = "now";
  onTestFinished(() => {
    if (was) BY_HOST[host] = was;
    else delete BY_HOST[host];
    if (how) ANSWERS[host] = how;
    else delete ANSWERS[host];
  });
};

/** One loopback server playing every computer by the host it is asked as;
 * `heard` hears each host asked who it is. */
const playing = (heard: (host: string) => void) =>
  new Promise<Server>((listening) => {
    const server = createServer((request, response) => {
      const host = request.headers.host ?? "";
      if (request.url !== COMPUTER_PATH) return response.writeHead(404).end();
      heard(host);
      const computer = BY_HOST[host];
      const answers = ANSWERS[host];
      if (!computer || answers === "silent") return;
      if (answers === "cut") return request.socket.destroy();
      // Matter's own word that this one isn't paired there.
      if (answers === "unpaired")
        return response.writeHead(404, { [NOT_PAIRED_HEADER]: "1" }).end();
      response.end(
        JSON.stringify({
          id: computer.id,
          name: computer.name,
          // Studio says the icon its person picked; the others say none.
          ...(computer === STUDIO ? { icon: "laptop" } : {}),
          build: answers === "now" ? "tests" : "an older build",
        }),
      );
    });
    server.listen(0, "127.0.0.1", () => listening(server));
  });
const stop = (server: Server) =>
  new Promise<void>((closed) => {
    server.closeAllConnections();
    server.close(() => closed());
  });
const computersAt = (heard: (host: string) => void) =>
  Effect.acquireRelease(
    Effect.promise(() => playing(heard)),
    (server) => Effect.promise(() => stop(server)),
  );

/** A home of this computer that has added `computers`. */
async function homeWith(computers: readonly unknown[]) {
  const home = await tempFolder("agent-computers");
  await writeFile(join(home, "computer.json"), JSON.stringify(TOWER));
  await writeFile(join(home, "computers.json"), JSON.stringify({ computers }));
  return home;
}

/** Computers and this computer, over `home`, asking each computer at `port`. */
const computersLayer = (home: string, port: number) =>
  Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
    // A development run here: another build there is outdated, neither side older.
    Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
    Layer.provideMerge(ThisComputer.layer),
    Layer.provideMerge(Devices.layerWith(fakeTailscale())),
    Layer.provideMerge(HomeFiles.layer),
    Layer.provide(Home.layerTest(home)),
  );

/** The ID of each computer `computers.json` holds now. */
const keptIn = (home: string) =>
  Effect.promise(async () =>
    (
      JSON.parse(await readFile(join(home, "computers.json"), "utf8")) as {
        computers: { id: string }[];
      }
    ).computers.map((each) => each.id),
  );

/** The person's cards, each kept and answered `outcome` once `meanwhile` ran. */
const cardsAnswering = (
  cards: ConfirmationInput[],
  outcome: ConfirmationOutcome,
  meanwhile: Effect.Effect<void, unknown> = Effect.void,
) =>
  Confirmations.of({
    ask: (input) =>
      Effect.sync(() => void cards.push(input)).pipe(
        Effect.andThen(Effect.orDie(meanwhile)),
        Effect.as(outcome),
      ),
    snapshot: Effect.succeed([]),
    changes: Stream.empty,
    closeInstallation: () => Effect.void,
    closeComputer: () => Effect.void,
  });

it.effect(
  "the read names this computer, then each computer added here by name and host, as Settings → Connections says where it stands: one that says nothing is Not reachable once ten seconds pass, by the clock, and none waits for another",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const allAsked = yield* Deferred.make<void>();
      const server = yield* computersAt((host) => {
        asked.push(host);
        if (asked.length === 4) Deferred.doneUnsafe(allAsked, Effect.void);
      });
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([STUDIO, MINI, OLD, GONE]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        const read = yield* Effect.forkChild(agent.read);
        // All four are asked before the clock moves: none waits for another.
        yield* Deferred.await(allAsked);
        yield* TestClock.adjust("9999 millis");
        expect(read.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect(yield* Fiber.join(read)).toEqual({
          ok: true,
          here: "tower",
          icon: HERE_ICON,
          updates: "Matter 0.0.0-test. It takes no updates.",
          computers: [
            {
              id: STUDIO.id,
              name: "studio",
              icon: "laptop",
              host: "studio.example.ts.net",
              state: "Connected",
            },
            {
              id: MINI.id,
              name: "mini",
              host: "mini.example.ts.net",
              state: "Not reachable. Check Matter on mini and Tailscale on both.",
            },
            {
              id: OLD.id,
              name: "old",
              host: "old.example.ts.net",
              state: "Needs an update. Update Matter on old or here, so both run the same version.",
            },
            {
              id: GONE.id,
              name: "gone",
              host: "gone.example.ts.net",
              state: "No longer lets this computer in. Pair gone again in Settings → Connections.",
            },
          ],
          next: `${MATTER_TOOLS.computerAdd} shows the person their computers on their Tailscale network to add, or where to paste a pairing link; ${MATTER_TOOLS.computerRename} renames this one or changes its icon; ${MATTER_TOOLS.computerRemove} removes one and ${MATTER_TOOLS.computerUpdate} updates one on an older release, once the person confirms. A tool that takes on works on one of them: give it only when the person named that computer.`,
        });
        // Each asked once, at once.
        expect(asked.sort()).toEqual(
          [GONE, MINI, OLD, STUDIO].map((each) => new URL(each.origin).host),
        );
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "the icon a computer says is kept on its record here, as its name is; one that says none keeps none",
  () =>
    Effect.gen(function* () {
      const server = yield* computersAt(() => {});
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([STUDIO, OLD]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        yield* agent.read;
        const kept = JSON.parse(
          yield* Effect.promise(() => readFile(join(home, "computers.json"), "utf8")),
        ) as { computers: { id: string; icon?: string }[] };
        expect(kept.computers.map(({ id, icon }) => ({ id, icon }))).toEqual([
          { id: STUDIO.id, icon: "laptop" },
          { id: OLD.id, icon: undefined },
        ]);
        expect((yield* (yield* Computers).listed).map(({ icon }) => icon)).toEqual([
          "laptop",
          undefined,
        ]);
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect("with none added, the read says so and what adds one", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => homeWith([]));
    yield* Effect.gen(function* () {
      const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
      expect(yield* agent.read).toEqual({
        ok: true,
        here: "tower",
        icon: HERE_ICON,
        updates: "Matter 0.0.0-test. It takes no updates.",
        computers: [],
        next: `No other computer is added. ${MATTER_TOOLS.computerAdd} shows the person their computers on their Tailscale network to add, or where to paste a pairing link; ${MATTER_TOOLS.computerRename} renames this one or changes its icon.`,
      });
    }).pipe(Effect.provide(computersLayer(home, 1)));
  }),
);

it.effect(
  "on names this computer when left out or naming it, else a computer added here by its ID, then by its name; none, two or one off here is refused",
  () =>
    Effect.gen(function* () {
      const TWIN = { ...added(7, "mini", "twin.example.ts.net") };
      const STILL = { ...added(8, "still", "still.example.ts.net"), off: true };
      const SHARES = { ...added(9, "tower", "shares.example.ts.net") };
      const server = yield* computersAt(() => {});
      const { port } = server.address() as { port: number };
      for (const each of [MINI, TWIN, SHARES]) answering(each);
      const home = yield* Effect.promise(() => homeWith([STUDIO, MINI, TWIN, STILL]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        const named = (on: string | undefined) =>
          Effect.map(agent.on(on), (where) => ("here" in where ? "here" : where.computer.id));
        expect(yield* named(undefined)).toBe("here");
        expect(yield* named("tower")).toBe("here");
        expect(yield* named(TOWER.id)).toBe("here");
        expect(yield* named("studio")).toBe(STUDIO.id);
        expect(yield* named(STUDIO.id)).toBe(STUDIO.id);
        // Two computers named mini: the name names neither, each ID one.
        expect(yield* Effect.flip(named("mini"))).toMatchObject({ code: "COMPUTER_NAMED_TWICE" });
        expect(yield* named(TWIN.id)).toBe(TWIN.id);
        expect(yield* Effect.flip(named("laptop"))).toMatchObject({ code: "COMPUTER_NOT_NAMED" });
        expect(yield* Effect.flip(named("Studio"))).toMatchObject({ code: "COMPUTER_NOT_NAMED" });
        expect(yield* Effect.flip(named("still"))).toMatchObject({ code: "COMPUTER_OFF" });
      }).pipe(Effect.provide(computersLayer(home, port)));
      // A computer added here under this one's name: the name names neither.
      const shared = yield* Effect.promise(() => homeWith([SHARES]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        expect(yield* Effect.flip(agent.on("tower"))).toMatchObject({
          code: "COMPUTER_NAMED_TWICE",
        });
        expect(yield* agent.on(SHARES.id)).toMatchObject({ computer: { id: SHARES.id } });
      }).pipe(Effect.provide(computersLayer(shared, port)));
    }).pipe(Effect.scoped),
);

it.effect("one that said it left the name, then can't say again, isn't reached by it", () =>
  Effect.gen(function* () {
    const host = new URL(STUDIO.origin).host;
    let asked = 0;
    const server = yield* computersAt(() => {
      asked += 1;
      if (asked === 2) ANSWERS[host] = "cut";
    });
    const { port } = server.address() as { port: number };
    answering({ ...STUDIO, name: "attic" });
    const home = yield* Effect.promise(() => homeWith([STUDIO]));
    yield* Effect.gen(function* () {
      const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
      expect(yield* Effect.flip(agent.on("studio"))).toMatchObject({ code: "COMPUTER_NOT_NAMED" });
      expect(asked).toBe(2);
    }).pipe(Effect.provide(computersLayer(home, port)));
  }).pipe(Effect.scoped),
);

it.effect(
  "on by a name asks only the computer it matches, and by an ID or this one's name none",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const server = yield* computersAt((host) => asked.push(host));
      const { port } = server.address() as { port: number };
      // Mini never answers: the clock stands, so a wait for it would never end.
      const home = yield* Effect.promise(() => homeWith([STUDIO, MINI]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        expect(yield* agent.on("studio")).toMatchObject({ computer: { id: STUDIO.id } });
        expect(asked).toEqual([new URL(STUDIO.origin).host]);
        yield* agent.on(MINI.id);
        yield* agent.on("tower");
        expect(asked).toEqual([new URL(STUDIO.origin).host]);
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "on by a name is each computer's as it says it now: one renamed since isn't reached by its old name, which is another's once it takes it and refused once two are known to have it; an ID stays its own",
  () =>
    Effect.gen(function* () {
      const server = yield* computersAt(() => {});
      const { port } = server.address() as { port: number };
      const TWIN = added(7, "mini", "twin.example.ts.net");
      for (const each of [STUDIO, TWIN]) answering(each);
      const renamed = (each: typeof STUDIO, name: string) => answering({ ...each, name });
      const home = yield* Effect.promise(() => homeWith([STUDIO, TWIN]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        const idOn = (on: string) =>
          Effect.map(agent.on(on), (where) => ("here" in where ? "here" : where.computer.id));
        // Its saved name here is still "studio".
        renamed(STUDIO, "attic");
        expect(yield* Effect.flip(agent.on("studio"))).toMatchObject({
          code: "COMPUTER_NOT_NAMED",
        });
        expect(yield* idOn(STUDIO.id)).toBe(STUDIO.id);
        // Another takes the name it left.
        renamed(TWIN, "attic");
        renamed(STUDIO, "mini");
        expect(yield* idOn("mini")).toBe(STUDIO.id);
        expect(yield* idOn("attic")).toBe(TWIN.id);
        renamed(TWIN, "mini");
        yield* agent.read;
        expect(yield* Effect.flip(agent.on("mini"))).toMatchObject({
          code: "COMPUTER_NAMED_TWICE",
        });
        renamed(TWIN, "shed");
        expect(yield* idOn("tower")).toBe("here");
        // Kept here by now; it can't say whether it is still so named: nothing
        // goes to it by that name, and it fails as it answered.
        yield* agent.read;
        ANSWERS[new URL(TWIN.origin).host] = "cut";
        expect(yield* Effect.flip(agent.on("shed"))).toMatchObject({
          code: "COMPUTER_UNREACHABLE",
        });
        ANSWERS[new URL(TWIN.origin).host] = "unpaired";
        expect(yield* Effect.flip(agent.on("shed"))).toMatchObject({ code: "COMPUTER_UNPAIRED" });
        expect(yield* idOn(TWIN.id)).toBe(TWIN.id);
        // A new name that can't be kept here is its name all the same.
        yield* Effect.promise(async () => {
          await rm(join(home, "computers.json"));
          await mkdir(join(home, "computers.json", "held"), { recursive: true });
        });
        renamed(STUDIO, "loft");
        expect(yield* Effect.flip(agent.on("mini"))).toMatchObject({ code: "COMPUTER_NOT_NAMED" });
        expect(yield* idOn("loft")).toBe(STUDIO.id);
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "on by a name no computer here goes by asks them who they are first: one renamed there since is found by its new name",
  () =>
    Effect.gen(function* () {
      const server = yield* computersAt(() => {});
      const { port } = server.address() as { port: number };
      const host = new URL(STUDIO.origin).host;
      BY_HOST[host] = { ...STUDIO, name: "studio in the back room" };
      onTestFinished(() => {
        BY_HOST[host] = STUDIO;
      });
      const home = yield* Effect.promise(() => homeWith([STUDIO]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        // The name its page shows, as that computer said it.
        expect(yield* agent.on("studio in the back room")).toMatchObject({
          computer: { id: STUDIO.id, name: "studio in the back room" },
        });
        expect(yield* Effect.flip(agent.on("studio"))).toMatchObject({
          code: "COMPUTER_NOT_NAMED",
        });
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "on refuses a computer that said it runs another Matter, as its row says it needs an update",
  () =>
    Effect.gen(function* () {
      const server = yield* computersAt(() => {});
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => homeWith([OLD]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        // Before it said anything, one named by its ID is asked when an agent's ask goes.
        expect(yield* agent.on(OLD.id)).toMatchObject({ computer: { id: OLD.id } });
        // By its name, it is asked now.
        expect(yield* Effect.flip(agent.on("old"))).toMatchObject({ code: "COMPUTER_OUTDATED" });
        expect(yield* Effect.flip(agent.on(OLD.id))).toMatchObject({ code: "COMPUTER_OUTDATED" });
        // Updated while nothing asked it: a minute after it said so, asked again.
        const host = new URL(OLD.origin).host;
        ANSWERS[host] = "now";
        onTestFinished(() => {
          ANSWERS[host] = "other build";
        });
        expect(yield* Effect.flip(agent.on(OLD.id))).toMatchObject({ code: "COMPUTER_OUTDATED" });
        yield* TestClock.adjust("61 seconds");
        expect(yield* agent.on(OLD.id)).toMatchObject({ computer: { id: OLD.id } });
      }).pipe(Effect.provide(computersLayer(home, port)));
    }).pipe(Effect.scoped),
);

it.effect(
  "a rename keeps the name as Settings' Rename does, trimmed, and answers it with the icon; a name that is nothing is refused as there; an icon alone keeps the name, and nothing to change is refused",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([]));
      yield* Effect.gen(function* () {
        const self = yield* ThisComputer;
        const agent = agentComputers(yield* Computers, self, () => undefined);
        const detected = (yield* self.now).icon;
        expect(yield* agent.rename({ name: "  workshop " })).toEqual({
          ok: true,
          name: "workshop",
          icon: detected,
        });
        expect((yield* self.now).name).toBe("workshop");
        expect(yield* Effect.flip(agent.rename({ name: "   " }))).toMatchObject({
          code: "COMPUTER_NAME_EMPTY",
        });
        expect((yield* self.now).name).toBe("workshop");
        expect(yield* Effect.flip(agent.rename({ name: "work\nshop" }))).toMatchObject({
          code: "COMPUTER_NAME_NOT_ONE_LINE",
        });
        expect((yield* self.now).name).toBe("workshop");
        // The icon alone, as the person's pick, the name kept.
        expect(yield* agent.rename({ icon: "mac-studio" })).toEqual({
          ok: true,
          name: "workshop",
          icon: "mac-studio",
        });
        expect(yield* self.now).toMatchObject({ name: "workshop", icon: "mac-studio" });
        expect(yield* Effect.flip(agent.rename({}))).toMatchObject({ code: "COMPUTER_UNCHANGED" });
      }).pipe(Effect.provide(computersLayer(home, 1)));
    }),
);

it.effect(
  "a removal asks first with Settings' own words, and removes the computer named only at the person's yes; a refusal removes nothing",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([STUDIO, MINI]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        const cards: ConfirmationInput[] = [];
        const refused = yield* agent
          .remove("mini", {})
          .pipe(
            Effect.provideService(Confirmations, cardsAnswering(cards, { decision: "cancelled" })),
          );
        expect(refused).toMatchObject({ ok: false, code: "DECLINED" });
        expect(yield* keptIn(home)).toEqual([STUDIO.id, MINI.id]);
        const removed = yield* agent
          .remove("mini", {})
          .pipe(
            Effect.provideService(Confirmations, cardsAnswering(cards, { decision: "confirmed" })),
          );
        // What it learned there comes back too: mini never answers here.
        expect(removed).toEqual({ ok: true, removed: true, there: "unconfirmed" });
        expect(yield* keptIn(home)).toEqual([STUDIO.id]);
        const card = {
          title: "Remove mini?",
          summary: "mini's windows close. Adding mini again needs approval on mini.",
          rows: [],
          danger: true,
          confirmLabel: "Remove",
        };
        expect(cards).toEqual([card, card]);
      }).pipe(Effect.provide(computersLayer(home, 1)));
    }),
);

it.effect(
  "a computer removed while the person decided is removed nowhere, and nothing else is; a name no computer has, or two have, asks nobody",
  () =>
    Effect.gen(function* () {
      const twin = added(7, "studio", "twin.example.ts.net");
      const home = yield* Effect.promise(() => homeWith([STUDIO, MINI, twin]));
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const agent = agentComputers(computers, yield* ThisComputer, () => undefined);
        const cards: ConfirmationInput[] = [];
        // The person removed it in Settings while its card waited.
        const changed = yield* Effect.flip(
          agent
            .remove("mini", {})
            .pipe(
              Effect.provideService(
                Confirmations,
                cardsAnswering(cards, { decision: "confirmed" }, computers.remove(MINI.id)),
              ),
            ),
        );
        expect(changed).toMatchObject({
          code: "COMPUTERS_CHANGED",
          agentGuidance: `Read them again with ${MATTER_TOOLS.computers}, then ask again.`,
        });
        expect(yield* keptIn(home)).toEqual([STUDIO.id, twin.id]);
        expect(cards).toHaveLength(1);
        const none = cardsAnswering(cards, { decision: "confirmed" });
        for (const [name, code] of [
          ["mini", "COMPUTER_NOT_NAMED"],
          ["studio", "COMPUTER_NAMED_TWICE"],
        ] as const)
          expect(
            yield* Effect.flip(
              agent.remove(name, {}).pipe(Effect.provideService(Confirmations, none)),
            ),
          ).toMatchObject({
            code,
            agentGuidance: expect.stringContaining(MATTER_TOOLS.computers),
          });
        expect(cards).toHaveLength(1);
        expect(yield* keptIn(home)).toEqual([STUDIO.id, twin.id]);
      }).pipe(Effect.provide(computersLayer(home, 1)));
    }),
);

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's computers tools as the endpoint serves them, over this computer
 * and two computers added here, studio answering and far not; the person's
 * answers to its cards in order. */
async function bench() {
  const server = await playing(() => {});
  cleanups.push(() => stop(server));
  const { port } = server.address() as { port: number };
  const home = await homeWith([STUDIO, FAR]);
  const runtime = ManagedRuntime.make(computersLayer(home, port));
  cleanups.push(() => runtime.dispose());
  const agent = agentComputers(
    await runtime.runPromise(Computers),
    await runtime.runPromise(ThisComputer),
    () => undefined,
  );
  const answers: ConfirmationOutcome[] = [];
  const cards: ConfirmationInput[] = [];
  const remove = askOf(agent.remove, (input) => {
    cards.push(input);
    return { waiting: true, outcome: Promise.resolve(answers.shift() ?? { decision: "timeout" }) };
  });
  const tools = testTools(home, {
    main: {
      computers: {
        read: () => runtime.runPromise(agent.read),
        rename: (change) => runtime.runPromise(agent.rename(change)),
        remove: (name, signal, turns, asker) => remove(name, signal, turns, asker),
      },
    },
  });
  cleanups.push(() => tools.dispose());
  const json = async (tool: string, input: unknown) =>
    JSON.parse(
      ((await tools.call(tool, input, agentRequest(MATTER_AGENT))).content[0] as { text: string })
        .text,
    ) as Record<string, unknown>;
  return {
    home,
    answers,
    cards,
    json,
    /** A removal, answered with a task while the person decides: then what
     * the agent hears once it ends. */
    async remove(name: string) {
      const answer = await json(MATTER_TOOLS.computerRemove, { name });
      if (typeof answer.task !== "string") return answer;
      await tools.tasks.ended(answer.task);
      return JSON.parse(
        (tools.tasks.status(answer.task, MATTER_AGENT).content[0] as { text: string }).text,
      ) as Record<string, unknown>;
    },
  };
}

test("an agent reads the computers as the endpoint answers it: this computer, then each by name, host and where it stands, with what acts next", async () => {
  const world = await bench();
  expect(await world.json(MATTER_TOOLS.computers, {})).toEqual({
    here: "tower",
    icon: HERE_ICON,
    updates: "Matter 0.0.0-test. It takes no updates.",
    computers: [
      {
        id: STUDIO.id,
        name: "studio",
        icon: "laptop",
        host: "studio.example.ts.net",
        state: "Connected",
      },
      {
        id: FAR.id,
        name: "far",
        host: "far.example.ts.net",
        state: "Not reachable. Check Matter on far and Tailscale on both.",
      },
    ],
    next: `${MATTER_TOOLS.computerAdd} shows the person their computers on their Tailscale network to add, or where to paste a pairing link; ${MATTER_TOOLS.computerRename} renames this one or changes its icon; ${MATTER_TOOLS.computerRemove} removes one and ${MATTER_TOOLS.computerUpdate} updates one on an older release, once the person confirms. A tool that takes on works on one of them: give it only when the person named that computer.`,
  });
  expect(await world.json(MATTER_TOOLS.computerRename, { name: "workshop" })).toEqual({
    name: "workshop",
    icon: HERE_ICON,
  });
  expect(await world.json(MATTER_TOOLS.computerRename, { icon: "server" })).toEqual({
    name: "workshop",
    icon: "server",
  });
  expect(await world.json(MATTER_TOOLS.computerRename, { icon: "toaster" })).toMatchObject({
    ok: false,
    code: "INVALID_INPUT",
  });
  expect(world.cards).toEqual([]);
  // A read, in every mode: it takes nothing that acts, a check included.
  expect(await world.json(MATTER_TOOLS.computers, { check: true })).toMatchObject({
    ok: false,
    code: "INVALID_INPUT",
  });
});

test("an agent's removal waits for the person as a task: a refusal is the agent's coded answer and removes nothing, a yes removes it", async () => {
  const world = await bench();
  world.answers.push({ decision: "cancelled" });
  expect(await world.remove("far")).toMatchObject({
    ok: false,
    code: "DECLINED",
    message: "The person declined removing far.",
  });
  expect(await Effect.runPromise(keptIn(world.home))).toEqual([STUDIO.id, FAR.id]);
  world.answers.push({ decision: "confirmed" });
  // Far never answers here, so whether it still lists this one isn't known.
  expect(await world.remove("far")).toEqual({ removed: true, there: "unconfirmed" });
  expect(await Effect.runPromise(keptIn(world.home))).toEqual([STUDIO.id]);
  expect(world.cards.map((card) => card.title)).toEqual(["Remove far?", "Remove far?"]);
  expect(await world.remove("far")).toMatchObject({ ok: false, code: "COMPUTER_NOT_NAMED" });
});

/** This computer's updates as an agent's read finds them: `view` now, and
 * each check asked counted, which runs as `checking` says. */
function updatesAt(
  view: UpdatesView,
  checking: (now: { view: UpdatesView }) => Effect.Effect<void>,
) {
  const now = { view, checks: 0 };
  const service = Updates.of({
    view: Effect.sync(() => now.view),
    views: Stream.empty,
    startedWell: Effect.void,
    checkNow: Effect.suspend(() => {
      now.checks += 1;
      return checking(now);
    }),
    take: () => Effect.die("not taken here"),
    release: view.version,
    restartsInto: () => Effect.die("not restarted here"),
  });
  return { now, service };
}

it.effect(
  "the read says where this computer's update stands, in Settings → About's words, and checks for none",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWith([]));
      yield* Effect.gen(function* () {
        const agent = agentComputers(yield* Computers, yield* ThisComputer, () => undefined);
        const said = (view: UpdatesView) =>
          Effect.gen(function* () {
            const at = updatesAt(view, () => Effect.void);
            const read = yield* agent.read.pipe(Effect.provideService(Updates, at.service));
            // A read in every mode: it never checks.
            expect(at.now.checks).toBe(0);
            return (read as { updates: string }).updates;
          });
        expect(
          yield* said({
            version: "2026.11.21.21",
            status: { kind: "failed", message: "Matter 2026.11.21.22 couldn't be downloaded" },
          }),
        ).toBe("Matter 2026.11.21.21. Matter 2026.11.21.22 couldn't be downloaded.");
        expect(
          yield* said({
            version: "2026.11.21.21",
            status: { kind: "upToDate" },
            ready: { version: "2026.11.21.22", how: "restart" },
          }),
        ).toBe(
          "Matter 2026.11.21.21. Matter 2026.11.21.22 is ready: the person restarts into it from Settings → About.",
        );
        expect(
          yield* said({
            version: "2026.11.21.21",
            status: { kind: "downloading", version: "2026.11.21.22", received: 1, size: 9 },
          }),
        ).toBe("Matter 2026.11.21.21. Downloading Matter 2026.11.21.22…");
      }).pipe(Effect.provide(computersLayer(home, 1)));
    }),
);
