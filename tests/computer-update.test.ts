import { readFile, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { workingOf } from "../src/agent/bridge.ts";
import type { LinkedView } from "../src/agent/linked-trees.ts";
import type { AgentView } from "../src/agent/view.ts";
import {
  COMPUTER_PATH,
  COMPUTER_TICKET_PATH,
  COMPUTER_UPDATE_PATH,
  NOT_PAIRED_HEADER,
  PAIR_PATH,
} from "../src/contract/computer-paths.ts";
import { UPDATING_MS } from "../src/contract/computers.ts";
import { DeskUnavailable } from "../src/door/desk.ts";
import { Devices } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { InstallProgress } from "../src/installer/status.ts";
import type { ConfirmationInput } from "../src/sdk/confirmations.ts";
import { problemOf } from "../src/sdk/errors.ts";
import type { UpdateStatus, UpdatesView } from "../src/sdk/updates.ts";
import { Agent } from "../src/server/agent.ts";
import { agentComputers } from "../src/server/agent-computers.ts";
import { Computers } from "../src/server/computers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { UpdateDesk } from "../src/server/desks.ts";
import { RemoteUpdate } from "../src/server/remote-update.ts";
import { registerSettingsIpc } from "../src/server/settings-handlers.ts";
import { UpdateChanged, UpdateNotReady, UpdateOtherHome, Updates } from "../src/updates/updates.ts";
import { doorCalls } from "./door-calls.ts";
import { listenerServices, listeningWith } from "./listener-fixture.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** This computer's release, and two either side of it. */
const HERE = "2026.11.21.09";
const OLDER = "2026.11.19.03";
const NEWER = "2026.11.22.10";

/** The computer added here, as its record keeps it. */
const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  origin: "https://studio.example.ts.net:4100",
  session: "s".repeat(43),
};

/** This computer's updates: a release, or a development run's (none). */
const updatesHere = (release: string | undefined) =>
  Layer.succeed(
    Updates,
    Updates.of({
      view: Effect.succeed({ version: release ?? "2026.11.21.12", status: { kind: "upToDate" } }),
      views: Stream.empty,
      startedWell: Effect.void,
      checkNow: Effect.void,
      take: () => Effect.fail(new UpdateNotReady()),
      release,
      restartsInto: () => Effect.fail(new UpdateNotReady()),
    }),
  );

/** What studio answers, by the path it is asked: a body to send as JSON,
 * a status alone, its own word that this one isn't paired, or nothing at all. */
type Answer = object | number | "notPaired" | "silent" | "cut";
interface Plays {
  readonly who: Answer;
  readonly update?: Answer;
  readonly press?: (body: string) => Answer;
  readonly ticket?: Answer;
}

/** Studio, played on loopback; `asked` hears each path and body asked of it. */
const studio = (plays: Plays, asked: (path: string, body: string) => void = () => {}) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<Server>((listening) => {
          const send = (response: ServerResponse, answer: Answer | undefined) => {
            if (answer === "silent") return;
            if (answer === "cut") return response.socket?.destroy();
            if (answer === "notPaired")
              return response.writeHead(404, { [NOT_PAIRED_HEADER]: "1" }).end();
            if (answer === undefined) return response.writeHead(404).end();
            if (typeof answer === "number") return response.writeHead(answer).end();
            response.end(JSON.stringify(answer));
          };
          const server = createServer((request: IncomingMessage, response) => {
            let body = "";
            request.on("data", (part: Buffer) => {
              body += part.toString();
            });
            request.on("end", () => {
              const path = request.url ?? "";
              asked(path, body);
              if (path === COMPUTER_PATH) return send(response, plays.who);
              if (path === COMPUTER_UPDATE_PATH && request.method === "GET")
                return send(response, plays.update);
              if (path === COMPUTER_UPDATE_PATH && request.method === "POST")
                return send(response, plays.press?.(body));
              if (path === COMPUTER_TICKET_PATH)
                return send(response, plays.ticket ?? { ticket: "t" });
              send(response, undefined);
            });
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

/** Who studio says it is: a release (`version`), a development run's
 * (`release: false`), or as a Matter from before it said one. */
const who = (version?: string, release = true, build = __MATTER_BUILD__) => ({
  id: STUDIO.id,
  name: "studio",
  build,
  ...(version !== undefined ? { version, release, platform: "linux-arm64" } : {}),
});

/** What studio says of its updates. */
const view = (status: UpdateStatus, more: Partial<UpdatesView> = {}) => ({
  updates: { version: OLDER, status, ...more },
  working: 3,
});

/** Computers over a home that added studio, asking it on loopback, this
 * computer on `release`. */
const computersWith = (port: number, release: string | undefined) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("computer-update"));
    yield* Effect.promise(() =>
      writeFile(join(home, "computers.json"), JSON.stringify({ computers: [STUDIO] })),
    );
    return Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
      Layer.provideMerge(updatesHere(release)),
      Layer.provideMerge(ThisComputer.layer),
      Layer.provideMerge(Devices.layerWith(fakeTailscale())),
      Layer.provideMerge(HomeFiles.layer),
      Layer.provide(Home.layerTest(home)),
    );
  });

/** `use`, with the computers of this computer on `release`, studio playing `plays`. */
const against = <A, E>(
  plays: Plays,
  use: (computers: Computers["Service"]) => Effect.Effect<A, E, ThisComputer>,
  /** None: a development run here. */
  release: string | null = HERE,
  asked?: (path: string, body: string) => void,
) =>
  Effect.gen(function* () {
    const server = yield* studio(plays, asked);
    const { port } = server.address() as { port: number };
    const layer = yield* computersWith(port, release ?? undefined);
    return yield* Effect.gen(function* () {
      return yield* use(yield* Computers);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

const behind = (plays: Plays, release?: string | null) =>
  against(plays, (computers) => computers.behind(STUDIO.id), release);

it.live(
  "an older release there reads what a press would meet, from what that computer says of its updates",
  () =>
    Effect.gen(function* () {
      const there = (update: Answer) => behind({ who: who(OLDER), update });
      const press = (update: Answer) =>
        Effect.map(there(update), (read) => (read?.older === "there" ? read.press : read));
      expect(yield* there(view({ kind: "upToDate" }))).toEqual({
        older: "there",
        here: HERE,
        there: OLDER,
        press: { kind: "ready", working: 3 },
      });
      // A check under way, or one that failed, is what its own check does again.
      expect(yield* press(view({ kind: "failed", message: "x" }))).toEqual({
        kind: "ready",
        working: 3,
      });
      expect(yield* press(view({ kind: "off" }))).toEqual({ kind: "atThatComputer" });
      expect(yield* press(view({ kind: "freshDownload", version: HERE }))).toEqual({
        kind: "newApp",
      });
      expect(
        yield* press(view({ kind: "upToDate" }, { ready: { version: HERE, how: "install" } })),
      ).toEqual({ kind: "newApp" });
      expect(yield* press(view({ kind: "noSpace", version: HERE }))).toEqual({ kind: "noSpace" });
      expect(yield* press(view({ kind: "upToDate" }, { didntStart: HERE }))).toEqual({
        kind: "didntStart",
      });
      // Read tolerantly: a field or a status this Matter doesn't know is no refusal.
      expect(
        yield* press({
          ...view({ kind: "someday" } as unknown as UpdateStatus),
          later: { anything: true },
        }),
      ).toEqual({ kind: "ready", working: 3 });
      // It said its release, which came with this route: a plain 404 is a
      // gateway's in front of it, not reachable, never too old; its own word
      // is that it no longer lets this one in.
      expect(yield* Effect.flip(there(404))).toMatchObject({ code: "COMPUTER_UNREACHABLE" });
      expect(yield* Effect.flip(there("notPaired"))).toMatchObject({ code: "COMPUTER_UNPAIRED" });
      // An agent's read says the same.
      const standing = (update: Answer) =>
        Effect.map(
          against({ who: who(OLDER), update }, (computers) => computers.standings),
          ([one]) => one?.standing,
        );
      expect(yield* standing("notPaired")).toEqual({ kind: "unpaired" });
      expect(yield* standing(404)).toEqual({ kind: "outdated" });
    }),
);

it.live(
  "which side is older: this one, neither where a development run is one of them, and none on the same release",
  () =>
    Effect.gen(function* () {
      expect(yield* behind({ who: who(NEWER) })).toEqual({
        older: "here",
        here: HERE,
        there: NEWER,
      });
      // A Matter from before it said its version is older than any that says one.
      expect(yield* behind({ who: who(undefined, true, "an older build") })).toEqual({
        older: "there",
        here: HERE,
        there: undefined,
        press: { kind: "tooOld" },
      });
      expect(yield* behind({ who: who("2026.11.20.08", false, "other") })).toEqual({
        older: "neither",
      });
      expect(yield* behind({ who: who(OLDER, true, "other") }, null)).toEqual({
        older: "neither",
      });
      expect(yield* behind({ who: who(HERE) })).toBeNull();
    }),
);

it.live(
  "a ticket opens only to the same release, whatever the builds, and by the build where this one is a development run",
  () =>
    Effect.gen(function* () {
      const ticket = (said: Answer, release?: string | null) =>
        against(
          { who: said },
          (computers) =>
            computers
              .ticket(STUDIO.id)
              .pipe(
                Effect.match({ onFailure: (failure) => failure._tag, onSuccess: () => "bought" }),
              ),
          release,
        );
      expect(yield* ticket(who(HERE))).toBe("bought");
      expect(yield* ticket(who(OLDER))).toBe("COMPUTER_OUTDATED");
      expect(yield* ticket(who(HERE, false))).toBe("bought");
      expect(yield* ticket(who(OLDER, true, "other"), null)).toBe("COMPUTER_OUTDATED");
      expect(yield* ticket(who(OLDER, true), null)).toBe("bought");
      // Restarting for an update: not reachable, so it is tried again soon.
      expect(yield* ticket(503)).toBe("COMPUTER_UNREACHABLE");
      // Its Remote access turned off between who it is and its ticket: the
      // same, never an answer that reads wrong.
      expect(
        yield* against({ who: who(HERE), ticket: 503 }, (computers) =>
          computers
            .ticket(STUDIO.id)
            .pipe(
              Effect.match({ onFailure: (failure) => failure._tag, onSuccess: () => "bought" }),
            ),
        ),
      ).toBe("COMPUTER_UNREACHABLE");
    }),
);

it.live(
  "a press carries the release its row read and this one's, and answers what that computer said",
  () =>
    Effect.gen(function* () {
      const bodies: string[] = [];
      const press = (answer: Answer, from = OLDER, to = HERE) =>
        against(
          { who: who(OLDER), press: () => answer },
          (computers) => computers.update(STUDIO.id, from, to),
          HERE,
          (path, body) => {
            if (path === COMPUTER_UPDATE_PATH && body) bodies.push(body);
          },
        );
      expect(yield* press({ restarts: true })).toEqual({ kind: "restarting" });
      expect(bodies.map((body) => JSON.parse(body))).toEqual([{ from: OLDER, to: HERE }]);
      const refused = (refusal: string, status: UpdateStatus) =>
        press({ restarts: false, refusal, ...view(status) });
      expect(yield* refused("notReady", { kind: "upToDate" })).toEqual({
        kind: "refused",
        version: OLDER,
        why: "notReady",
      });
      expect(yield* refused("otherFormat", { kind: "upToDate" })).toMatchObject({
        why: "otherFormat",
      });
      // What stops a press there says why before its own refusal does.
      expect(yield* refused("notReady", { kind: "noSpace", version: HERE })).toMatchObject({
        why: "noSpace",
      });
      expect(yield* refused("changed", { kind: "upToDate" })).toEqual({ kind: "changed" });
      // A gateway's answer in front of it: an unanswered press, asked once,
      // never sent again by itself; its own word says it no longer lets this one in.
      for (const status of [404, 503]) {
        bodies.length = 0;
        expect(yield* press(status), `${status}`).toEqual({ kind: "unanswered" });
        expect(bodies).toHaveLength(1);
      }
      expect(yield* Effect.flip(press("notPaired"))).toMatchObject({ code: "COMPUTER_UNPAIRED" });
      // A release that isn't this one's is asked of nobody.
      bodies.length = 0;
      expect(yield* press({ restarts: true }, OLDER, NEWER)).toEqual({ kind: "changed" });
      expect(bodies).toEqual([]);
    }),
);

it.effect("a press with no answer by its bound has an unknown outcome, never a restart", () =>
  Effect.gen(function* () {
    const pressed = yield* Deferred.make<void>();
    const server = yield* studio({
      who: who(OLDER),
      press: () => {
        Deferred.doneUnsafe(pressed, Effect.void);
        return "silent";
      },
    });
    const { port } = server.address() as { port: number };
    const layer = yield* computersWith(port, HERE);
    yield* Effect.gen(function* () {
      const computers = yield* Computers;
      const update = yield* Effect.forkChild(computers.update(STUDIO.id, OLDER, HERE));
      yield* Deferred.await(pressed);
      yield* TestClock.adjust(UPDATING_MS - 1);
      expect(update.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(update)).toEqual({ kind: "unanswered" });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped),
);

it.live(
  "an agent's read says each computer's version and system, and one on an older release says so in its row's words",
  () =>
    Effect.gen(function* () {
      const standings = yield* against(
        { who: who(OLDER), update: view({ kind: "off" }) },
        (computers) => computers.standings,
      );
      expect(standings).toEqual([
        {
          computer: { id: STUDIO.id, name: "studio", origin: STUDIO.origin },
          standing: {
            kind: "outdated",
            behind: { older: "there", here: HERE, there: OLDER, press: { kind: "atThatComputer" } },
          },
          runs: { version: OLDER, platform: "linux-arm64" },
        },
      ]);
    }),
);

it.effect(
  "an agent's read waits 10 s for a computer that says nothing, 2 s once its last ticket failed, and sees it as soon as it answers",
  () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<string>();
      const plays: { who: Answer; ticket: Answer } = { who: "silent", ticket: "silent" };
      const server = yield* studio(plays, (path) => void Queue.offerUnsafe(asked, path));
      const { port } = server.address() as { port: number };
      const layer = yield* computersWith(port, HERE);
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        /** Where the read says studio stands, still unsaid 1 ms before `ms`. */
        const saidAt = (ms: number) =>
          Effect.gen(function* () {
            const read = yield* Effect.forkChild(computers.standings);
            yield* Queue.take(asked);
            yield* TestClock.adjust(ms - 1);
            expect(read.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust(1);
            expect(read.pollUnsafe(), `said by ${ms} ms`).toBeDefined();
            return (yield* Fiber.join(read)).map(({ standing }) => standing.kind);
          });
        // Nothing known of it yet.
        expect(yield* saidAt(10_000)).toEqual(["unreachable"]);
        const ticket = yield* Effect.forkChild(Effect.flip(computers.ticket(STUDIO.id)));
        yield* Queue.take(asked);
        yield* TestClock.adjust(10_000);
        expect(yield* Fiber.join(ticket)).toMatchObject({ code: "COMPUTER_UNREACHABLE" });
        expect(yield* saidAt(2_000)).toEqual(["unreachable"]);
        plays.who = who(HERE);
        expect((yield* computers.standings).map(({ standing }) => standing.kind)).toEqual([
          "connected",
        ]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

it.live(
  "an agent's read takes the name each computer says it goes by now, and keeps it, so a call by that name finds it",
  () =>
    Effect.gen(function* () {
      const renamed = { ...who(HERE), name: "studio in the back room" };
      const [standings, listed] = yield* against({ who: renamed }, (computers) =>
        Effect.all([computers.standings, computers.listed]),
      );
      expect(standings.map(({ computer }) => computer.name)).toEqual(["studio in the back room"]);
      expect(listed.map(({ name }) => name)).toEqual(["studio in the back room"]);
    }),
);

it.live(
  "a computer is named as it says it goes by now: told renamed, it is asked and kept at once, and the log says that name as it goes away and comes back",
  () =>
    Effect.gen(function* () {
      const logged: string[] = [];
      const capture = Logger.layer([
        Logger.make(({ message }) => {
          logged.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
        }),
      ]);
      // What studio answers to who it is, changed as the test goes.
      const plays: { who: Answer } = { who: 502 };
      yield* against(plays, (computers) =>
        Effect.gen(function* () {
          yield* Effect.flip(computers.ticket(STUDIO.id));
          expect(logged.at(-1)).toBe(
            "studio went away: asking who it is failed, COMPUTER_UNREACHABLE",
          );
          // Renamed while it was away: back under the name it says.
          plays.who = { ...who(HERE), name: "beta" };
          yield* computers.ticket(STUDIO.id);
          expect(logged.at(-1)).toBe("beta is back");
          // Renamed while connected, as the page's connection hears it: kept now.
          plays.who = { ...who(HERE), name: "gamma" };
          yield* computers.named(STUDIO.id);
          expect((yield* computers.listed).map(({ name }) => name)).toEqual(["gamma"]);
          plays.who = 502;
          const away = yield* Effect.flip(computers.ticket(STUDIO.id));
          expect(away.message).toBe("Matter couldn't reach gamma.");
          expect(logged.at(-1)).toBe(
            "gamma went away: asking who it is failed, COMPUTER_UNREACHABLE",
          );
        }).pipe(Effect.provide(capture)),
      );
    }),
);

/** This computer's own updates, scripted for its routes: its release, what
 * its Settings shows, each check asked of it, and what a restart now runs. */
const answering = (options: {
  readonly restartsInto: Updates["Service"]["restartsInto"];
  readonly checked: string[];
  readonly restarted: Deferred.Deferred<void>;
  readonly restarts: string[];
  /** Its check, which a test may hold: one that ends at once by default. */
  readonly check?: Effect.Effect<void>;
  readonly installing?: Effect.Effect<boolean>;
  readonly restart?: Effect.Effect<void, unknown>;
}) =>
  RemoteUpdate.layerWith(Effect.succeed(2), Effect.void, Effect.void, options.installing).pipe(
    Layer.provideMerge(
      Layer.succeed(
        Updates,
        Updates.of({
          view: Effect.succeed({ version: OLDER, status: { kind: "upToDate" } }),
          views: Stream.empty,
          startedWell: Effect.void,
          checkNow: Effect.andThen(
            Effect.sync(() => void options.checked.push("check")),
            options.check ?? Effect.void,
          ),
          take: () => Effect.fail(new UpdateNotReady()),
          release: OLDER,
          restartsInto: options.restartsInto,
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(UpdateDesk, {
        restart:
          options.restart ??
          Effect.sync(() => {
            options.restarts.push("restart");
            Deferred.doneUnsafe(options.restarted, Effect.void);
          }),
      } as unknown as UpdateDesk["Service"]),
    ),
  );

it.live(
  "a paired device reads who this computer is with its release and system, and what an update would meet; anyone else gets the 404",
  () =>
    Effect.gen(function* () {
      const restarted = yield* Deferred.make<void>();
      const { send, device, origin, self } = yield* listeningWith(
        undefined,
        answering({
          restartsInto: () => Effect.void,
          checked: [],
          restarted,
          restarts: [],
        }),
      );
      const { cookie, device: paired } = yield* device;
      const asDevice = { cookie, origin };
      const read = (path: string) =>
        Effect.map(
          Effect.promise(() => send("GET", path, asDevice)),
          (answered) => JSON.parse(answered.body.toString()) as unknown,
        );
      expect(yield* read(COMPUTER_PATH)).toEqual({
        ...self,
        build: __MATTER_BUILD__,
        version: OLDER,
        release: true,
        platform: `${process.platform}-${process.arch}`,
        // The ID it knows the asker by: its device's here.
        you: paired.id,
      });
      expect(yield* read(COMPUTER_UPDATE_PATH)).toEqual({
        updates: { version: OLDER, status: { kind: "upToDate" } },
        working: 2,
      });
      for (const method of ["GET", "POST"])
        expect((yield* Effect.promise(() => send(method, COMPUTER_UPDATE_PATH, {}))).status).toBe(
          404,
        );
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a press restarts this computer only while it runs the release asked from, only into the one asked once its own check has it, and once; meanwhile it says it is restarting",
  () =>
    Effect.gen(function* () {
      const checked: string[] = [];
      const restarts: string[] = [];
      const restarted = yield* Deferred.make<void>();
      let installing = false;
      let into: Updates["Service"]["restartsInto"] = () => Effect.fail(new UpdateNotReady());
      const { send, device, origin } = yield* listeningWith(
        undefined,
        answering({
          restartsInto: (version) => into(version),
          checked,
          restarted,
          restarts,
          installing: Effect.sync(() => installing),
        }),
      );
      const { cookie } = yield* device;
      const asDevice = { cookie, origin, "content-type": "application/json" };
      const press = (body: string) =>
        Effect.map(
          Effect.promise(() => send("POST", COMPUTER_UPDATE_PATH, asDevice, body)),
          (answered) =>
            answered.status === 200
              ? (JSON.parse(answered.body.toString()) as unknown)
              : answered.status,
        );
      const asked = (from: string, to: string) => press(JSON.stringify({ from, to }));

      // It runs another release than the asker read: nothing checked or stopped.
      expect(yield* asked(HERE, NEWER)).toMatchObject({ restarts: false, refusal: "changed" });
      expect(checked).toEqual([]);
      expect(yield* asked(OLDER, HERE)).toMatchObject({
        restarts: false,
        refusal: "notReady",
        updates: { version: OLDER },
        working: 2,
      });
      expect(checked).toEqual(["check"]);
      into = (version) => Effect.fail(new UpdateOtherHome({ version }));
      expect(yield* asked(OLDER, HERE)).toMatchObject({ restarts: false, refusal: "otherFormat" });
      for (const body of ["", "{}", JSON.stringify({ from: OLDER, to: "next" }), "x".repeat(300)])
        expect(yield* press(body)).toBe(400);
      expect(restarts).toEqual([]);

      into = () => Effect.void;
      installing = true;
      expect(yield* asked(OLDER, HERE)).toMatchObject({ restarts: false, refusal: "busy" });
      expect(restarts).toEqual([]);
      installing = false;

      const intoAsked: string[] = [];
      into = (version) => Effect.sync(() => void intoAsked.push(version));
      expect(yield* asked(OLDER, HERE)).toEqual({ restarts: true });
      yield* Deferred.await(restarted);
      expect(intoAsked).toEqual([HERE]);
      expect((yield* Effect.promise(() => send("GET", COMPUTER_PATH, asDevice))).status).toBe(503);
      expect(
        (yield* Effect.promise(() => send("POST", COMPUTER_TICKET_PATH, asDevice))).status,
      ).toBe(503);
      expect(yield* asked(OLDER, HERE)).toEqual({ restarts: true });
      expect(restarts).toEqual(["restart"]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a failed desktop restart answers notReady to concurrent callers and clears restarting state",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const secondChecked = yield* Deferred.make<void>();
      const checked: string[] = [];
      let restartCalls = 0;
      const { send, device, origin } = yield* listeningWith(
        undefined,
        answering({
          restartsInto: () => Effect.void,
          checked,
          check: Effect.sync(() => {
            if (checked.length === 2) Deferred.doneUnsafe(secondChecked, Effect.void);
          }),
          restarted: yield* Deferred.make<void>(),
          restarts: [],
          restart: Effect.gen(function* () {
            restartCalls++;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(finish);
            return yield* Effect.fail(new UpdateNotReady());
          }),
        }),
      );
      const { cookie } = yield* device;
      const asDevice = { cookie, origin, "content-type": "application/json" };
      const body = JSON.stringify({ from: OLDER, to: HERE });
      const first = send("POST", COMPUTER_UPDATE_PATH, asDevice, body);
      yield* Deferred.await(started);
      const second = send("POST", COMPUTER_UPDATE_PATH, asDevice, body);
      yield* Deferred.await(secondChecked);
      // Let the second request advance from checkNow onto the in-flight attempt before it fails.
      yield* Effect.sleep("20 millis");
      yield* Deferred.succeed(finish, undefined);
      const [a, b] = yield* Effect.promise(() => Promise.all([first, second]));
      expect(restartCalls).toBe(1);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(JSON.parse(a.body.toString())).toMatchObject({
        restarts: false,
        refusal: "notReady",
      });
      expect(JSON.parse(b.body.toString())).toMatchObject({
        restarts: false,
        refusal: "notReady",
      });
      expect((yield* Effect.promise(() => send("GET", COMPUTER_PATH, asDevice))).status).toBe(200);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a caller unpaired while waiting on an in-flight restart never receives restart success",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const secondChecked = yield* Deferred.make<void>();
      const checked: string[] = [];
      const { send, device, origin, devices } = yield* listeningWith(
        undefined,
        answering({
          restartsInto: () => Effect.void,
          checked,
          check: Effect.sync(() => {
            if (checked.length === 2) Deferred.doneUnsafe(secondChecked, Effect.void);
          }),
          restarted: yield* Deferred.make<void>(),
          restarts: [],
          restart: Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(finish)),
        }),
      );
      const firstDevice = yield* device;
      const secondDevice = yield* device;
      const body = JSON.stringify({ from: OLDER, to: HERE });
      const first = send(
        "POST",
        COMPUTER_UPDATE_PATH,
        { cookie: firstDevice.cookie, origin, "content-type": "application/json" },
        body,
      );
      yield* Deferred.await(started);
      const second = send(
        "POST",
        COMPUTER_UPDATE_PATH,
        { cookie: secondDevice.cookie, origin, "content-type": "application/json" },
        body,
      );
      yield* Deferred.await(secondChecked);
      yield* Effect.sleep("20 millis");
      yield* devices.unpair(secondDevice.device.id);
      yield* Deferred.succeed(finish, undefined);
      const [a, b] = yield* Effect.promise(() => Promise.all([first, second]));
      expect(a.status).toBe(200);
      expect(JSON.parse(a.body.toString())).toEqual({ restarts: true });
      expect(b.status).toBe(404);
      expect(b.headers[NOT_PAIRED_HEADER]).toBe("1");
      expect(b.body.toString()).toBe("");
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live("a press's body past its bound is refused as it arrives, never read to its end", () =>
  Effect.gen(function* () {
    const { listener, device, origin } = yield* listeningWith(
      undefined,
      answering({
        restartsInto: () => Effect.void,
        checked: [],
        restarted: yield* Deferred.make<void>(),
        restarts: [],
      }),
    );
    const { cookie } = yield* device;
    // Sent in part and never ended: only a read that stops at its bound answers it.
    const status = yield* Effect.promise(
      () =>
        new Promise<number>((answered, failed) => {
          const sent = request(
            {
              host: "127.0.0.1",
              port: listener.port,
              method: "POST",
              path: COMPUTER_UPDATE_PATH,
              headers: { cookie, origin, "content-type": "application/json" },
            },
            (response) => {
              answered(response.statusCode ?? 0);
              sent.destroy();
            },
          );
          sent.on("error", failed);
          sent.write("x".repeat(64 * 1024));
        }),
    );
    expect(status).toBe(400);
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

/** The person's cards, each kept and answered `decision`. */
const cardsAnswering = (cards: ConfirmationInput[], decision: "confirmed" | "cancelled") =>
  Layer.succeed(
    Confirmations,
    Confirmations.of({
      ask: (input) => Effect.sync(() => void cards.push(input)).pipe(Effect.as({ decision })),
      snapshot: Effect.succeed([]),
      changes: Stream.empty,
      closeInstallation: () => Effect.void,
      closeComputer: () => Effect.void,
    }),
  );

it.live(
  "an agent's update asks the person with the row's words, the agents working there read just before, and carries the releases its card named; a computer that changed meanwhile is updated nowhere",
  () =>
    Effect.gen(function* () {
      const bodies: string[] = [];
      const cards: ConfirmationInput[] = [];
      const updateWith = (plays: Plays, decision: "confirmed" | "cancelled" = "confirmed") =>
        against(
          plays,
          (computers) =>
            Effect.gen(function* () {
              const agent = agentComputers(computers, yield* ThisComputer, () => undefined);
              return yield* agent.update("studio", {}).pipe(
                Effect.provide(cardsAnswering(cards, decision)),
                Effect.catch((failure) => Effect.succeed(problemOf(failure).code)),
              );
            }),
          HERE,
          (path, body) => {
            if (path === COMPUTER_UPDATE_PATH && body) bodies.push(body);
          },
        );
      const older = { who: who(OLDER), update: view({ kind: "upToDate" }) };
      expect(yield* updateWith({ ...older, press: () => ({ restarts: true }) })).toEqual({
        ok: true,
        restarting: HERE,
        next: "matter_computers says when studio runs it.",
      });
      expect(cards).toMatchObject([
        {
          title: "Update Matter on studio?",
          summary: `studio restarts into Matter ${HERE}, and what runs there stops. 3\u00a0agents are working on it now.`,
          confirmLabel: "Update",
        },
      ]);
      expect(bodies.map((body) => JSON.parse(body))).toEqual([{ from: OLDER, to: HERE }]);
      // A refusal, or no answer, is a coded failure, in the row's own words.
      const failed = (plays: Plays) =>
        against(plays, (computers) =>
          Effect.gen(function* () {
            const agent = agentComputers(computers, yield* ThisComputer, () => undefined);
            return problemOf(
              yield* Effect.flip(
                agent.update("studio", {}).pipe(Effect.provide(cardsAnswering([], "confirmed"))),
              ),
            );
          }),
        );
      expect(
        yield* failed({
          ...older,
          press: () => ({ restarts: false, refusal: "notReady", ...view({ kind: "upToDate" }) }),
        }),
      ).toMatchObject({
        code: "COMPUTER_UPDATE_REFUSED",
        message: `studio is still on Matter ${OLDER}. It has no Matter ${HERE} to update to yet.`,
      });
      expect(yield* failed({ ...older, press: () => "cut" })).toMatchObject({
        code: "COMPUTER_UPDATE_UNANSWERED",
        message: "studio didn't answer, so whether it is updating isn't known.",
      });
      expect(
        yield* updateWith({
          ...older,
          press: () => ({ restarts: false, refusal: "changed", ...view({ kind: "upToDate" }) }),
        }),
      ).toBe("COMPUTER_UPDATE_CHANGED");
      // Declined: nothing asked of studio.
      bodies.length = 0;
      expect(
        yield* updateWith({ ...older, press: () => ({ restarts: true }) }, "cancelled"),
      ).toMatchObject({
        ok: false,
        code: "DECLINED",
      });
      expect(bodies).toEqual([]);
      // What a press can't do is said in its row's words, and nobody is asked.
      cards.length = 0;
      expect(yield* updateWith({ who: who(OLDER), update: view({ kind: "off" }) })).toBe(
        "COMPUTER_NOT_UPDATABLE",
      );
      expect(yield* updateWith({ who: who(HERE) })).toBe("COMPUTER_NOT_UPDATABLE");
      expect(cards).toEqual([]);
    }),
);

for (const [gone, answered] of [
  ["unpaired", { status: 404, marked: "1" }],
  ["turned Remote access off", { status: 503, marked: undefined }],
] as const)
  for (const ready of [true, false])
    it.live(
      `a device ${gone} while this computer's check ran restarts nothing, and is answered as such a session is, whether the check found the release (${ready}) or not`,
      () =>
        Effect.gen(function* () {
          const restarts: string[] = [];
          const checking = yield* Deferred.make<void>();
          const checked = yield* Deferred.make<void>();
          const { send, device, origin, devices } = yield* listeningWith(
            undefined,
            answering({
              restartsInto: () => (ready ? Effect.void : Effect.fail(new UpdateNotReady())),
              checked: [],
              restarted: yield* Deferred.make<void>(),
              restarts,
              check: Effect.andThen(Deferred.succeed(checking, undefined), Deferred.await(checked)),
            }),
          );
          const { cookie, device: paired } = yield* device;
          const pressing = send(
            "POST",
            COMPUTER_UPDATE_PATH,
            { cookie, origin, "content-type": "application/json" },
            JSON.stringify({ from: OLDER, to: HERE }),
          );
          yield* Deferred.await(checking);
          if (gone === "unpaired") yield* devices.unpair(paired.id);
          else yield* devices.serve(false);
          yield* Deferred.succeed(checked, undefined);
          const { status, headers, body } = yield* Effect.promise(() => pressing);
          // Nothing of this computer's updates is told the session gone.
          expect({ status, marked: headers[NOT_PAIRED_HEADER], body: body.toString() }).toEqual({
            ...answered,
            body: "",
          });
          expect(restarts).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(listenerServices)),
    );

it.live(
  "a computer turned off here is asked nothing, not its ticket, which side is older, its update or who it is for an agent, stays off across a new start, and on again is asked as before; a record without the field is on",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const server = yield* studio({ who: who(HERE) }, (path) => void asked.push(path));
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => tempFolder("computer-off"));
      yield* Effect.promise(() =>
        writeFile(join(home, "computers.json"), JSON.stringify({ computers: [STUDIO] })),
      );
      const layer = Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
        Layer.provideMerge(updatesHere(HERE)),
        Layer.provideMerge(ThisComputer.layer),
        Layer.provideMerge(Devices.layerWith(fakeTailscale())),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      );
      const code = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
        Effect.match(effect, { onFailure: (failure) => failure._tag, onSuccess: () => "asked" });
      // No field: on, and asked.
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        expect(yield* code(computers.ticket(STUDIO.id))).toBe("asked");
        yield* computers.turn(STUDIO.id, false);
      }).pipe(Effect.provide(layer));
      asked.length = 0;
      // A new start over the same home: still off, and nothing asked of it.
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        const view = yield* computers.view;
        expect(view.ok && view.computers).toEqual([
          { id: STUDIO.id, name: "studio", origin: STUDIO.origin, off: true },
        ]);
        expect(yield* code(computers.ticket(STUDIO.id))).toBe("COMPUTER_OFF");
        expect(yield* code(computers.behind(STUDIO.id))).toBe("COMPUTER_OFF");
        expect(yield* code(computers.update(STUDIO.id, OLDER, HERE))).toBe("COMPUTER_OFF");
        expect((yield* computers.standings).map(({ standing }) => standing)).toEqual([
          { kind: "off" },
        ]);
        const forwarded = yield* Effect.promise(() =>
          computers.forward(STUDIO.id, new Request("http://door/x"), {
            pathname: "/x",
            search: "",
          }),
        );
        expect(forwarded.status).toBe(502);
        expect(asked).toEqual([]);
        yield* computers.turn(STUDIO.id, true);
        expect(yield* code(computers.ticket(STUDIO.id))).toBe("asked");
      }).pipe(Effect.provide(layer));
      expect(asked).toContain(COMPUTER_PATH);
      const kept = JSON.parse(
        yield* Effect.promise(() => readFile(join(home, "computers.json"), "utf8")),
      );
      expect(kept).toEqual({ computers: [STUDIO] });
    }).pipe(Effect.scoped),
);

it.live(
  "a link at the address of a computer where another computer now answers pairs with that one and replaces its row, so the row's Pair again works",
  () =>
    Effect.gen(function* () {
      const OTHER = "00000000-0000-4000-8000-0000000000bb";
      const NEW_SESSION = "n".repeat(43);
      const cookie = `${sessionCookieName(4100)}=${NEW_SESSION}`;
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<Server>((listening) => {
              const answering = createServer((request, response) => {
                request.resume();
                request.on("end", () => {
                  if (request.url === PAIR_PATH && request.method === "POST")
                    return response.writeHead(204, { "set-cookie": `${cookie}; Path=/` }).end();
                  // Another computer, whichever session asks: not studio.
                  const other = { id: OTHER, name: "tower", build: __MATTER_BUILD__ };
                  if (request.url === COMPUTER_PATH) return response.end(JSON.stringify(other));
                  if (request.url === COMPUTER_TICKET_PATH && request.method === "POST")
                    return response.end(JSON.stringify({ ticket: "t", computer: other }));
                  response.writeHead(404).end();
                });
              });
              answering.listen(0, "127.0.0.1", () => listening(answering));
            }),
        ),
        (answering) =>
          Effect.promise(
            () =>
              new Promise<void>((closed) => {
                answering.closeAllConnections();
                answering.close(() => closed());
              }),
          ),
      );
      const { port } = server.address() as { port: number };
      const layer = yield* computersWith(port, HERE);
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        expect(yield* Effect.flip(computers.ticket(STUDIO.id))).toMatchObject({
          _tag: "COMPUTER_NOT_THE_SAME",
        });
        const added = yield* computers.add(`${STUDIO.origin}${PAIR_PATH}#token`, "1234", null);
        expect(added).toEqual({ id: OTHER, name: "tower", origin: STUDIO.origin });
        const view = yield* computers.view;
        expect(view.ok && view.computers).toEqual([added]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

it.live(
  "Turn off and Turn on change the row at the press: what was admitted there finishes behind it",
  () =>
    Effect.gen(function* () {
      const server = yield* studio({ who: who(HERE) }, () => {});
      const { port } = server.address() as { port: number };
      const home = yield* Effect.promise(() => tempFolder("computer-turn"));
      yield* Effect.promise(() =>
        writeFile(join(home, "computers.json"), JSON.stringify({ computers: [STUDIO] })),
      );
      const layer = Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
        Layer.provideMerge(updatesHere(HERE)),
        Layer.provideMerge(ThisComputer.layer),
        Layer.provideMerge(Devices.layerWith(fakeTailscale())),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(home)),
      );
      yield* Effect.gen(function* () {
        const computers = yield* Computers;
        // What its helpers there finish takes as long as it takes.
        let finished = yield* Deferred.make<void>();
        yield* computers.onLeaving(() => Deferred.await(finished));
        for (const on of [false, true]) {
          finished = yield* Deferred.make<void>();
          const shown = yield* Deferred.make<boolean>();
          yield* computers.heard((view) => {
            if (view.ok)
              Deferred.doneUnsafe(shown, Effect.succeed(view.computers[0]?.off === true));
          });
          const turning = yield* Effect.forkChild(computers.turn(STUDIO.id, on));
          expect(yield* Deferred.await(shown)).toBe(!on);
          expect(turning.pollUnsafe()).toBeUndefined();
          yield* Deferred.succeed(finished, undefined);
          yield* Fiber.join(turning);
        }
      }).pipe(Effect.scoped, Effect.provide(layer));
    }).pipe(Effect.scoped),
);

/** This computer on `HERE`, with `NEWER` ready to restart into. */
const readyHere = Layer.succeed(
  Updates,
  Updates.of({
    view: Effect.succeed({
      version: HERE,
      status: { kind: "upToDate" },
      ready: { version: NEWER, how: "restart" },
    }),
    views: Stream.empty,
    startedWell: Effect.void,
    checkNow: Effect.void,
    take: () => Effect.fail(new UpdateNotReady()),
    release: HERE,
    restartsInto: () => Effect.void,
  }),
);

/** `use`, this computer on `HERE` with `NEWER` ready, studio playing `plays`. */
const withNewerReady = <A, E>(
  plays: Plays,
  use: (computers: Computers["Service"]) => Effect.Effect<A, E, ThisComputer>,
  asked?: (path: string, body: string) => void,
) =>
  Effect.gen(function* () {
    const server = yield* studio(plays, asked);
    const { port } = server.address() as { port: number };
    const home = yield* Effect.promise(() => tempFolder("computer-update-all"));
    yield* Effect.promise(() =>
      writeFile(join(home, "computers.json"), JSON.stringify({ computers: [STUDIO] })),
    );
    const layer = Computers.layerWith(() => new URL(`http://127.0.0.1:${port}`)).pipe(
      Layer.provideMerge(readyHere),
      Layer.provideMerge(ThisComputer.layer),
      Layer.provideMerge(Devices.layerWith(fakeTailscale())),
      Layer.provideMerge(HomeFiles.layer),
      Layer.provide(Home.layerTest(home)),
    );
    return yield* Effect.gen(function* () {
      return yield* use(yield* Computers);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

it.live(
  "what a press to the release ready here would meet at each computer: its release and press, already on it, or a development run",
  () =>
    Effect.gen(function* () {
      const pressFor = (plays: Plays) =>
        withNewerReady(plays, (computers) => computers.pressFor(STUDIO.id, NEWER));
      // On this computer's release, as two connected computers are.
      expect(yield* pressFor({ who: who(HERE), update: view({ kind: "upToDate" }) })).toEqual({
        kind: "press",
        from: HERE,
        press: { kind: "ready", working: 3 },
      });
      expect(
        yield* pressFor({
          who: who(HERE),
          update: view({ kind: "upToDate" }, { ready: { version: NEWER, how: "install" } }),
        }),
      ).toEqual({ kind: "press", from: HERE, press: { kind: "newApp" } });
      expect(yield* pressFor({ who: who(NEWER) })).toEqual({ kind: "current" });
      expect(yield* pressFor({ who: who("2026.11.21.12", false) })).toEqual({ kind: "devRun" });
    }),
);

it.live(
  "a press to the release ready here asks that computer from its release to that one; one to a release not ready here asks nothing",
  () =>
    Effect.gen(function* () {
      const bodies: string[] = [];
      const outcomes = yield* withNewerReady(
        { who: who(HERE), update: view({ kind: "upToDate" }), press: () => ({ restarts: true }) },
        (computers) =>
          Effect.all([
            computers.update(STUDIO.id, HERE, NEWER),
            computers.update(STUDIO.id, HERE, "2026.11.23.01"),
          ]),
        (path, body) => {
          if (path === COMPUTER_UPDATE_PATH && body) bodies.push(body);
        },
      );
      expect(outcomes).toEqual([{ kind: "restarting" }, { kind: "changed" }]);
      expect(bodies).toEqual([JSON.stringify({ from: HERE, to: NEWER })]);
    }),
);

it("the agents an update says it stops count each helper working here for another computer", () => {
  const linked = (state: LinkedView["standing"]["state"]): LinkedView => ({
    helper: {
      kind: "helper",
      parent: { kind: "computer", device: "d1", tree: "t1" },
      helper: "h1",
    },
    from: "mac",
    description: "Build",
    engine: "codex",
    asks: [],
    standing: { state, since: 1 },
  });
  // Nothing of this computer's own works: the helper another computer started here is the work.
  const view = (each: readonly LinkedView[]) =>
    ({ session: null, linked: each }) as unknown as AgentView;
  expect(workingOf(view([linked("working")]), [])).toBe(1);
  expect(workingOf(view([linked("working"), linked("input")]), [])).toBe(2);
  expect(workingOf(view([]), [])).toBe(0);
  expect(workingOf(null, [])).toBe(0);
});

it.effect(
  "a page's Restart restarts this computer only into exactly the restart ready, and a refusal stops nothing and restarts nothing",
  () =>
    Effect.gen(function* () {
      /** What happened here, in order: agents told Matter is updating, and the desk's restarts. */
      const happened: string[] = [];
      let ready: { version: string; how: "restart" | "install" } | undefined;
      /** Whether the desk refuses the restart, as with no desktop to take it. */
      let deskGone = false;
      const agentView = yield* SubscriptionRef.make<AgentView | null>(null);
      const layer = Layer.mergeAll(
        Layer.succeed(
          Updates,
          Updates.of({
            view: Effect.succeed({ version: HERE, status: { kind: "upToDate" } }),
            views: Stream.empty,
            startedWell: Effect.void,
            checkNow: Effect.void,
            take: () => Effect.succeed({ how: "restart" }),
            release: HERE,
            // As the service decides: that exact version, ready, and a restart.
            restartsInto: (version) =>
              !ready
                ? Effect.fail(new UpdateNotReady())
                : ready.how !== "restart" || ready.version !== version
                  ? Effect.fail(new UpdateChanged({ ready: ready.version, shown: version }))
                  : Effect.void,
          }),
        ),
        Layer.succeed(UpdateDesk, {
          restart: Effect.suspend(() =>
            deskGone
              ? Effect.fail(new DeskUnavailable())
              : Effect.sync(() => void happened.push("restart")),
          ),
        } as unknown as UpdateDesk["Service"]),
        InstallProgress.layer,
        Layer.succeed(Agent, {
          view: agentView,
          updating: Effect.sync(() => void happened.push("updating")),
          clearUpdating: Effect.sync(() => void happened.push("cleared")),
        } as unknown as Agent["Service"]),
      );
      yield* Effect.gen(function* () {
        const door = yield* doorCalls<Updates | UpdateDesk | Agent | InstallProgress>(() => {});
        // Only the restart is asked here: the rest of Settings' handlers never run.
        registerSettingsIpc(door.answer as never, door.read as never);
        const restart = (version: string) =>
          Effect.promise(() => door.call("matter.updates.restart", version));
        expect(problemOf(yield* restart(NEWER)).code).toBe("UPDATE_NOT_READY");
        ready = { version: NEWER, how: "install" };
        expect(problemOf(yield* restart(NEWER)).code).toBe("UPDATE_CHANGED");
        ready = { version: NEWER, how: "restart" };
        expect(problemOf(yield* restart(OLDER)).code).toBe("UPDATE_CHANGED");
        // While a quark builds here, a restart would cut it short.
        const { status } = yield* InstallProgress;
        const idle = yield* SubscriptionRef.get(status);
        yield* SubscriptionRef.set(status, { ...idle, taking: new Set(["review"]) });
        expect(yield* restart(NEWER)).toBe(false);
        expect(happened).toEqual([]);
        yield* SubscriptionRef.set(status, idle);
        expect(yield* restart(NEWER)).toBe(true);
        expect(happened).toEqual(["updating", "restart"]);
        // A restart the desk can't take leaves this Matter as it was.
        happened.length = 0;
        deskGone = true;
        expect(problemOf(yield* restart(NEWER)).code).toBe("DESK_UNAVAILABLE");
        expect(happened).toEqual(["updating", "cleared"]);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
);
