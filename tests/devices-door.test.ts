import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { PAIR_HEADER } from "../src/contract/computer-paths.ts";
import type { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { Devices, type LinkEnd } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { pairLinkOpened, pairPosted } from "../src/door/pair-page.ts";
import { deviceAdmitted, sessionCookieName, ticketAdmitted } from "../src/door/session.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { startHome } from "../src/home/home-format.ts";
import { PAIRING_LINK_MS } from "../src/sdk/devices.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { onAKnockCard } from "../src/server/devices-handlers.ts";
import { type Handled, registerDoorHandlers } from "../src/server/door-handlers.ts";
import { owners } from "./main-owners.ts";
import { aCard, answered, CODE, yes } from "./pairing-fixture.ts";
import { NAME, RUNNING, served, tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

/** A redemption that waits on the card, answered `decision`. */
const redeemedAt = <A, E, R>(
  redemption: Effect.Effect<A, E, R>,
  decision: "confirmed" | "cancelled" = "confirmed",
) =>
  Effect.gen(function* () {
    const waiting = yield* Effect.forkChild(redemption);
    yield* answered(decision);
    return yield* Fiber.join(waiting);
  });

/** A home of Matter's whose `tailscale` prints `status` and `serve`. */
async function homeWithTailscale(answers: { status?: string; serve?: string } = {}) {
  const home = await tempFolder("devices-door");
  startHome(home);
  await tailscaleIn(home, answers);
  return home;
}

const PORT = ADDRESS_PORT;
const ORIGIN = `https://${NAME}:${PORT}`;

/** The door's handlers on the owners of `home`, listening at `PORT`, with
 * Matter's window's connection and `body`. */
const onDoor = <A>(
  home: string,
  body: (parts: {
    door: ReturnType<typeof makeDoor<Handled>>;
    page: Connection["Service"];
  }) => Effect.Effect<A, unknown, Handled | ConfirmationAnswers | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const { layer } = yield* Effect.promise(() => owners(home));
    return yield* Effect.gen(function* () {
      const connections = yield* Connections;
      const page = yield* connections.open("window", testSides().sides);
      const door = makeDoor<Handled>(() => {});
      yield* registerDoorHandlers(door);
      yield* (yield* Devices).listening({ address: PORT, door: PORT });
      return yield* body({ door, page });
    }).pipe(Effect.provide(layer));
  });

it.effect.skipIf(process.platform === "win32")(
  "a page asks the devices as Settings opens, every page hears each change, and the desk can't ask",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const connections = yield* Connections;
        const devices = yield* Devices;
        const window = testSides();
        const other = testSides();
        const page = yield* connections.open("window", window.sides);
        yield* connections.open({ device: "a-device" }, other.sides);
        // A desk that answers what the server asks of it with nothing.
        const desk = yield* connections.open("desk", {
          ...testSides().sides,
          ask: () => Effect.void,
        });
        const door = makeDoor<Handled>(() => {});
        yield* registerDoorHandlers(door);
        yield* devices.listening({ address: PORT, door: PORT });
        const heard = (path: string) => [heardOn(window.heard, path), heardOn(other.heard, path)];

        // Not in the first frame: only Settings → Remote access needs it.
        expect(yield* door.snapshot(page)).not.toHaveProperty(["matter.devices.snapshot"]);
        const link = yield* door.dispatch(page, "matter.devices.link", []);
        expect(link).toMatchObject({ ok: true });
        const url = new URL((link as { value: string }).value);
        expect(url.origin).toBe(ORIGIN);
        const { device, token } = yield* redeemedAt(
          devices.redeem({
            token: url.hash.slice(1),
            origin: url.origin,
            name: "iPhone, Safari",
            code: CODE,
          }),
        );
        const one = {
          ok: true,
          devices: [{ id: device.id, name: device.name, paired: device.paired, connected: false }],
        };
        // Connected before the device paired, the page asks now and has it.
        expect(yield* door.dispatch(page, "matter.devices.snapshot", [])).toEqual({
          ok: true,
          value: one,
        });
        expect(heard("matter.devices.onChange")).toEqual([[[one]], [[one]]]);
        expect(heard("matter.devices.onPaired")).toEqual([
          [["iPhone, Safari"]],
          [["iPhone, Safari"]],
        ]);

        for (const [path, args] of [
          ["matter.devices.snapshot", []],
          ["matter.devices.reach", []],
          ["matter.devices.link", []],
          ["matter.devices.serve", [true]],
          ["matter.devices.unpair", [device.id]],
        ] as const)
          expect(yield* door.dispatch(desk, path, args)).toMatchObject({
            ok: false,
            failure: { code: "NOT_ALLOWED" },
          });
        expect(devices.whose(token)).toEqual(device);
        expect(yield* door.dispatch(page, "matter.devices.unpair", [device.id])).toEqual({
          ok: true,
          value: undefined,
        });
        const none = { ok: true, devices: [] };
        expect(heard("matter.devices.onChange")).toEqual([
          [[one], [none]],
          [[one], [none]],
        ]);
        expect(yield* door.dispatch(page, "matter.devices.snapshot", [])).toEqual({
          ok: true,
          value: none,
        });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "how devices reach Matter, as Tailscale answers: a step, the command, or the address",
  () =>
    Effect.gen(function* () {
      const reachOn = (answers: { status?: string; serve?: string }) =>
        Effect.gen(function* () {
          const home = yield* Effect.promise(() => homeWithTailscale(answers));
          return yield* onDoor(home, ({ door, page }) =>
            door.dispatch(page, "matter.devices.reach", []),
          );
        });
      const command = `tailscale serve --bg --https=${PORT} http://127.0.0.1:${PORT}`;
      expect(yield* reachOn({ serve: served(PORT, PORT) })).toEqual({
        ok: true,
        value: {
          kind: "address",
          address: ORIGIN,
          command: `tailscale serve --https=${PORT} --set-path=/ off`,
        },
      });
      // Never run, forwarding to a port where nothing answers (nobody's,
      // replaced), or another port forwarded to the door.
      for (const serve of ["null", served(PORT, 4999), served(PORT + 1, PORT)])
        expect(yield* reachOn({ serve })).toEqual({
          ok: true,
          value: { kind: "command", address: ORIGIN, command },
        });
      // A setup it can't read is unknown, never "off": a forward may be there.
      expect(yield* reachOn({ serve: "not json" })).toEqual({
        ok: true,
        value: { kind: "unknown" },
      });
      // Signed out, its command forwarding all the same.
      expect(
        yield* reachOn({
          status: JSON.stringify({ BackendState: "NeedsLogin", Self: null }),
          serve: served(PORT, PORT),
        }),
      ).toEqual({ ok: true, value: { kind: "step", step: "signIn" } });
      expect(
        yield* reachOn({
          status: JSON.stringify({
            BackendState: "Running",
            Self: { DNSName: `${NAME}.`, CapMap: {} },
          }),
        }),
      ).toEqual({ ok: true, value: { kind: "step", step: "https" } });
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "a link copied and its sheet closed still pairs; it shows only while its sheet is open; a newer one replaces it",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          // A paired page, whose socket closes as its scope does.
          const lives = yield* Scope.make();
          const phone = yield* Scope.provide(
            connections.open({ device: "a-device" }, testSides().sides),
            lives,
          );
          const linkOf = (asker: Connection["Service"]) =>
            Effect.map(door.dispatch(asker, "matter.devices.link", []), (made) =>
              new URL((made as { value: string }).value).hash.slice(1),
            );
          const hideOf = (asker: Connection["Service"]) =>
            door.dispatch(asker, "matter.devices.hideLink", []);
          const redeemed = (token: string) =>
            redeemedAt(
              devices.redeem({ token, origin: ORIGIN, name: "iPhone, Safari", code: CODE }),
            );

          // Copied, then Done: hidden, and still good.
          const copied = yield* linkOf(page);
          expect(yield* devices.linkShown).toBe(true);
          // Another page's close leaves it shown.
          yield* hideOf(phone);
          expect(yield* devices.linkShown).toBe(true);
          expect(yield* hideOf(page)).toEqual({ ok: true, value: undefined });
          expect(yield* devices.linkShown).toBe(false);
          expect((yield* redeemed(copied)).device.name).toBe("iPhone, Safari");

          // The phone's newer one replaces the window's, and the window's old
          // sheet, closing, leaves the phone's shown.
          const older = yield* linkOf(page);
          const newer = yield* linkOf(phone);
          expect(
            yield* Effect.flip(
              devices.redeem({ token: older, origin: ORIGIN, name: "iPhone, Safari", code: CODE }),
            ),
          ).toMatchObject({
            code: "PAIRING_LINK_REFUSED",
          });
          yield* hideOf(page);
          expect(yield* devices.linkShown).toBe(true);
          // The phone's page goes: its link no longer shows, and still pairs.
          yield* Scope.close(lives, Exit.void);
          expect(yield* devices.linkShown).toBe(false);
          expect((yield* redeemed(newer)).device.name).toBe("iPhone, Safari");
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "a device is connected while a page of it is open, and each page reads which device it is on",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          const token = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
          const paired = yield* devices.redeem({
            token,
            origin: ORIGIN,
            name: "iPhone, Safari",
            code: CODE,
          });
          const connected = Effect.map(devices.view, (view) =>
            view.ok ? view.devices.map((each) => each.connected) : [],
          );
          // A device comes in only while Remote access is on.
          yield* devices.serve(true);
          const admitted = deviceAdmitted(
            devices,
            new Headers({
              cookie: `${sessionCookieName(PORT)}=${paired.token}`,
              origin: ORIGIN,
            }),
          );
          if (admitted?.kind !== "device") throw new Error("The device wasn't let in");
          expect(yield* connected).toEqual([false]);
          // Its name is the one it goes by now, renamed after it was let in too.
          expect(admitted.name()).toBe("iPhone, Safari");
          yield* devices.rename(paired.device.id, "Matter on alpha");
          expect(admitted.name()).toBe("Matter on alpha");

          // Two pages of it, as the door opens each: connected until both close.
          const first = yield* Scope.make();
          const second = yield* Scope.make();
          yield* Scope.provide(admitted.leaves, first);
          const its = yield* Scope.provide(
            connections.open({ device: paired.device.id }, testSides().sides),
            first,
          );
          yield* Scope.provide(admitted.leaves, second);
          expect(yield* connected).toEqual([true]);
          yield* Scope.close(first, Exit.void);
          expect(yield* connected).toEqual([true]);
          yield* Scope.close(second, Exit.void);
          expect(yield* connected).toEqual([false]);

          expect((yield* door.snapshot(its))["matter.devices.here"]).toBe(paired.device.id);
          expect((yield* door.snapshot(page))["matter.devices.here"]).toBeNull();
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "a device renamed while connected and then unpaired is named by its last name as its connection leaves, though its record is gone",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, () =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const token = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
          const paired = yield* devices.redeem({
            token,
            origin: ORIGIN,
            name: "Matter on alpha",
            code: CODE,
          });
          yield* devices.serve(true);
          const admitted = deviceAdmitted(
            devices,
            new Headers({ cookie: `${sessionCookieName(PORT)}=${paired.token}`, origin: ORIGIN }),
          );
          if (admitted?.kind !== "device") throw new Error("The device wasn't let in");
          const open = yield* Scope.make();
          const left = yield* Scope.provide(admitted.leaves, open);
          // That computer renamed, then removed: nothing read its name between.
          yield* devices.rename(paired.device.id, "Matter on able");
          yield* devices.unpair(paired.device.id);
          expect(yield* Deferred.await(left)).toMatchObject({ code: 4003 });
          expect(admitted.name()).toBe("Matter on able");
          yield* Scope.close(open, Exit.void);
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "a device's page let in as Remote access is turned off, its connection still opening as the switch is told, leaves with the ordinary close, still paired",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, () =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const token = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
          const paired = yield* devices.redeem({
            token,
            origin: ORIGIN,
            name: "iPhone, Safari",
            code: CODE,
          });
          yield* devices.serve(true);
          // Admitted while on; the switch told off before its connection hears it.
          const admitted = deviceAdmitted(
            devices,
            new Headers({ cookie: `${sessionCookieName(PORT)}=${paired.token}`, origin: ORIGIN }),
          );
          if (admitted?.kind !== "device") throw new Error("The device wasn't let in");
          // A ticket it bought while on opens nothing once it is off, nor does its cookie.
          const ticketed = { device: paired.device, token: paired.token };
          const headers = new Headers({ origin: ORIGIN });
          expect(ticketAdmitted(devices, ticketed, headers)?.kind).toBe("device");
          yield* devices.serve(false);
          expect(ticketAdmitted(devices, ticketed, headers)).toBeUndefined();
          expect(
            deviceAdmitted(
              devices,
              new Headers({ cookie: `${sessionCookieName(PORT)}=${paired.token}`, origin: ORIGIN }),
            ),
          ).toBeUndefined();
          const opening = yield* Scope.make();
          const left = yield* Scope.provide(admitted.leaves, opening);
          expect(Deferred.isDoneUnsafe(left)).toBe(true);
          expect(yield* Deferred.await(left)).toEqual({ code: 1000, reason: "REMOTE_ACCESS_OFF" });
          expect(devices.whose(paired.token)?.id).toBe(paired.device.id);
          yield* Scope.close(opening, Exit.void);
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "every page hears a device's first page open and its last close",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale({ status: RUNNING }));
      yield* onDoor(home, () =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          const listening = testSides();
          yield* connections.open("window", listening.sides);
          const token = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
          const { device } = yield* devices.redeem({
            token,
            origin: ORIGIN,
            name: "Mac, Safari",
            code: CODE,
          });
          const open = yield* Scope.make();
          yield* Scope.provide(devices.opened(device.id), open);
          yield* Scope.provide(devices.opened(device.id), open);
          yield* Scope.close(open, Exit.void);
          expect(
            heardOn(listening.heard, "matter.devices.onChange").map(([view]) =>
              (view as { devices: { connected: boolean }[] }).devices.map((each) => each.connected),
            ),
            // Open, its day written, closed.
          ).toEqual([[false], [true], [true], [false]]);
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "a device that opens a page's link is in only at the card's yes; the card says which device and its code, and no token",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          const other = testSides();
          yield* connections.open({ device: "a-device" }, other.sides);
          const made = yield* door.dispatch(page, "matter.devices.link", []);
          const link = (made as { value: string }).value;
          const token = new URL(link).hash.slice(1);
          const pairing = { token, origin: ORIGIN, name: "Android, Chrome", code: "0471" };
          const waiting = yield* Effect.forkChild(devices.redeem(pairing));
          const card = yield* aCard;
          expect(card).toMatchObject({
            title: "Pair this device?",
            summary:
              "Pair it only if it is your device and its screen shows the code 0471. A device you pair can do everything you do in Matter. Agents on it can work here too. What needs your yes still asks you.",
            rows: [{ label: "Device", value: "Android, Chrome" }],
            confirmLabel: "Pair",
            declineLabel: "Refuse",
            deliberate: true,
            requester: { id: ":matter", title: "Matter" },
          });
          expect(JSON.stringify(card)).not.toContain(token);
          // Nothing is saved while it waits, and the link is spent: no sheet
          // shows it, and a second opening is refused at once.
          expect(yield* devices.view).toEqual({ ok: true, devices: [] });
          expect(yield* devices.linkShown).toBe(false);
          expect(heardOn(other.heard, "matter.devices.onLinkSpent")).toEqual([[]]);
          expect(yield* Effect.flip(devices.redeem(pairing))).toMatchObject({
            code: "PAIRING_LINK_REFUSED",
          });
          yield* ConfirmationAnswers.use((answers) =>
            answers.resolve({ id: card.id, decision: "confirmed" }),
          );
          const { device, token: own } = yield* Fiber.join(waiting);
          expect(device.name).toBe("Android, Chrome");
          expect(devices.whose(own)).toEqual(device);
          expect(JSON.stringify(yield* (yield* Confirmations).snapshot)).toBe("[]");
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "Refuse, two minutes unanswered, and the device giving up each save nothing, end the card, and leave the link spent",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const confirmations = yield* Confirmations;
          const opened = Effect.map(door.dispatch(page, "matter.devices.link", []), (made) => ({
            token: new URL((made as { value: string }).value).hash.slice(1),
            origin: ORIGIN,
            name: "Android, Chrome",
            code: CODE,
          }));
          const nothingSaved = Effect.gen(function* () {
            expect(yield* devices.view).toEqual({ ok: true, devices: [] });
            expect(yield* confirmations.snapshot).toEqual([]);
          });

          const refused = yield* opened;
          const no = yield* Effect.flip(redeemedAt(devices.redeem(refused), "cancelled"));
          expect(no).toMatchObject({ code: "PAIRING_LINK_REFUSED" });
          yield* nothingSaved;
          expect((yield* Effect.flip(devices.redeem(refused))).code).toBe("PAIRING_LINK_REFUSED");

          const unanswered = yield* opened;
          const late = yield* Effect.forkChild(Effect.flip(devices.redeem(unanswered)));
          yield* aCard;
          yield* TestClock.adjust("2 minutes");
          expect((yield* Fiber.join(late)).code).toBe("PAIRING_LINK_REFUSED");
          yield* nothingSaved;
          expect((yield* Effect.flip(devices.redeem(unanswered))).code).toBe(
            "PAIRING_LINK_REFUSED",
          );

          const abandoned = yield* opened;
          const gone = yield* Effect.forkChild(devices.redeem(abandoned));
          yield* aCard;
          yield* Fiber.interrupt(gone);
          yield* nothingSaved;
          expect((yield* Effect.flip(devices.redeem(abandoned))).code).toBe("PAIRING_LINK_REFUSED");
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "Unpair all others keeps the device whose page asks, Matter's window keeps none, and Rename names a device for every page",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          const pair = (name: string) =>
            Effect.flatMap(devices.link("terminal", yes), (link) =>
              devices.redeem({
                token: new URL(link).hash.slice(1),
                origin: ORIGIN,
                name,
                code: CODE,
              }),
            );
          const names = Effect.map(devices.view, (view) =>
            view.ok ? view.devices.map((each) => each.name) : [],
          );
          const phone = (yield* pair("iPhone, Safari")).device;
          yield* pair("Mac, Firefox");
          yield* pair("Android, Chrome");
          const its = yield* connections.open({ device: phone.id }, testSides().sides);

          expect(
            yield* door.dispatch(its, "matter.devices.rename", [phone.id, "Ada's phone"]),
          ).toEqual({ ok: true, value: undefined });
          expect(yield* names).toEqual(["Ada's phone", "Mac, Firefox", "Android, Chrome"]);

          const ids = Effect.map(devices.view, (view) =>
            view.ok ? view.devices.map((each) => each.id) : [],
          );
          // The page names every device it saw, its own too: its own stays.
          expect(yield* door.dispatch(its, "matter.devices.unpairOthers", [yield* ids])).toEqual({
            ok: true,
            value: 2,
          });
          expect(yield* names).toEqual(["Ada's phone"]);
          yield* pair("Mac, Firefox");
          expect(yield* door.dispatch(page, "matter.devices.unpairOthers", [yield* ids])).toEqual({
            ok: true,
            value: 2,
          });
          expect(yield* names).toEqual([]);
        }),
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "the person's link is one fact: after the page that made it is gone, another reads its time, hears each change, and ends it; an agent's is none of it",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => homeWithTailscale());
      yield* onDoor(home, ({ door, page }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const connections = yield* Connections;
          const leftOf = (asker: Connection["Service"]) =>
            Effect.map(
              door.dispatch(asker, "matter.devices.linkLeft", []),
              (read) => (read as { value: number | null }).value,
            );
          const redemption = (token: string) =>
            devices.redeem({ token, origin: ORIGIN, name: "iPhone, Safari", code: CODE });
          const listening = testSides();
          yield* connections.open({ device: "a-listener" }, listening.sides);
          const told = () =>
            heardOn(listening.heard, "matter.devices.onLink").map(([left]) => left);

          // Made on the phone's page, closed by Done, and the page reloads.
          const lives = yield* Scope.make();
          const phone = yield* Scope.provide(
            connections.open({ device: "a-device" }, testSides().sides),
            lives,
          );
          const made = yield* door.dispatch(phone, "matter.devices.link", []);
          const token = new URL((made as { value: string }).value).hash.slice(1);
          yield* door.dispatch(phone, "matter.devices.hideLink", []);
          yield* Scope.close(lives, Exit.void);
          yield* TestClock.adjust("108 seconds");
          // Matter's window reads its time, by main's clock, and ends it.
          expect(yield* leftOf(page)).toBe(192_000);
          expect(yield* door.dispatch(page, "matter.devices.endLink", [])).toEqual({
            ok: true,
            value: undefined,
          });
          expect(yield* leftOf(page)).toBeNull();
          expect(yield* Effect.flip(redemption(token))).toMatchObject({
            code: "PAIRING_LINK_REFUSED",
          });
          // Every page heard it made, then ended.
          expect(told()).toEqual([PAIRING_LINK_MS, null]);

          // Used: every page hears none is left.
          const used = new URL(yield* devices.link("terminal", yes)).hash.slice(1);
          yield* redemption(used);
          expect(yield* leftOf(page)).toBeNull();
          expect(told()).toEqual([PAIRING_LINK_MS, null, PAIRING_LINK_MS, null]);
          // Five minutes old.
          yield* devices.link("terminal", yes);
          yield* TestClock.adjust("5 minutes");
          expect(yield* leftOf(page)).toBeNull();

          // An agent's: no person's link to show or end, and End it leaves it.
          const ends = yield* Deferred.make<LinkEnd>();
          yield* devices.link(page, yes, ends);
          expect(yield* leftOf(page)).toBeNull();
          yield* door.dispatch(page, "matter.devices.endLink", []);
          expect(yield* devices.linkShown).toBe(true);
          expect(told().at(-1)).toBeNull();
        }),
      );
    }),
);

/** What `tailscale status` prints with the person's own computer Mac online
 * at `MAC_AT`, another person's at `ANAS_AT` and one shared in at `SHARED_AT`. */
const MAC_AT = "100.101.102.103";
const ANAS_AT = "100.101.102.104";
const SHARED_AT = "100.101.102.105";
const WITH_PEERS = JSON.stringify({
  BackendState: "Running",
  Self: { DNSName: `${NAME}.`, CapMap: { https: null }, UserID: 1 },
  Peer: {
    mac: { DNSName: "mac.example.ts.net.", TailscaleIPs: [MAC_AT], Online: true, UserID: 1 },
    anas: { DNSName: "anas.example.ts.net.", TailscaleIPs: [ANAS_AT], Online: true, UserID: 2 },
    shared: {
      DNSName: "shared.example.ts.net.",
      TailscaleIPs: [SHARED_AT],
      Online: true,
      UserID: 1,
      ShareeNode: true,
    },
  },
});
const MAC_ID = "6f0c5b8e-2f43-4d55-9a83-0c1d2e3f4a5b";

/** A knock posted to this computer's pairing path as Tailscale Serve
 * forwards one from `from`, with `code`, from Matter on `called`. */
const knockFrom = (from: string, code = CODE, called = "Mac") =>
  new Request(`http://127.0.0.1:${PORT}/pair`, {
    method: "POST",
    body: new URLSearchParams({ code, name: `Matter on ${called}`, computer: MAC_ID }).toString(),
    headers: { origin: ORIGIN, host: `${NAME}:${PORT}`, "x-forwarded-for": from },
  });

/** The owners of a home whose Tailscale lists the peers above, listening at
 * `PORT` with Remote access `on`, and `body`. */
const knocked = <A>(
  on: boolean,
  body: Effect.Effect<A, unknown, Handled | ConfirmationAnswers | Scope.Scope>,
  at?: (home: string) => void,
  serve?: string,
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() =>
      homeWithTailscale({ status: WITH_PEERS, ...(serve === undefined ? {} : { serve }) }),
    );
    at?.(home);
    const { layer } = yield* Effect.promise(() => owners(home));
    return yield* Effect.gen(function* () {
      yield* (yield* Devices).listening({
        address: PORT,
        door: PORT,
        ...(on ? { forward: true as const } : {}),
      });
      return yield* body;
    }).pipe(Effect.provide(layer));
  });

/** A knock posted, answered on Matter's card as the person's window would. */
const knock = (request: Request) =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    return yield* pairPosted(
      devices,
      request,
      onAKnockCard(yield* Confirmations, yield* ThisComputer),
    );
  });

it.effect.skipIf(process.platform === "win32")(
  "a computer of the person's own asks with no link: the card names it and its code, Allow lets it in as a link does, Refuse keeps it out and its address waits a minute",
  () =>
    knocked(
      true,
      Effect.gen(function* () {
        const devices = yield* Devices;
        const host = (yield* (yield* ThisComputer).now).name;
        const allowed = yield* Effect.forkChild(knock(knockFrom(MAC_AT)));
        const card = yield* answered("confirmed");
        expect({
          title: card.title,
          summary: card.summary,
          confirm: card.confirmLabel,
          decline: card.declineLabel,
        }).toEqual({
          // Named as Tailscale names its address, which it can't choose, then as it calls itself.
          title: `Let mac open ${host}?`,
          summary: `mac calls itself Mac. Allow only if mac shows the code ${CODE}. mac can do everything you do in Matter on ${host}, and agents on mac can work on ${host} too.`,
          confirm: "Allow",
          decline: "Refuse",
        });
        const answer = yield* Fiber.join(allowed);
        expect(answer.status).toBe(204);
        const [cookie = ""] = (answer.headers.get("set-cookie") ?? "").split("; ");
        const token = cookie.slice(`${sessionCookieName(PORT)}=`.length);
        expect(devices.whose(token)).toMatchObject({
          name: "Matter on Mac",
          computer: MAC_ID,
          from: MAC_AT,
          origin: ORIGIN,
        });

        // Refused: no card for the same address for a minute, then a card again.
        const refused = yield* Effect.forkChild(knock(knockFrom(MAC_AT, "1111")));
        yield* answered("cancelled");
        expect((yield* Fiber.join(refused)).status).toBe(403);
        expect((yield* knock(knockFrom(MAC_AT, "2222"))).status).toBe(429);
        expect(yield* (yield* Confirmations).snapshot).toEqual([]);
        yield* TestClock.adjust("1 minute");
        const again = yield* Effect.forkChild(knock(knockFrom(MAC_AT, "3333")));
        expect((yield* aCard).summary).toContain("3333");
        yield* answered("cancelled");
        expect((yield* Fiber.join(again)).status).toBe(403);
        const view = yield* devices.view;
        expect(view.ok && view.devices.length).toBe(1);
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "a knock card names this computer and omits the Matter name when it matches Tailscale's machine name",
  () =>
    knocked(
      true,
      Effect.gen(function* () {
        const same = yield* Effect.forkChild(knock(knockFrom(MAC_AT, CODE, "mac")));
        const card = yield* answered("confirmed");
        expect(card.title).not.toContain("this computer");
        expect(card.summary).not.toContain("calls itself");
        expect(card.summary).not.toContain("here");
        expect(card.summary).toContain(`Allow only if mac shows the code ${CODE}.`);
        expect((yield* Fiber.join(same)).status).toBe(204);
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "a knock nobody answers in two minutes waits a minute, as a refused one does; one whose computer gives up saves nothing, ends its card and waits the minute too; another waits while one's card is up",
  () =>
    knocked(
      true,
      Effect.gen(function* () {
        const devices = yield* Devices;
        const confirmations = yield* Confirmations;
        const late = yield* Effect.forkChild(knock(knockFrom(MAC_AT)));
        yield* aCard;
        // One card at a time: another computer's knock meanwhile is told so.
        expect((yield* knock(knockFrom(MAC_AT, "5555"))).status).toBe(409);
        yield* TestClock.adjust("2 minutes");
        expect((yield* Fiber.join(late)).status).toBe(408);
        expect(yield* confirmations.snapshot).toEqual([]);
        // Unanswered, its address waits the minute as a refused one does: told so (429), no card.
        expect((yield* knock(knockFrom(MAC_AT))).status).toBe(429);
        expect(yield* confirmations.snapshot).toEqual([]);
        yield* TestClock.adjust("1 minute");

        const stop = new AbortController();
        const request = knockFrom(MAC_AT);
        const gone = yield* Effect.forkChild(knock(new Request(request, { signal: stop.signal })));
        yield* aCard;
        stop.abort();
        expect((yield* Fiber.join(gone)).status).toBe(403);
        expect(yield* confirmations.snapshot).toEqual([]);
        expect(yield* devices.view).toEqual({ ok: true, devices: [] });
        // Given up by the asker, it waits the minute too: hanging up is no
        // way to raise a card again at once.
        expect((yield* knock(knockFrom(MAC_AT))).status).toBe(429);
        expect(yield* confirmations.snapshot).toEqual([]);
        yield* TestClock.adjust("1 minute");
        const after = yield* Effect.forkChild(knock(knockFrom(MAC_AT)));
        yield* answered("confirmed");
        expect((yield* Fiber.join(after)).status).toBe(204);
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "no card for a knock while Remote access is off, from another person's computer, one shared in, or with no address Tailscale said; one not the person's waits a minute",
  () =>
    Effect.gen(function* () {
      const nothing = Effect.gen(function* () {
        expect(yield* (yield* Confirmations).snapshot).toEqual([]);
        expect(yield* (yield* Devices).view).toEqual({ ok: true, devices: [] });
      });
      yield* knocked(
        false,
        Effect.gen(function* () {
          expect((yield* knock(knockFrom(MAC_AT))).status).toBe(403);
          yield* nothing;
        }),
      );
      let home = "";
      /** How many times this computer read `tailscale status`. */
      const reads = Effect.promise(async () =>
        (await readFile(join(home, "bin", "tailscale.asked"), "utf8"))
          .split("\n")
          .filter((line) => line.startsWith("status")),
      );
      yield* knocked(
        true,
        Effect.gen(function* () {
          for (const from of [ANAS_AT, SHARED_AT, "100.64.0.9"])
            expect((yield* knock(knockFrom(from))).status, from).toBe(403);
          // Not the person's own: its address waits a minute, reading nothing meanwhile.
          const read = (yield* reads).length;
          expect((yield* knock(knockFrom(ANAS_AT))).status).toBe(429);
          expect((yield* reads).length).toBe(read);
          const unsaid = new Request(knockFrom(MAC_AT), {
            headers: { origin: ORIGIN, host: `${NAME}:${PORT}` },
          });
          expect((yield* knock(unsaid)).status).toBe(403);
          // A knock names its computer and its name: without either it is no pairing.
          const nameless = new Request(`http://127.0.0.1:${PORT}/pair`, {
            method: "POST",
            body: new URLSearchParams({ code: CODE, computer: MAC_ID }).toString(),
            headers: { origin: ORIGIN, host: `${NAME}:${PORT}`, "x-forwarded-for": MAC_AT },
          });
          expect((yield* knock(nameless)).status).toBe(404);
          yield* nothing;
        }),
        (made) => {
          home = made;
        },
      );
    }),
);

it.effect.skipIf(process.platform === "win32")(
  "no card for a knock while Funnel puts Matter's door on the internet, as no link is made then",
  () =>
    knocked(
      true,
      Effect.gen(function* () {
        expect((yield* knock(knockFrom(MAC_AT))).status).toBe(403);
        expect(yield* (yield* Confirmations).snapshot).toEqual([]);
      }),
      undefined,
      JSON.stringify({
        Web: { [`${NAME}:${PORT}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` } } } },
        AllowFunnel: { [`${NAME}:${PORT}`]: true },
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "no card for a knock while Serve does with the address what Matter can't read, as no link is made then",
  () =>
    knocked(
      true,
      Effect.gen(function* () {
        expect((yield* knock(knockFrom(MAC_AT))).status).toBe(403);
        expect(yield* (yield* Confirmations).snapshot).toEqual([]);
      }),
      undefined,
      JSON.stringify({
        Web: {
          [`${NAME}:${PORT}`]: {
            Handlers: { "/": { Path: "/srv" }, "/pair": { Proxy: `http://127.0.0.1:${PORT}` } },
          },
        },
      }),
    ),
);

it("the pairing path says Matter runs there, and nothing else", () => {
  const opened = pairLinkOpened();
  expect(opened.status).toBe(200);
  expect(opened.headers.get(PAIR_HEADER)).toBe("1");
});
