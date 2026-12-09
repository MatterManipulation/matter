import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vitest";
import { Devices, type Pairing } from "../src/door/devices.ts";
import {
  servesMatter,
  type TailnetFailure,
  type Tailscale,
  TailscaleMissing,
  TailscaleRefused,
} from "../src/door/tailnet.ts";
import { ADDRESS_PORT, type LeftPorts } from "../src/home/door-ports.ts";
import { HomeFileWriteFailed } from "../src/home/file.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A fixture's name: no test reads a real tailnet's. */
const NAME = "computer.example.ts.net";
const PORT = ADDRESS_PORT;
const ORIGIN = `https://${NAME}:${PORT}`;

type BeforeWrite = () => Effect.Effect<void, HomeFileWriteFailed>;
/** The home's files, where `before` runs before each write of `file` and may
 * hold it or fail it. */
const filesWith = (before: BeforeWrite, file = "devices.json") =>
  Layer.effect(
    HomeFiles,
    Effect.map(HomeFiles, (files) =>
      HomeFiles.of({
        ...files,
        write: (path, format, value) =>
          path === file
            ? Effect.andThen(before(), files.write(path, format, value))
            : files.write(path, format, value),
      }),
    ),
  ).pipe(Layer.provide(HomeFiles.layer));
/** Each write of `devices.json` fails while `failing` says so. */
const failingWhile =
  (failing: () => boolean): BeforeWrite =>
  () =>
    failing()
      ? Effect.fail(new HomeFileWriteFailed({ report: "devices.json: the disk is full" }))
      : Effect.void;

/** Devices over `home`, as Matter starts on it, listening on `PORT`, over `tailnet`. */
const devicesOn = (
  home: string,
  before: BeforeWrite = () => Effect.void,
  tailnet: Tailscale = fakeTailscale(),
) =>
  Layer.effectDiscard(
    Devices.use((devices) => devices.listening({ address: PORT, door: PORT })),
  ).pipe(
    Layer.provideMerge(Devices.layerWith(tailnet)),
    Layer.provide(filesWith(before)),
    Layer.provide(Home.layerTest(home)),
  );

/** `body` over Devices on a home of its own, over `tailnet`. */
const onAHome = <A, E>(body: Effect.Effect<A, E, Devices>, tailnet?: Tailscale) =>
  Effect.flatMap(
    Effect.promise(() => tempFolder("devices")),
    (home) => body.pipe(Effect.provide(devicesOn(home, undefined, tailnet))),
  );

it.effect(
  "the switch's turn answers what Tailscale says after it: on, the address; off, not forwarding",
  () =>
    Effect.gen(function* () {
      const devices = yield* Devices;
      const command = `tailscale serve --bg --https=${PORT} http://127.0.0.1:${PORT}`;
      expect(yield* devices.reach).toEqual({ kind: "command", address: ORIGIN, command });
      // On, with the command that turns it off.
      const on = {
        kind: "address",
        address: ORIGIN,
        command: `tailscale serve --https=${PORT} --set-path=/ off`,
      };
      expect(yield* devices.serve(true)).toEqual(on);
      expect(yield* devices.reach).toEqual(on);
      expect(yield* devices.serve(false)).toEqual({ kind: "command", address: ORIGIN, command });
    }).pipe(onAHome),
);

it.effect("each turn is heard with the reach Tailscale says after it; a refused one is not", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const heard: string[] = [];
    yield* devices.turned((reach) => void heard.push(reach.kind));
    yield* devices.serve(true);
    yield* devices.serve(false);
    expect(heard).toEqual(["address", "command"]);
  }).pipe(Effect.scoped, onAHome),
);

it.effect("a turn Tailscale refuses is the refusal, and Serve still doesn't forward", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    expect(yield* Effect.flip(devices.serve(true))).toMatchObject({ code: "TAILSCALE_REFUSED" });
    expect(yield* devices.reach).toMatchObject({ kind: "command" });
  }).pipe((body) => onAHome(body, fakeTailscale(undefined, { refuses: true }))),
);

const tokenOf = (link: string) => new URL(link).hash.slice(1);
const pairing = (token: string): Pairing => ({
  token,
  origin: ORIGIN,
  name: "iPhone, Safari",
  code: CODE,
});
const aToken = () => randomBytes(32).toString("base64url");
const listed = Devices.use((devices) => devices.view).pipe(
  Effect.map((view) => (view.ok ? view.devices.map(({ name }) => name) : view.problem.message)),
);
const fileOf = (home: string) => Effect.promise(() => readFile(join(home, "devices.json"), "utf8"));

it.effect("a link redeems once and makes one device, let in by its token", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const link = yield* devices.link("terminal", yes);
    expect(link).toMatch(new RegExp(`^https://${NAME}:${PORT}/pair#[A-Za-z0-9_-]{43}$`));
    const { device, token } = yield* devices.redeem(pairing(tokenOf(link)));
    expect(device).toMatchObject({ name: "iPhone, Safari", origin: ORIGIN, paired: 0 });
    expect(devices.whose(token)).toEqual(device);
    expect(devices.whose(tokenOf(link))).toBeUndefined();
    expect(yield* Effect.flip(devices.redeem(pairing(tokenOf(link))))).toMatchObject({
      code: "PAIRING_LINK_REFUSED",
    });
    expect(yield* listed).toEqual(["iPhone, Safari"]);
  }).pipe(onAHome),
);

it.effect("a wrong token is refused and spends nothing", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const link = yield* devices.link("terminal", yes);
    for (const wrong of [aToken(), "not a token", `${tokenOf(link)}x`])
      expect(yield* Effect.flip(devices.redeem(pairing(wrong)))).toMatchObject({
        code: "PAIRING_LINK_REFUSED",
      });
    expect(yield* listed).toEqual([]);
    yield* devices.redeem(pairing(tokenOf(link)));
    expect(yield* listed).toEqual(["iPhone, Safari"]);
  }).pipe(onAHome),
);

it.effect("a link works for five minutes after it was made, and not after", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const late = yield* devices.link("terminal", yes);
    yield* TestClock.adjust("5 minutes");
    expect(yield* Effect.flip(devices.redeem(pairing(tokenOf(late))))).toMatchObject({
      code: "PAIRING_LINK_REFUSED",
    });
    expect(yield* listed).toEqual([]);
    const inTime = yield* devices.link("terminal", yes);
    yield* TestClock.adjust(5 * 60 * 1000 - 1);
    yield* devices.redeem(pairing(tokenOf(inTime)));
    expect(yield* listed).toEqual(["iPhone, Safari"]);
  }).pipe(onAHome),
);

it.effect("a new link voids the last", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const first = yield* devices.link("terminal", yes);
    const second = yield* devices.link("terminal", yes);
    expect(yield* Effect.flip(devices.redeem(pairing(tokenOf(first))))).toMatchObject({
      code: "PAIRING_LINK_REFUSED",
    });
    yield* devices.redeem(pairing(tokenOf(second)));
    expect(yield* listed).toEqual(["iPhone, Safari"]);
  }).pipe(onAHome),
);

it.effect("two redemptions at once make one device", () =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const token = tokenOf(yield* devices.link("terminal", yes));
    const both = yield* Effect.all(
      [devices.redeem(pairing(token)), devices.redeem(pairing(token))],
      { concurrency: "unbounded", mode: "result" },
    );
    expect(both.map((each) => each._tag).sort()).toEqual(["Failure", "Success"]);
    expect(yield* listed).toEqual(["iPhone, Safari"]);
  }).pipe(onAHome),
);

it.effect("a device whose record can't be saved isn't let in, and its link is spent", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    yield* Effect.gen(function* () {
      const devices = yield* Devices;
      const token = tokenOf(yield* devices.link("terminal", yes));
      expect(yield* Effect.flip(devices.redeem(pairing(token)))).toMatchObject({
        code: "HOME_FILE_WRITE_FAILED",
      });
      expect(yield* listed).toEqual([]);
      expect(yield* Effect.flip(devices.redeem(pairing(token)))).toMatchObject({
        code: "PAIRING_LINK_REFUSED",
      });
    }).pipe(
      Effect.provide(
        devicesOn(
          home,
          failingWhile(() => true),
        ),
      ),
    );
  }),
);

it.effect("the record keeps a token's hash, never the token, and reads back strictly", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const { link, paired } = yield* Effect.gen(function* () {
      const devices = yield* Devices;
      const link = yield* devices.link("terminal", yes);
      return { link, paired: yield* devices.redeem(pairing(tokenOf(link))) };
    }).pipe(Effect.provide(devicesOn(home)));
    const text = yield* fileOf(home);
    const hash = createHash("sha256").update(Buffer.from(paired.token, "base64url")).digest("hex");
    expect(JSON.parse(text)).toEqual({
      devices: [{ ...paired.device, tokenHash: hash }],
    });
    expect(text).not.toContain(paired.token);
    expect(text).not.toContain(tokenOf(link));
    // Windows has no modes; the person's profile keeps others out there.
    if (process.platform !== "win32")
      expect((yield* Effect.promise(() => stat(join(home, "devices.json")))).mode & 0o777).toBe(
        0o600,
      );
    // Matter starts again on the same home: the device is let in by its token.
    const again = yield* Devices.use((devices) => Effect.succeed(devices.whose(paired.token))).pipe(
      Effect.provide(devicesOn(home)),
    );
    expect(again).toEqual(paired.device);
  }),
);

it.effect("a record that can't be read lets no device in, pairs none, and is left as it is", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const token = aToken();
    const hash = createHash("sha256").update(Buffer.from(token, "base64url")).digest("hex");
    const record = {
      id: "0b6f2d1e-3c4a-4b5d-8e6f-7a8b9c0d1e2f",
      name: "iPhone, Safari",
      paired: 1,
      origin: ORIGIN,
      tokenHash: hash,
    };
    // A key its format doesn't name: a newer Matter's, or a hand's.
    const written = JSON.stringify({ devices: [{ ...record, scopes: ["all"] }] });
    yield* Effect.promise(() => writeFile(join(home, "devices.json"), written));
    yield* Effect.gen(function* () {
      const devices = yield* Devices;
      expect(devices.whose(token)).toBeUndefined();
      expect(yield* Effect.flip(devices.link("terminal", yes))).toMatchObject({
        code: "DEVICES_UNREADABLE",
      });
      expect(yield* Effect.flip(devices.redeem(pairing(aToken())))).toMatchObject({
        code: "DEVICES_UNREADABLE",
      });
      yield* devices.unpair(record.id);
      expect(yield* listed).toBe(
        "Matter can't read the list of devices you paired, so none can connect.",
      );
      // What the person can do, where Settings → Remote access says it, with no
      // path on screen; an agent is told where the file is.
      const view = yield* devices.view;
      expect(view.ok ? undefined : view.problem).toMatchObject({
        guidance:
          "Quit Matter, delete devices.json from Matter's folder, then pair your devices again.",
        agentGuidance: `devices.json, in ${home}, can only be edited or restored with Matter stopped: tell the person.`,
      });
    }).pipe(Effect.provide(devicesOn(home)));
    expect(yield* fileOf(home)).toBe(written);
  }),
);

it.effect(
  "unpairing ends the link there is: a device let out isn't let back in by one it made",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const { device } = yield* devices.redeem(
          pairing(tokenOf(yield* devices.link("terminal", yes))),
        );
        // The device, still paired, makes a link, then is unpaired.
        const kept = tokenOf(yield* devices.link("terminal", yes));
        yield* devices.unpair(device.id);
        const refused = yield* Effect.flip(devices.redeem(pairing(kept)));
        expect(refused.code).toBe("PAIRING_LINK_REFUSED");
        expect(yield* listed).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
    }),
);

it.effect("unpairing lets the device out and tells its connections' holder before the write", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    yield* Effect.gen(function* () {
      const devices = yield* Devices;
      const { device, token } = yield* devices.redeem(
        pairing(tokenOf(yield* devices.link("terminal", yes))),
      );
      // What the holder sees as it is told, in that turn.
      const told: { id: string; inMemory: boolean; onDisk: unknown }[] = [];
      yield* devices.unpaired((id) =>
        told.push({
          id,
          inMemory: devices.whose(token) !== undefined,
          onDisk: JSON.parse(readFileSync(join(home, "devices.json"), "utf8")),
        }),
      );
      yield* devices.unpair(device.id);
      expect(told).toEqual([
        {
          id: device.id,
          inMemory: false,
          onDisk: { devices: [expect.objectContaining({ id: device.id })] },
        },
      ]);
      expect(devices.whose(token)).toBeUndefined();
      expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
      expect(yield* listed).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
  }),
);

it.effect(
  "an unpairing asked from a scope that closes as its listeners are told is still saved",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const { device } = yield* devices.redeem(
          pairing(tokenOf(yield* devices.link("terminal", yes))),
        );
        // A device unpairing itself: its connection, which asked, closes as
        // the holder of its connections is told.
        const asker = yield* Deferred.make<Fiber.Fiber<void, unknown>>();
        const fork = Effect.runForkWith(yield* Effect.context<never>());
        yield* devices.unpaired(() => fork(Effect.flatMap(Deferred.await(asker), Fiber.interrupt)));
        const asking = yield* Effect.forkChild(devices.unpair(device.id));
        yield* Deferred.succeed(asker, asking);
        yield* Fiber.await(asking);
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
      // Matter's quit waits for what was begun: the file has it.
      expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
    }),
);

it.effect(
  "an unpairing that can't be saved is said: the device is out until Matter starts again",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      let failing = false;
      const { token } = yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const paired = yield* devices.redeem(
          pairing(tokenOf(yield* devices.link("terminal", yes))),
        );
        failing = true;
        const refused = yield* Effect.flip(devices.unpair(paired.device.id));
        expect(refused).toMatchObject({ code: "UNPAIR_UNSAVED" });
        expect(refused.message).toBe("Matter couldn't save that this device is unpaired.");
        expect(refused.guidance).toBe(
          "It stays out until Matter quits and is back when Matter starts again: unpair it then.",
        );
        expect(devices.whose(paired.token)).toBeUndefined();
        return paired;
      }).pipe(
        Effect.provide(
          devicesOn(
            home,
            failingWhile(() => failing),
          ),
        ),
      );
      failing = false;
      const back = yield* Devices.use((devices) => Effect.succeed(devices.whose(token))).pipe(
        Effect.provide(devicesOn(home)),
      );
      expect(back?.name).toBe("iPhone, Safari");
    }),
);

it.effect(
  "a device unpaired while another's save is writing is out at once; the saves land in order",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      let holding = false;
      const writing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      // The first write while `holding` waits for `release`, once it has begun.
      const held: BeforeWrite = () => {
        if (!holding) return Effect.void;
        holding = false;
        return Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(release));
      };
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const pair = Effect.flatMap(devices.link("terminal", yes), (link) =>
          devices.redeem(pairing(tokenOf(link))),
        );
        const first = yield* pair;
        const second = yield* pair;
        const told: string[] = [];
        const secondTold = yield* Deferred.make<void>();
        yield* devices.unpaired((id) => {
          told.push(id);
          if (id === second.device.id) Deferred.doneUnsafe(secondTold, Effect.void);
        });
        holding = true;
        const firstOut = yield* Effect.forkChild(devices.unpair(first.device.id));
        yield* Deferred.await(writing);
        const secondOut = yield* Effect.forkChild(devices.unpair(second.device.id));
        yield* Deferred.await(secondTold);
        // Out, and its holder told, while the first save still writes.
        expect(devices.whose(second.token)).toBeUndefined();
        expect(told).toEqual([first.device.id, second.device.id]);
        expect(JSON.parse(yield* fileOf(home)).devices).toHaveLength(2);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(firstOut);
        yield* Fiber.join(secondOut);
        expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home, held)));
    }),
);

/** Noon of 1 March 2026 by the computer's calendar: a day's hours ahead. */
const NOON = new Date(2026, 2, 1, 12).getTime();
const DAY = 24 * 60 * 60 * 1000;

it.effect("the day a page of a device is let in is written once that day, and again the next", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    let writes = 0;
    const counted: BeforeWrite = () =>
      Effect.sync(() => {
        writes += 1;
      });
    yield* Effect.gen(function* () {
      yield* TestClock.setTime(NOON);
      const devices = yield* Devices;
      const { device } = yield* devices.redeem(
        pairing(tokenOf(yield* devices.link("terminal", yes))),
      );
      const used = Effect.map(fileOf(home), (text) => JSON.parse(text).devices[0].used);
      const open = Effect.scoped(devices.opened(device.id));
      expect(yield* used).toBeUndefined();
      yield* open;
      expect([yield* used, writes]).toEqual([NOON, 2]);
      // Later the same day: nothing written.
      yield* TestClock.adjust("5 hours");
      yield* open;
      expect([yield* used, writes]).toEqual([NOON, 2]);
      yield* TestClock.adjust("1 day");
      yield* open;
      expect([yield* used, writes]).toEqual([NOON + 5 * 60 * 60 * 1000 + DAY, 3]);
      expect(yield* devices.view).toMatchObject({
        devices: [{ used: NOON + 5 * 60 * 60 * 1000 + DAY }],
      });
    }).pipe(Effect.scoped, Effect.provide(devicesOn(home, counted)));
  }),
);

it.effect(
  "a device unused for 400 days is refused and unpaired; a page let in starts its days again",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const token = yield* Effect.gen(function* () {
        yield* TestClock.setTime(NOON);
        const devices = yield* Devices;
        const { device, token } = yield* devices.redeem(
          pairing(tokenOf(yield* devices.link("terminal", yes))),
        );
        yield* TestClock.adjust(DAY * 399);
        expect(devices.whose(token)?.id).toBe(device.id);
        yield* Effect.scoped(devices.opened(device.id));
        yield* TestClock.adjust(DAY * 399);
        expect(devices.whose(token)?.id).toBe(device.id);
        yield* TestClock.adjust(DAY);
        expect(devices.whose(token)).toBeUndefined();
        expect(yield* listed).toEqual([]);
        expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
        return token;
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
      expect(token).toBeDefined();
    }),
);

it.effect("a device that went 400 days unused while Matter was closed is gone as it starts", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const token = aToken();
    const record = {
      id: "0b6f2d1e-3c4a-4b5d-8e6f-7a8b9c0d1e2f",
      name: "iPhone, Safari",
      paired: NOON - 500 * DAY,
      used: NOON - 400 * DAY,
      origin: ORIGIN,
      tokenHash: createHash("sha256").update(Buffer.from(token, "base64url")).digest("hex"),
    };
    yield* Effect.promise(() =>
      writeFile(join(home, "devices.json"), JSON.stringify({ devices: [record] })),
    );
    yield* TestClock.setTime(NOON);
    yield* Effect.gen(function* () {
      const devices = yield* Devices;
      expect(devices.whose(token)).toBeUndefined();
      expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
    }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
  }),
);

/** A Tailscale of the test's own that records each turn of Serve, as
 * `on address door`, forwards once on, turns as `turn` says, and says in
 * `turned` that its first turn ended, done or refused. */
const recording = (
  turn: (on: boolean) => Effect.Effect<void, TailscaleRefused> = () => Effect.void,
  name: Effect.Effect<string, TailnetFailure> = Effect.succeed(NAME),
  /** What `tailscale serve status --json` prints, whatever is turned: read
   * as Matter reads it. */
  printed?: string,
) => {
  const turns: string[] = [];
  let forwarding = false;
  const turned = Effect.runSync(Deferred.make<void>());
  const tailnet: Tailscale = {
    name,
    peers: Effect.succeed([]),
    serving: (address, door, before) => {
      if (printed === undefined)
        return Effect.succeed({
          forwards: forwarding,
          taken: false as const,
          funnel: false as const,
        });
      const read = servesMatter(printed, address, door, before);
      // What can't be read fails, as Tailscale's own read does.
      return read === undefined ? Effect.fail(new TailscaleMissing()) : Effect.succeed(read);
    },
    serve: (on, address, door) =>
      Effect.andThen(
        Effect.sync(() => turns.push(`${on ? "on" : "off"} ${address} ${door}`)),
        turn(on).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              forwarding = on;
            }),
          ),
          Effect.ensuring(Deferred.succeed(turned, undefined)),
        ),
      ),
  };
  return { tailnet, turns, turned };
};

/** Devices over `home` and `tailnet`, the door listening at 5000 for
 * `PORT`, with the switch `on`, having been reached where `left` says
 * before this start, and Matter's forward for its scope. */
const forwardOn = (
  home: string,
  tailnet: Tailscale,
  on: boolean,
  left?: LeftPorts,
  files: typeof HomeFiles.layer = HomeFiles.layer,
) =>
  Layer.effectDiscard(
    Devices.use((devices) =>
      Effect.andThen(
        devices.listening({ address: PORT, door: 5000, ...(on ? { forward: true } : {}) }, left),
        devices.forward,
      ),
    ),
  ).pipe(
    Layer.provideMerge(Devices.layerWith(tailnet)),
    Layer.provide(files),
    Layer.provide(Home.layerTest(home)),
  );

it.effect(
  "with the switch on, the forward turns on as Matter starts, to this start's door, and off as it quits",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const { tailnet, turns, turned } = recording();
      yield* Effect.gen(function* () {
        yield* Deferred.await(turned);
        expect(turns).toEqual([`on ${PORT} 5000`]);
        expect(yield* Devices.use((devices) => devices.reach)).toMatchObject({ kind: "address" });
      }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

/** What `tailscale serve status --json` prints with `sites`, each port's
 * root sent to a port of this computer's. */
const servedTo = (sites: Readonly<Record<number, number>>) =>
  JSON.stringify({
    Web: Object.fromEntries(
      Object.entries(sites).map(([port, to]) => [
        `${NAME}:${port}`,
        { Handlers: { "/": { Proxy: `http://127.0.0.1:${to}` } } },
      ]),
    ),
  });

/** A listener of the test's on a loopback port, of `host`'s, answering
 * each request with `headers`, closed with the scope; or, with none, a port
 * nothing listens on. */
const holding = (headers?: Record<string, string>, host = "127.0.0.1") =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ port: number; close: () => Promise<void> }>((ready) => {
          const server = createHttpServer((_request, response) =>
            response.writeHead(200, headers).end(),
          );
          server.listen(0, host, () => {
            const { port } = server.address() as AddressInfo;
            const close = () => new Promise<void>((done) => server.close(() => done()));
            if (headers) return ready({ port, close });
            // Taken back at once: nothing listens there.
            void close().then(() => ready({ port, close: async () => {} }));
          });
        }),
    ),
    ({ close }) => Effect.promise(close),
  );

it.effect(
  "where Serve sends the address to another Matter, nothing of it is turned: not at the start, not by the switch either way, not at the quit; the page says so",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const other = yield* holding({ "matter-pair": "1" });
      const { tailnet, turns } = recording(undefined, undefined, servedTo({ [PORT]: other.port }));
      const kept = Effect.promise(async () =>
        JSON.parse(await readFile(join(home, "door.json"), "utf8").catch(() => "{}")),
      );
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        expect(yield* devices.reach).toEqual({ kind: "taken" });
        expect(yield* devices.serve(true)).toEqual({ kind: "taken" });
        // Refused, the switch reads off: no later start takes it either.
        expect((yield* kept).forward).toBeUndefined();
        expect(yield* devices.serve(false)).toEqual({ kind: "taken" });
        expect(
          (yield* Effect.flip(devices.link("terminal", () => Effect.succeed(true)))).code,
        ).toBe("TAILSCALE_TAKEN");
      }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "where another program answers at the address's port, the page gives the command that frees it; where nothing answers, the forward is nobody's and the start replaces it",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const program = yield* holding({});
      const held = recording(undefined, undefined, servedTo({ [PORT]: program.port }));
      yield* Effect.gen(function* () {
        expect(yield* Devices.use((devices) => devices.reach)).toEqual({
          kind: "taken",
          command: `tailscale serve --https=${PORT} --set-path=/ off`,
        });
      }).pipe(Effect.provide(forwardOn(home, held.tailnet, true)));
      expect(held.turns).toEqual([]);

      // Left by a Matter that is gone (a crash, a lost door.json): replaced.
      const gone = yield* holding();
      const stale = recording(undefined, undefined, servedTo({ [PORT]: gone.port }));
      const staleOn = turnsOn(stale.tailnet);
      yield* staleOn.on.pipe(Effect.provide(forwardOn(home, staleOn.watched, true)));
      expect(stale.turns.slice(0, 1)).toEqual([`on ${PORT} 5000`]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a forward written to localhost is held by a program on either loopback address: one on ::1 alone is the program's, never turned",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const program = yield* holding({}, "::1");
      const printed = JSON.stringify({
        Web: {
          [`${NAME}:${PORT}`]: { Handlers: { "/": { Proxy: `http://localhost:${program.port}` } } },
        },
      });
      const { tailnet, turns } = recording(undefined, undefined, printed);
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        expect(yield* devices.reach).toEqual({
          kind: "taken",
          command: `tailscale serve --https=${PORT} --set-path=/ off`,
        });
        expect(yield* devices.serve(true)).toMatchObject({ kind: "taken" });
      }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a Serve set-up Matter can't read, or whose root at the address isn't a forward here, is never turned: not at the start, not by the switch, not at the quit; the page says it couldn't be read",
  () =>
    Effect.gen(function* () {
      for (const printed of [
        "not json",
        JSON.stringify({ Web: { [`${NAME}:${PORT}`]: { Handlers: { "/": { Path: "/srv" } } } } }),
      ]) {
        const home = yield* Effect.promise(() => tempFolder("devices"));
        const { tailnet, turns } = recording(undefined, undefined, printed);
        yield* Effect.gen(function* () {
          const devices = yield* Devices;
          expect(yield* devices.reach).toEqual({ kind: "unknown" });
          expect(yield* devices.serve(true)).toEqual({ kind: "unknown" });
          expect(yield* devices.serve(false)).toEqual({ kind: "unknown" });
        }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
        expect(turns, printed).toEqual([]);
      }
    }),
);

it.effect(
  "a root someone put at the address while Matter ran isn't Matter's to remove at the quit",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const { tailnet, turns, turned } = recording();
      let replaced = false;
      const watched: Tailscale = {
        ...tailnet,
        serving: (address, door, before) =>
          replaced
            ? Effect.succeed({ forwards: false, taken: { port: 6000 }, funnel: false as const })
            : tailnet.serving(address, door, before),
      };
      yield* Effect.gen(function* () {
        yield* Deferred.await(turned);
        replaced = true;
      }).pipe(Effect.provide(forwardOn(home, watched, true)));
      expect(turns).toEqual([`on ${PORT} 5000`]);
    }),
);

/** `tailnet`, saying in `on` once a turn on of Serve has ended. */
const turnsOn = (tailnet: Tailscale) => {
  const on = Effect.runSync(Deferred.make<void>());
  const watched: Tailscale = {
    ...tailnet,
    serve: (turnOn, address, door) =>
      tailnet
        .serve(turnOn, address, door)
        .pipe(Effect.ensuring(turnOn ? Deferred.succeed(on, undefined) : Effect.void)),
  };
  return { watched, on: Deferred.await(on) };
};

it.effect("a stale forward to this home's own old door is replaced at the start", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const stale = recording(undefined, undefined, servedTo({ [PORT]: 4999 }));
    const staleOn = turnsOn(stale.tailnet);
    yield* staleOn.on.pipe(Effect.provide(forwardOn(home, staleOn.watched, true, { door: 4999 })));
    expect(stale.turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
  }),
);

it.effect("with the switch off, Matter turns nothing as it starts or quits", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const { tailnet, turns } = recording();
    yield* Devices.use((devices) => devices.reach).pipe(
      Effect.provide(forwardOn(home, tailnet, false)),
    );
    expect(turns).toEqual([]);
  }),
);

it.effect(
  "the switch is kept in door.json: off turns the forward off at once and keeps it off",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const kept = Effect.map(
        Effect.promise(() => readFile(join(home, "door.json"), "utf8")),
        (text) => JSON.parse(text),
      );
      const { tailnet, turns, turned } = recording();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.serve(true);
        expect(yield* kept).toEqual({ door: 5000, forward: true });
        yield* devices.serve(false);
        expect(yield* kept).toEqual({ door: 5000 });
      }).pipe(Effect.provide(forwardOn(home, tailnet, false)));
      // Turned off by the switch: the quit leaves it off.
      expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
      expect(Deferred.isDoneUnsafe(turned)).toBe(true);
    }),
);

it.effect(
  "a Tailscale that doesn't answer holds neither the start nor, past three seconds, the quit",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const onAsked = yield* Deferred.make<void>();
      const offAsked = yield* Deferred.make<void>();
      // Neither turn ever ends; each says it was asked.
      const { tailnet, turns } = recording((on) =>
        Effect.andThen(Deferred.succeed(on ? onAsked : offAsked, undefined), Effect.never),
      );
      const quit = yield* Effect.forkChild(
        // Built and answering, with the start's turn waiting on Tailscale.
        Devices.use((devices) =>
          Effect.andThen(Deferred.await(onAsked), Effect.succeed(devices.address())),
        ).pipe(Effect.provide(forwardOn(home, tailnet, true))),
      );
      yield* Deferred.await(offAsked);
      yield* TestClock.adjust("3 seconds");
      expect(yield* Fiber.join(quit)).toBe(PORT);
      expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

it.effect(
  "a forward Tailscale refuses as Matter starts shows as the switch's refusal, until the next turn",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      let refusing = true;
      const { tailnet, turned } = recording(() =>
        refusing ? Effect.fail(new TailscaleRefused()) : Effect.void,
      );
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        // The start's turn ended, and what it found was kept in the same run.
        yield* Deferred.await(turned);
        const command = `tailscale serve --bg --https=${PORT} http://127.0.0.1:5000`;
        expect(yield* devices.reach).toEqual({
          kind: "command",
          address: `https://${NAME}:${PORT}`,
          command,
          refused: true,
        });
        // The switch reads off, so it is kept off: no later start opens
        // Matter behind it.
        yield* Effect.promise(() =>
          vi.waitFor(async () =>
            expect(JSON.parse(await readFile(join(home, "door.json"), "utf8"))).toEqual({
              door: 5000,
            }),
          ),
        );
        refusing = false;
        expect(yield* devices.serve(true)).toMatchObject({ kind: "address" });
      }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
    }),
);

/** A Tailscale that isn't there until `ready`, whose Serve is `recording`'s:
 * how often its name was read, and each turn of Serve as it was asked. */
const comesBack = (...how: Parameters<typeof recording>) => {
  const recorded = recording(...how);
  const seen = { ready: false, reads: 0 };
  const tailnet: Tailscale = {
    ...recorded.tailnet,
    name: Effect.suspend(() => {
      seen.reads++;
      return seen.ready ? recorded.tailnet.name : Effect.fail(new TailscaleMissing());
    }),
  };
  return { ...recorded, tailnet, seen };
};

/** Longer than the first wait for Tailscale can be: its gap doubled, jittered. */
const FIRST_WAIT = "30 seconds";

it.effect(
  "with the switch on and Tailscale not ready as Matter starts, the forward is set once it is, on a pace that grows and ends there, and goes as Matter quits",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const { tailnet, turns, turned, seen } = comesBack();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        yield* TestClock.adjust("1 minute");
        // Tried, never as fast as it can: the page says Tailscale's step meanwhile.
        expect(seen.reads).toBeGreaterThan(1);
        expect(seen.reads).toBeLessThan(6);
        expect(yield* devices.reach).toEqual({ kind: "step", step: "install" });
        expect(turns).toEqual([]);
        const told = yield* Deferred.make<string>();
        yield* devices.turned(({ kind }) => Deferred.doneUnsafe(told, Effect.succeed(kind)));
        seen.ready = true;
        yield* TestClock.adjust("5 minutes");
        yield* Deferred.await(turned);
        // A page open now hears it.
        expect(yield* Deferred.await(told)).toBe("address");
        const { reads } = seen;
        yield* TestClock.adjust("1 day");
        expect(seen.reads).toBe(reads);
      }).pipe(Effect.scoped, Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

it.effect(
  "what reads Tailscale or hears it answer has the forward that waits for it set at once, never two tries at a time",
  () =>
    Effect.gen(function* () {
      // Connections reads Tailscale as its window comes to the front.
      const read = comesBack();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        read.seen.ready = true;
        yield* devices.reach;
        yield* Deferred.await(read.turned);
      }).pipe(
        Effect.provide(
          forwardOn(yield* Effect.promise(() => tempFolder("devices")), read.tailnet, true),
        ),
      );
      expect(read.turns[0]).toBe(`on ${PORT} 5000`);

      // Another computer answers over Tailscale, more than once while a try runs.
      const answered = comesBack();
      const trying = yield* Deferred.make<void>();
      const goOn = yield* Deferred.make<void>();
      let [running, most] = [0, 0];
      const held: Tailscale = {
        ...answered.tailnet,
        serving: (address, door, before) =>
          Effect.gen(function* () {
            most = Math.max(most, ++running);
            yield* Deferred.succeed(trying, undefined);
            yield* Deferred.await(goOn);
            return yield* answered.tailnet.serving(address, door, before);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                running--;
              }),
            ),
          ),
      };
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        answered.seen.ready = true;
        yield* devices.tailscaleAnswered;
        yield* Deferred.await(trying);
        yield* devices.tailscaleAnswered;
        yield* TestClock.adjust("1 hour");
        yield* devices.tailscaleAnswered;
        yield* Deferred.succeed(goOn, undefined);
        yield* Deferred.await(answered.turned);
      }).pipe(
        Effect.provide(forwardOn(yield* Effect.promise(() => tempFolder("devices")), held, true)),
      );
      expect(most).toBe(1);
      expect(answered.turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

it.effect(
  "the switch turned off ends the wait for Tailscale, a try under way with it: nothing is turned on after",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const waits = comesBack();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        yield* devices.serve(false);
        waits.seen.ready = true;
        yield* devices.tailscaleAnswered;
        yield* TestClock.adjust("1 day");
      }).pipe(Effect.provide(forwardOn(home, waits.tailnet, true)));
      expect(waits.turns).toEqual([`off ${PORT} 5000`]);

      // Off while a later try asks Tailscale to turn it on, which never answers.
      const asked = yield* Deferred.make<void>();
      const during = comesBack((on) =>
        on ? Effect.andThen(Deferred.succeed(asked, undefined), Effect.never) : Effect.void,
      );
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        during.seen.ready = true;
        yield* TestClock.adjust(FIRST_WAIT);
        yield* Deferred.await(asked);
        expect(yield* devices.serve(false)).toMatchObject({ kind: "command" });
        yield* TestClock.adjust("1 day");
      }).pipe(Effect.provide(forwardOn(home, during.tailnet, true)));
      expect(during.turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

it.effect(
  "a forward Tailscale refuses once it is ready reads as one refused at the start, is kept off and isn't asked for again",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const { tailnet, turns, turned, seen } = comesBack(() => Effect.fail(new TailscaleRefused()));
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        const told = yield* Deferred.make<void>();
        yield* devices.turned(() => Deferred.doneUnsafe(told, Effect.void));
        seen.ready = true;
        yield* TestClock.adjust(FIRST_WAIT);
        yield* Deferred.await(turned);
        yield* Deferred.await(told);
        expect(yield* devices.reach).toMatchObject({ kind: "command", refused: true });
        expect(devices.open()).toBe(false);
        expect(
          JSON.parse(yield* Effect.promise(() => readFile(join(home, "door.json"), "utf8"))),
        ).toEqual({ door: 5000 });
        yield* TestClock.adjust("1 day");
      }).pipe(Effect.scoped, Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([`on ${PORT} 5000`]);
    }),
);

it.effect(
  "once Tailscale is ready, a root someone else put at the address is left as it is, and isn't tried again",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const other = yield* holding({ "matter-pair": "1" });
      const { tailnet, turns, seen } = comesBack(
        undefined,
        undefined,
        servedTo({ [PORT]: other.port }),
      );
      const told = yield* Deferred.make<string>();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.turned((reach) => Deferred.doneUnsafe(told, Effect.succeed(reach.kind)));
        yield* TestClock.adjust("1 second");
        seen.ready = true;
        yield* TestClock.adjust(FIRST_WAIT);
        expect(yield* Deferred.await(told)).toBe("taken");
        const { reads } = seen;
        yield* TestClock.adjust("1 day");
        expect(seen.reads).toBe(reads);
      }).pipe(Effect.scoped, Effect.provide(forwardOn(home, tailnet, true)));
      expect(turns).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a press of the switch cut off before it is kept, as its page reloads, leaves the forward waiting for Tailscale",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const waits = comesBack();
      const reading = yield* Deferred.make<void>();
      let held = true;
      const tailnet: Tailscale = {
        ...waits.tailnet,
        serving: (address, door, before) =>
          held
            ? Effect.andThen(Deferred.succeed(reading, undefined), Effect.never)
            : waits.tailnet.serving(address, door, before),
      };
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        const press = yield* Effect.forkChild(devices.serve(false));
        yield* Deferred.await(reading);
        yield* Fiber.interrupt(press);
        expect(devices.open()).toBe(true);
        held = false;
        waits.seen.ready = true;
        yield* TestClock.adjust(FIRST_WAIT);
        expect(waits.turns).toEqual([`on ${PORT} 5000`]);
      }).pipe(Effect.provide(forwardOn(home, tailnet, true)));
    }),
);

it.effect(
  "a press of the switch cut off as it is kept is finished all the same: off ends every device's connection and the forward, on sets the forward",
  () =>
    Effect.gen(function* () {
      for (const on of [false, true]) {
        const home = yield* Effect.promise(() => tempFolder("devices"));
        const { tailnet, turns } = recording();
        const writing = yield* Deferred.make<void>();
        const goOn = yield* Deferred.make<void>();
        const files = filesWith(
          () => Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(goOn)),
          "door.json",
        );
        const ended: string[] = [];
        const told = yield* Deferred.make<string>();
        yield* Effect.gen(function* () {
          const devices = yield* Devices;
          yield* devices.off(() => void ended.push("every device"));
          yield* devices.turned(({ kind }) => Deferred.doneUnsafe(told, Effect.succeed(kind)));
          const press = yield* Effect.forkChild(devices.serve(on));
          yield* Deferred.await(writing);
          // Its page goes as the switch is written.
          const gone = yield* Effect.forkChild(Fiber.interrupt(press));
          yield* Effect.yieldNow;
          yield* Deferred.succeed(goOn, undefined);
          yield* Fiber.join(gone);
          expect(ended).toEqual(on ? [] : ["every device"]);
          expect(devices.open()).toBe(on);
          // The other pages hear it too.
          expect(yield* Deferred.await(told)).toBe(on ? "address" : "command");
          expect(turns).toEqual([`${on ? "on" : "off"} ${PORT} 5000`]);
        }).pipe(Effect.scoped, Effect.provide(forwardOn(home, tailnet, false, undefined, files)));
      }
    }),
);

it.effect(
  "off ends every device's connection at once and turns the forward off after a turn on that is under way, whose page is gone",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const asked = yield* Deferred.make<void>();
      const goOn = yield* Deferred.make<void>();
      const { tailnet, turns } = recording((on) =>
        on ? Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(goOn)) : Effect.void,
      );
      const ended: string[] = [];
      const off = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.off(() => {
          ended.push("every device");
          Deferred.doneUnsafe(off, Effect.void);
        });
        const on = yield* Effect.forkChild(devices.serve(true));
        yield* Deferred.await(asked);
        yield* Fiber.interrupt(on);
        const press = yield* Effect.forkChild(devices.serve(false));
        yield* Deferred.await(off);
        yield* TestClock.adjust("1 second");
        expect(turns).toEqual([`on ${PORT} 5000`]);
        yield* Deferred.succeed(goOn, undefined);
        expect(yield* Fiber.join(press)).toMatchObject({ kind: "command" });
        expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
      }).pipe(Effect.scoped, Effect.provide(forwardOn(home, tailnet, false)));
      expect(turns).toEqual([`on ${PORT} 5000`, `off ${PORT} 5000`]);
    }),
);

it.effect(
  "presses of the switch go in the order they came, however long each one's check of Serve takes; one whose page goes lets the next on",
  () =>
    Effect.gen(function* () {
      for (const leaves of [false, true]) {
        const home = yield* Effect.promise(() => tempFolder("devices"));
        const { tailnet, turns } = recording();
        const checking = yield* Deferred.make<void>();
        const goOn = yield* Deferred.make<void>();
        let checks = 0;
        // The first press's check is held; every later one answers at once.
        const slow: Tailscale = {
          ...tailnet,
          serving: (address, door, before) =>
            checks++ === 0
              ? Effect.andThen(
                  Effect.andThen(Deferred.succeed(checking, undefined), Deferred.await(goOn)),
                  tailnet.serving(address, door, before),
                )
              : tailnet.serving(address, door, before),
        };
        const said: string[] = [];
        yield* Effect.gen(function* () {
          const devices = yield* Devices;
          yield* devices.off(() => void said.push("every device out"));
          const on = yield* Effect.forkChild(devices.serve(true));
          yield* Deferred.await(checking);
          const off = yield* Effect.forkChild(devices.serve(false));
          yield* TestClock.adjust("1 second");
          if (leaves) yield* Fiber.interrupt(on);
          else {
            yield* Deferred.succeed(goOn, undefined);
            yield* Fiber.join(on);
          }
          expect(yield* Fiber.join(off)).toMatchObject({ kind: "command" });
          expect(devices.open()).toBe(false);
          expect(said).toEqual(["every device out"]);
          expect(JSON.parse(readFileSync(join(home, "door.json"), "utf8"))).toEqual({
            door: 5000,
          });
          expect(turns).toEqual(
            leaves ? [`off ${PORT} 5000`] : [`on ${PORT} 5000`, `off ${PORT} 5000`],
          );
        }).pipe(Effect.scoped, Effect.provide(forwardOn(home, slow, false)));
      }
    }),
);

it.effect(
  "Matter quit while the switch's turn is under way ends that turn, then turns the forward off",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const asked = yield* Deferred.make<void>();
      const { tailnet, turns } = recording((on) =>
        on
          ? Effect.andThen(Deferred.succeed(asked, undefined), Effect.never).pipe(
              Effect.onInterrupt(() => Effect.sync(() => void turns.push("on cut off"))),
            )
          : Effect.void,
      );
      yield* Effect.gen(function* () {
        const press = yield* Effect.forkChild((yield* Devices).serve(true));
        yield* Deferred.await(asked);
        yield* Fiber.interrupt(press);
      }).pipe(Effect.provide(forwardOn(home, tailnet, false)));
      expect(turns).toEqual([`on ${PORT} 5000`, "on cut off", `off ${PORT} 5000`]);
    }),
);

it.effect("Matter quit while its forward waits for Tailscale turns nothing, then or later", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("devices"));
    const { tailnet, turns, seen } = comesBack();
    yield* TestClock.adjust("1 second").pipe(Effect.provide(forwardOn(home, tailnet, true)));
    seen.ready = true;
    const { reads } = seen;
    yield* TestClock.adjust("1 day");
    expect(seen.reads).toBe(reads);
    expect(turns).toEqual([]);
  }),
);

it.effect(
  "with Funnel on for Matter's address, the reach is a failure with the command that ends it, and no link is made",
  () =>
    Effect.gen(function* () {
      const devices = yield* Devices;
      expect(yield* devices.reach).toEqual({
        kind: "funnel",
        address: ORIGIN,
        command: `tailscale funnel --https=${PORT} off`,
      });
      const refused = yield* Effect.flip(devices.link("terminal", yes));
      expect(refused).toMatchObject({
        code: "TAILSCALE_FUNNEL_ON",
        message: "Matter's address is open to the internet through Tailscale Funnel.",
      });
    }).pipe((body) => onAHome(body, fakeTailscale(undefined, { funnel: true }))),
);

it.effect(
  "a device takes the name the person gives it, trimmed and kept, and an empty one is refused",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      const id = yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const { device } = yield* devices.redeem(
          pairing(tokenOf(yield* devices.link("terminal", yes))),
        );
        const heard: string[] = [];
        yield* devices.heard((view) => {
          if (view.ok) heard.push(view.devices.map(({ name }) => name).join());
        });
        yield* devices.rename(device.id, "  Ada's phone  ");
        expect(heard).toEqual(["Ada's phone"]);
        // The same name again writes and tells nothing.
        yield* devices.rename(device.id, "Ada's phone");
        expect(heard).toEqual(["Ada's phone"]);
        expect(yield* Effect.flip(devices.rename(device.id, "   "))).toMatchObject({
          code: "DEVICE_NAME_EMPTY",
        });
        // One line a person sees whole: a break or a control character is refused.
        for (const broken of ["Ada's\nphone", "Ada's\u2028phone", "Ada\u0007"])
          expect(yield* Effect.flip(devices.rename(device.id, broken))).toMatchObject({
            code: "DEVICE_NAME_NOT_ONE_LINE",
          });
        expect(heard).toEqual(["Ada's phone"]);
        // As long as a computer's name, at most.
        yield* devices.rename(device.id, "x".repeat(100));
        expect(yield* listed).toEqual(["x".repeat(64)]);
        yield* devices.rename(device.id, "Ada's phone");
        return device.id;
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
      expect(JSON.parse(yield* fileOf(home)).devices).toEqual([
        expect.objectContaining({ id, name: "Ada's phone" }),
      ]);
    }),
);

it.effect(
  "unpairing all others lets out the devices named that are still paired, never the one asking, at once and in one write; one paired since stays",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      let writes = 0;
      const counted: BeforeWrite = () =>
        Effect.sync(() => {
          writes += 1;
        });
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const pair = (name: string) =>
          Effect.flatMap(devices.link("terminal", yes), (link) =>
            devices.redeem({ ...pairing(tokenOf(link)), name }),
          );
        const asking = yield* pair("iPhone, Safari");
        const others = [yield* pair("Mac, Firefox"), yield* pair("Android, Chrome")];
        // What the person saw: every device, the asking one too.
        const seen = [asking, ...others].map(({ device }) => device.id);
        // Paired after the ask was drawn, and unknown to it.
        const since = yield* pair("Pixel, Chrome");
        const told: string[] = [];
        yield* devices.unpaired((id) => told.push(id));
        writes = 0;
        expect(yield* devices.unpairOthers(asking.device.id, seen)).toBe(2);
        expect(told).toEqual(others.map(({ device }) => device.id));
        expect(writes).toBe(1);
        expect(others.map(({ token }) => devices.whose(token))).toEqual([undefined, undefined]);
        expect(devices.whose(asking.token)?.id).toBe(asking.device.id);
        expect(yield* listed).toEqual(["iPhone, Safari", "Pixel, Chrome"]);
        // Those named are gone already: nothing goes, nothing is written.
        expect(yield* devices.unpairOthers(asking.device.id, seen)).toBe(0);
        expect(writes).toBe(1);
        // From Matter's window none is kept.
        expect(yield* devices.unpairOthers(undefined, [asking.device.id, since.device.id])).toBe(2);
        expect(yield* listed).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home, counted)));
      expect(JSON.parse(yield* fileOf(home))).toEqual({ devices: [] });
    }),
);

it.effect(
  "a device keeps the address it last came from: as it pairs, then each page from another, and a file from before opens without one",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("devices"));
      let writes = 0;
      const counted: BeforeWrite = () =>
        Effect.sync(() => {
          writes += 1;
        });
      const fromOnDisk = Effect.map(fileOf(home), (text) => JSON.parse(text).devices[0].from);
      const id = yield* Effect.gen(function* () {
        yield* TestClock.setTime(NOON);
        const devices = yield* Devices;
        const { device } = yield* devices.redeem({
          ...pairing(tokenOf(yield* devices.link("terminal", yes))),
          from: "100.64.0.7",
        });
        expect(device.from).toBe("100.64.0.7");
        const open = (from?: string) => Effect.scoped(devices.opened(device.id, from));
        yield* open("100.64.0.7");
        expect(writes).toBe(2);
        // The same day from the same address: nothing written; from another, it is.
        yield* open("100.64.0.7");
        expect(writes).toBe(2);
        yield* open("fd7a:115c:a1e0::9");
        expect([yield* fromOnDisk, writes]).toEqual(["fd7a:115c:a1e0::9", 3]);
        // The day's first time stays that day's.
        expect(JSON.parse(yield* fileOf(home)).devices[0].used).toBe(NOON);
        // A page nothing said an address for keeps the one kept.
        yield* TestClock.adjust("1 day");
        yield* open();
        expect([yield* fromOnDisk, writes]).toEqual(["fd7a:115c:a1e0::9", 4]);
        expect(yield* devices.view).toMatchObject({ devices: [{ from: "fd7a:115c:a1e0::9" }] });
        return device.id;
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home, counted)));
      // A file written before Matter kept addresses: it opens, and the first page writes one.
      const before = JSON.parse(yield* fileOf(home));
      const { from: _from, ...older } = before.devices[0];
      yield* Effect.promise(() =>
        writeFile(join(home, "devices.json"), JSON.stringify({ devices: [older] })),
      );
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        const view = yield* devices.view;
        expect(view.ok && view.devices.map((each) => [each.id, each.from])).toEqual([
          [id, undefined],
        ]);
        yield* Effect.scoped(devices.opened(id, "100.64.0.8"));
        expect(yield* fromOnDisk).toBe("100.64.0.8");
      }).pipe(Effect.scoped, Effect.provide(devicesOn(home)));
    }),
);

it.effect(
  "a manual Serve forward to this door survives startup without re-running serve, and reach reconciles it open",
  () =>
    Effect.gen(function* () {
      // Startup: Serve already forwards our door (e.g. Linux manual `sudo tailscale serve --bg`):
      // tryForward does not call tailscale serve (which would be refused) and quit leaves it alone.
      const startHomeDir = yield* Effect.promise(() => tempFolder("devices"));
      const existing = recording(
        () => Effect.fail(new TailscaleRefused()),
        undefined,
        servedTo({ [PORT]: 5000 }),
      );
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* TestClock.adjust("1 second");
        expect(devices.open()).toBe(true);
        expect(yield* devices.reach).toMatchObject({ kind: "address" });
      }).pipe(Effect.scoped, Effect.provide(forwardOn(startHomeDir, existing.tailnet, true)));
      expect(existing.turns).toEqual([]);

      // Runtime: serve(true) is refused -> rolls back open() & door.json; once the user enables
      // Serve manually, reach opens the door to match.
      const manualHome = yield* Effect.promise(() => tempFolder("devices"));
      let manualOn = false;
      const manual = recording(() => Effect.fail(new TailscaleRefused()));
      const tailnet: Tailscale = {
        ...manual.tailnet,
        serving: (address, door, before) =>
          manualOn
            ? Effect.succeed({ forwards: true, taken: false, funnel: false })
            : manual.tailnet.serving(address, door, before),
      };
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        expect(yield* Effect.flip(devices.serve(true))).toMatchObject({
          code: "TAILSCALE_REFUSED",
        });
        expect(devices.open()).toBe(false);
        expect(
          JSON.parse(yield* Effect.promise(() => readFile(join(manualHome, "door.json"), "utf8"))),
        ).toEqual({ door: 5000 });
        manualOn = true;
        expect(yield* devices.reach).toMatchObject({ kind: "address" });
        expect(devices.open()).toBe(true);
        // Persisted in door.json so restarts keep the door open for manual forwards.
        expect(
          JSON.parse(yield* Effect.promise(() => readFile(join(manualHome, "door.json"), "utf8"))),
        ).toEqual({ door: 5000, forward: true });
        // Turning Off when Serve refuses teardown closes access and stays closed across restart.
        expect(yield* Effect.flip(devices.serve(false))).toMatchObject({
          code: "TAILSCALE_REFUSED",
        });
        expect(devices.open()).toBe(false);
        expect(
          JSON.parse(yield* Effect.promise(() => readFile(join(manualHome, "door.json"), "utf8"))),
        ).toEqual({ door: 5000 });
      }).pipe(Effect.scoped, Effect.provide(forwardOn(manualHome, tailnet, false)));

      // Relaunch after Off: Serve still forwards, but reading reach does not silently reopen access.
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        expect(devices.open()).toBe(false);
        expect(yield* devices.reach).toMatchObject({ kind: "address" });
        expect(devices.open()).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(forwardOn(manualHome, tailnet, false)));
    }),
);
