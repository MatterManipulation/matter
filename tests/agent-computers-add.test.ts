import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { COMPUTER_PATH, PAIR_PATH } from "../src/contract/computer-paths.ts";
import type { AddAskSaid } from "../src/contract/computers.ts";
import { Connection } from "../src/door/connection.ts";
import { Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { agentComputers } from "../src/server/agent-computers.ts";
import { Computers } from "../src/server/computers.ts";
import { registerComputersIpc } from "../src/server/computers-handlers.ts";
import { FoundComputers } from "../src/server/found-computers.ts";
import { Updates } from "../src/updates/updates.ts";
import { CODE } from "./pairing-fixture.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** What no reply or log line may carry: the link's token, its host, and
 * the session (a host is read in lower case). */
const MARKER = "markerq7zt";
const GOOD = `${MARKER}good`;
const USED = `${MARKER}used`;
/** A link the other computer's connection drops: it doesn't answer. */
const CUT = `${MARKER}cut`;
const SESSION = `${MARKER}${"s".repeat(33)}`;
const PORT = 4100;
const HOST = `${MARKER}.example.ts.net`;
const linkWith = (token: string) => `https://${HOST}:${PORT}/pair#${token}`;
const STUDIO = { id: "00000000-0000-4000-8000-0000000000aa", name: "studio" };

/** The other computer's Matter on loopback: its pairing pairs the link
 * `GOOD` at its person's yes and refuses any other, and it says who it is. */
const otherComputer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<Server>((listening) => {
        const server = createServer((request, response) => {
          if (request.method === "POST" && request.url === PAIR_PATH) {
            let body = "";
            request.on("data", (part: Buffer) => {
              body += part.toString();
            });
            request.on("end", () => {
              const token = new URLSearchParams(body).get("token");
              if (token === CUT) return request.socket.destroy();
              if (token !== GOOD) return response.writeHead(403).end();
              response
                .writeHead(204, { "set-cookie": `${sessionCookieName(PORT)}=${SESSION}; Path=/` })
                .end();
            });
            return;
          }
          if (request.url === COMPUTER_PATH)
            return response.end(JSON.stringify({ ...STUDIO, build: "tests" }));
          response.writeHead(404).end();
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

/**
 * This computer with no computer added, the other computer at its address,
 * and Matter's window as the agent's tool and the page reach it: the pushes
 * the window hears, the person's turns the call tells, and every log line.
 */
const world = ({ windowOpen = true }: { windowOpen?: boolean } = {}) =>
  Effect.gen(function* () {
    const server = yield* otherComputer;
    const { port } = server.address() as { port: number };
    const home = yield* Effect.promise(() => tempFolder("agent-computers-add"));
    yield* Effect.promise(async () => {
      await writeFile(
        join(home, "computer.json"),
        JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", name: "tower" }),
      );
      await writeFile(join(home, "computers.json"), JSON.stringify({ computers: [] }));
    });
    const reach = () => new URL(`http://127.0.0.1:${port}`);
    const context = yield* Layer.build(
      FoundComputers.layerWith(fakeTailscale(), reach).pipe(
        Layer.provideMerge(Computers.layerWith(reach)),
        Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
        Layer.provideMerge(ThisComputer.layer),
        Layer.provideMerge(Devices.layerWith(fakeTailscale())),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      ),
    );
    const pushed: unknown[] = [];
    const asks = yield* Queue.unbounded<string>();
    const windowScope = yield* Scope.make();
    const window = yield* Connection.make("window", {
      send: (path, args) => {
        if (path !== "matter.computers.onAddAsked") return true;
        const said = args[0] as AddAskSaid;
        pushed.push(said);
        if ("ask" in said) Queue.offerUnsafe(asks, said.ask);
        return true;
      },
      ask: () => Effect.die(new Error("Nothing asks the window here")),
      presence: () => ({ visible: true, focused: true }),
      report: () => {},
    }).pipe(Scope.provide(windowScope));
    const door = makeDoor<ThisComputer | Computers | FoundComputers>(() => {});
    registerComputersIpc(door);
    const logged: string[] = [];
    const logs = Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]);
    const turns: string[] = [];
    const devices = Context.get(context, Devices);
    const agent = agentComputers(
      Context.get(context, Computers),
      Context.get(context, ThisComputer),
      () => (windowOpen ? window : undefined),
    );
    return {
      home,
      pushed,
      turns,
      logged,
      windowScope,
      /** The tool's call, running, with every log line it writes. */
      add: Effect.forkChild(
        agent.add({ turns: (turn) => void turns.push(turn) }).pipe(Effect.provide(logs)),
      ),
      /** The next ask pushed to Matter's window, by its ID, once it is. */
      asked: Queue.take(asks),
      /** Whether Matter's windows are kept from agents now. */
      hidden: devices.linkShown,
      /** A request of Matter's window's page, as the door answers it. */
      page: (path: string, ...args: unknown[]) =>
        door.dispatch(window, path, args).pipe(Effect.provide(context), Effect.provide(logs)),
    };
  });

/** The computers `computers.json` holds now, by name. */
const added = (home: string) =>
  Effect.promise(async () =>
    (
      JSON.parse(await readFile(join(home, "computers.json"), "utf8")) as {
        computers: { name: string }[];
      }
    ).computers.map((each) => each.name),
  );

/** What an agent read, or the log said, has nothing of the link, its host or the session. */
const nothingOfTheLink = (...said: unknown[]) =>
  expect(JSON.stringify(said).toLowerCase()).not.toContain(MARKER);

it.effect("with no Matter window, nothing shows and it says what the person does instead", () =>
  Effect.gen(function* () {
    const at = yield* world({ windowOpen: false });
    const failed = yield* Effect.flip(Fiber.join(yield* at.add));
    expect(failed).toMatchObject({
      code: "MATTER_WINDOW_CLOSED",
      message: "Matter's window isn't open on the computer, so there is nowhere to add a computer.",
      agentGuidance:
        "The person adds it in Settings → Connections themselves, or opens Matter's window and you ask again.",
    });
    expect(at.pushed).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "the sheet shown for the ask keeps Matter's windows from agents while it shows; the person adds a computer in it, and the agent hears its name and nothing of the link",
  () =>
    Effect.gen(function* () {
      const at = yield* world();
      const call = yield* at.add;
      const ask = yield* at.asked;
      yield* at.page("matter.computers.addShown", null);
      yield* at.page("matter.computers.addShown", ask);
      expect(yield* at.hidden).toBe(true);
      expect(yield* at.page("matter.computers.add", linkWith(GOOD), CODE, ask, null)).toMatchObject(
        {
          ok: true,
          value: { name: "studio" },
        },
      );
      const answer = yield* Fiber.join(call);
      expect(answer).toEqual({ ok: true, added: "studio" });
      expect(at.turns).toEqual(["asking", "confirmed"]);
      expect(yield* added(at.home)).toEqual(["studio"]);
      // Showing until it closes, as the sheet does once added.
      expect(yield* at.hidden).toBe(true);
      yield* at.page("matter.computers.addClosed", ask);
      expect(yield* at.hidden).toBe(false);
      expect(at.pushed).toEqual([{ ask }, { ended: ask }]);
      nothingOfTheLink(answer, at.logged);
    }).pipe(Effect.scoped),
);

it.effect(
  "a computer added already, whose kept session still lets this one in, is said as such to the agent, connected as it was, never as added",
  () =>
    Effect.gen(function* () {
      const at = yield* world();
      const first = yield* at.add;
      const ask = yield* at.asked;
      yield* at.page("matter.computers.addShown", ask);
      yield* at.page("matter.computers.add", linkWith(GOOD), CODE, ask, null);
      expect(yield* Fiber.join(first)).toEqual({ ok: true, added: "studio" });
      yield* at.page("matter.computers.addClosed", ask);
      const again = yield* at.add;
      const second = yield* at.asked;
      yield* at.page("matter.computers.addShown", second);
      expect(
        yield* at.page("matter.computers.add", linkWith(GOOD), CODE, second, null),
      ).toMatchObject({
        ok: true,
        value: { name: "studio" },
      });
      expect(yield* Fiber.join(again)).toEqual({
        ok: true,
        added: false,
        why: "studio was already added, and is connected as it was.",
      });
      expect(yield* added(at.home)).toEqual(["studio"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "closed, the agent hears so; after a refusal, it hears one fixed sentence for its code, with no host, the sheet keeping its own words",
  () =>
    Effect.gen(function* () {
      const closed = yield* world();
      const first = yield* closed.add;
      const ask = yield* closed.asked;
      yield* closed.page("matter.computers.addShown", ask);
      yield* closed.page("matter.computers.addClosed", ask);
      expect(yield* Fiber.join(first)).toEqual({
        ok: true,
        added: false,
        why: "The person closed it without adding a computer.",
      });
      expect(closed.turns).toEqual(["asking", "cancelled"]);

      for (const [token, code, why] of [
        [
          USED,
          "COMPUTER_LINK_REFUSED",
          "The other computer refused the link, or the link had ended.",
        ],
        [CUT, "COMPUTER_UNREACHABLE", "The other computer didn't answer."],
      ] as const) {
        const at = yield* world();
        const call = yield* at.add;
        const asked = yield* at.asked;
        yield* at.page("matter.computers.addShown", asked);
        const refused = yield* at.page("matter.computers.add", linkWith(token), CODE, asked, null);
        expect(refused).toMatchObject({ ok: false, failure: { code } });
        // The sheet stays for another try: the call still waits.
        expect(call.pollUnsafe()).toBeUndefined();
        yield* at.page("matter.computers.addClosed", asked);
        const answer = yield* Fiber.join(call);
        expect(answer).toEqual({ ok: true, added: false, why });
        expect(yield* added(at.home)).toEqual([]);
        nothingOfTheLink(answer, at.logged);
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "only the sheet shown for an ask settles it: the person's own add, or the first ask's after its call was cancelled, settles nothing",
  () =>
    Effect.gen(function* () {
      const at = yield* world();
      const first = yield* at.add;
      const a = yield* at.asked;
      yield* at.page("matter.computers.addShown", a);
      yield* Fiber.interrupt(first);
      expect(at.pushed).toEqual([{ ask: a }, { ended: a }]);

      const second = yield* at.add;
      const b = yield* at.asked;
      yield* at.page("matter.computers.addShown", b);
      // The first's sheet, kept by the person, adds; then their own sheet
      // adds it again, its kept session still good: connected as it was.
      expect(yield* at.page("matter.computers.add", linkWith(GOOD), CODE, a, null)).toMatchObject({
        ok: true,
      });
      expect(
        yield* at.page("matter.computers.add", linkWith(USED), CODE, null, null),
      ).toMatchObject({
        ok: true,
      });
      expect(second.pollUnsafe()).toBeUndefined();
      yield* at.page("matter.computers.addClosed", b);
      expect(yield* Fiber.join(second)).toEqual({
        ok: true,
        added: false,
        why: "The person closed it without adding a computer.",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "the page that can't show it says why: under the first-open screens, as if there were no window; with the person adding one already, that, and the person isn't asked",
  () =>
    Effect.gen(function* () {
      const away = yield* world();
      const first = yield* away.add;
      yield* away.page("matter.computers.addDeclined", yield* away.asked, "away");
      expect(yield* Effect.flip(Fiber.join(first))).toMatchObject({ code: "MATTER_WINDOW_CLOSED" });

      const busy = yield* world();
      const second = yield* busy.add;
      const ask = yield* busy.asked;
      // The person's own sheet, already open, shows no ask: the call waits.
      yield* busy.page("matter.computers.addShown", null);
      yield* Effect.yieldNow;
      expect(busy.turns).toEqual([]);
      yield* busy.page("matter.computers.addDeclined", ask, "busy");
      expect(yield* Fiber.join(second)).toEqual({
        ok: true,
        added: false,
        why: "The person is adding a computer already.",
      });
      expect(busy.turns).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("the window's connection gone ends an ask, and keeps no window from agents", () =>
  Effect.gen(function* () {
    const at = yield* world();
    const call = yield* at.add;
    const ask = yield* at.asked;
    yield* at.page("matter.computers.addShown", ask);
    yield* Scope.close(at.windowScope, Exit.void);
    expect(yield* Fiber.join(call)).toEqual({
      ok: true,
      added: false,
      why: "Matter's window closed before a computer was added.",
    });
    expect(yield* at.hidden).toBe(false);
  }).pipe(Effect.scoped),
);
