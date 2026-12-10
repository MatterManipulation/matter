// A paired device's session at the door's real listener: who each request
// is, decided before anything is served; a pairing link and its post; a
// paired page's socket, let in by its cookie from its origin, ended at
// unpairing and after a silence. It waits on events alone: an answer, a
// frame, a close; the silence is the door's own test clock.
import { request } from "node:http";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { COMPUTER_TICKET_PATH, NOT_PAIRED_HEADER } from "../src/contract/computer-paths.ts";
import { readToClient, written } from "../src/contract/frames.ts";
import { BUILD_MISMATCH, QUITTING_CLOSE, UNPAIRED, UNPAIRED_CLOSE } from "../src/contract/start.ts";
import { Connection } from "../src/door/connection.ts";
import { Devices, type PairingAsked } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { pairPosted } from "../src/door/pair-page.ts";
import { CLOSED, fromOf, pairedBy } from "../src/door/session.ts";
import { SILENT_MS } from "../src/door/socket.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { PAIRING_LINK_MS } from "../src/sdk/devices.ts";
import { listenerServices, listening, listeningWith, NAME } from "./listener-fixture.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { served } from "./served-door.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** Safari on an iPhone, as it names itself. */
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
/** Main's build in the served door. */
const BUILD = "this-build";

/** A pairing's body with no name. */
const form = (token: string, code: string) => new URLSearchParams({ token, code }).toString();

const without = (headers: Record<string, unknown>, ...names: string[]) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name)));

it.live(
  "each request is the shell's, a pairing's or a paired device's from its origin, and every other gets the same empty 404",
  () =>
    Effect.gen(function* () {
      const { send, signed, device, origin, devices, files, listener } = yield* listening;
      const { cookie, device: paired } = yield* device;
      const host = `${NAME}:${ADDRESS_PORT}`;
      const load = (headers: Record<string, string>, path = "/vendor/react.js") =>
        Effect.promise(() => send("GET", path, headers));
      const missing = yield* Effect.promise(() => send("GET", "/missing.js", signed));
      expect([missing.status, missing.body.length]).toEqual([404, 0]);
      const refusedAs404 = (headers: Record<string, string>, why: string, path?: string) =>
        Effect.gen(function* () {
          const answer = yield* load(headers, path);
          expect([answer.status, answer.body.length], why).toEqual([404, 0]);
          // Matter's own word that it isn't paired here, which a gateway's 404 never carries.
          expect(without(answer.headers, "date"), why).toEqual({
            ...without(missing.headers, "date"),
            [NOT_PAIRED_HEADER]: "1",
          });
        });

      expect((yield* load(signed)).status).toBe(200);
      // A pairing link opened in a browser reads where to open it, in plain
      // text: no script, nothing that pairs, nothing of this Matter's. Matter's
      // phone apps ask with HEAD before they post, and read its 200.
      const opened = yield* Effect.promise(() => send("GET", "/pair"));
      expect([opened.status, opened.headers["content-type"]]).toEqual([
        200,
        "text/plain; charset=utf-8",
      ]);
      expect(opened.body.toString()).toContain("Open this link in Matter's app");
      expect(opened.body.toString()).not.toContain("<");
      for (const own of [NAME, `:${listener.port}`, files.home, files.ui])
        expect(opened.body.toString()).not.toContain(own);
      expect((yield* Effect.promise(() => send("HEAD", "/pair"))).status).toBe(200);

      // A browser that opens a page of Matter's address unpaired gets the
      // same empty 404, with Matter's word that it isn't paired.
      const opens = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      for (const path of [
        "/",
        "/index.html",
        "/anything",
        `/files/${encodeURIComponent(files.disk)}`,
      ])
        yield* refusedAs404(opens, `a page opened at ${path}`, path);
      yield* refusedAs404({ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }, "a fetch", "/");
      yield* refusedAs404(
        { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" },
        "a frame",
        "/",
      );

      expect((yield* load({ cookie, origin })).status).toBe(200);
      // A page a paired device opens sets its cookie anew, for its whole life
      // again; a file it fetches doesn't.
      const renewed = yield* load({ cookie, host, "sec-fetch-site": "none", ...opens }, "/");
      expect(renewed.headers["set-cookie"]).toEqual([
        expect.stringMatching(/^__Host-matter-\d+=[^;]+; Max-Age=34560000; .*SameSite=Strict$/u),
      ]);
      expect(String(renewed.headers["set-cookie"])).toContain(cookie.split(";")[0] as string);
      expect((yield* load({ cookie, origin })).headers["set-cookie"]).toBeUndefined();
      // Nor a page that isn't there.
      const stale = yield* load({ cookie, host, "sec-fetch-site": "none", ...opens }, "/gone.html");
      expect([stale.status, stale.headers["set-cookie"]]).toEqual([404, undefined]);
      // With no `Origin`, only at the host it paired at: the document, a file
      // from the disk and a package's file alike, and at another port of its
      // name, which its cookie reaches too, none of them.
      for (const path of [
        "/",
        `/files/${encodeURIComponent(files.disk)}`,
        "/quarks/weather/ui.js?revision=r1",
      ]) {
        for (const site of ["same-origin", "none"])
          expect(
            (yield* load({ cookie, host, "sec-fetch-site": site }, path)).status,
            `${site}: ${path}`,
          ).toBe(200);
        yield* refusedAs404(
          { cookie, host: `${NAME}:1`, "sec-fetch-site": "same-origin" },
          `another port: ${path}`,
          path,
        );
        yield* refusedAs404(
          { cookie, "sec-fetch-site": "same-origin" },
          `another name: ${path}`,
          path,
        );
      }

      yield* refusedAs404({}, "no cookie");
      yield* refusedAs404(
        { cookie: `__Host-matter-${listener.port}=${"A".repeat(43)}`, origin },
        "an unknown token",
      );
      // Its token under another Matter's name: that port's, or none.
      const token = cookie.slice(cookie.indexOf("=") + 1);
      for (const name of [`__Host-matter-${listener.port + 1}`, "__Host-matter"])
        yield* refusedAs404({ cookie: `${name}=${token}`, origin }, name);
      yield* refusedAs404({ cookie, origin: "https://elsewhere.example.ts.net" }, "another origin");
      yield* refusedAs404({ cookie, origin: `https://${NAME}:1` }, "another port");
      for (const site of ["cross-site", "same-site"])
        yield* refusedAs404({ cookie, host, "sec-fetch-site": site }, `no origin, ${site}`);
      yield* refusedAs404({ cookie, host }, "no origin and nothing said of its site");
      yield* refusedAs404({ authorization: "Bearer guessed" }, "a guessed secret");

      // Unpaired, its next request finds no device.
      yield* devices.unpair(paired.id);
      yield* refusedAs404({ cookie, origin }, "unpaired");
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "POST /pair redeems its link once and sets the cookie with every attribute; a wrong Origin, a used link and an old one are refused, and GET /pair spends nothing",
  () =>
    Effect.gen(function* () {
      const { send, devices, origin, listener } = yield* listening;
      const host = `${NAME}:${ADDRESS_PORT}`;
      const post = (
        token: string,
        headers: Record<string, string> = { origin, host },
        code: string = CODE,
      ) =>
        Effect.promise(() =>
          send("POST", "/pair", { "user-agent": IPHONE, ...headers }, form(token, code)),
        );
      const tokenOf = (link: string) => new URL(link).hash.slice(1);
      const refused = (answer: { status: number; body: Buffer }) => [
        answer.status,
        answer.body.length,
      ];
      const first = tokenOf(yield* devices.link("terminal", yes));

      // Refused before anything is spent: no Origin, one of another host,
      // one that isn't the host the request came to, a body past a pairing's.
      for (const headers of [
        { host } as Record<string, string>,
        { origin: "https://elsewhere.example", host },
        { origin, host: `127.0.0.1:${listener.port}` },
      ]) {
        const answer = yield* post(first, headers);
        expect([answer.status, answer.body.length], JSON.stringify(headers)).toEqual([404, 0]);
      }
      expect((yield* post("x".repeat(1100))).status).toBe(404);
      // A code that isn't four digits, or a body that isn't the form.
      for (const code of ["482", "48210", "abcd"])
        expect((yield* post(first, { origin, host }, code)).status, code).toBe(404);
      expect(
        (yield* Effect.promise(() =>
          send("POST", "/pair", { "user-agent": IPHONE, origin, host }, first),
        )).status,
      ).toBe(404);
      expect((yield* Effect.promise(() => send("GET", `/pair`))).status).toBe(200);

      // Through Tailscale Serve, which says where the device came from.
      const paired = yield* post(first, { origin, host, "x-forwarded-for": "100.64.0.7" });
      expect(paired.status).toBe(204);
      const set = paired.headers["set-cookie"] ?? [];
      expect(set).toHaveLength(1);
      const [pair = "", ...attributes] = (set[0] ?? "").split("; ");
      const [name, token = ""] = pair.split("=");
      expect(name).toBe(`__Host-matter-${ADDRESS_PORT}`);
      expect(attributes.sort()).toEqual([
        "HttpOnly",
        "Max-Age=34560000",
        "Path=/",
        "SameSite=Strict",
        "Secure",
      ]);
      expect(devices.whose(token)).toMatchObject({
        name: "iPhone, Safari",
        origin,
        from: "100.64.0.7",
      });
      // An address a record can't keep: the device pairs, with none stored.
      const zoned = yield* post(tokenOf(yield* devices.link("terminal", yes)), {
        origin,
        host,
        "x-forwarded-for": `fe80::1%${"z".repeat(40)}`,
      });
      expect(zoned.status).toBe(204);
      const zonedToken =
        (zoned.headers["set-cookie"]?.[0] ?? "").split(";")[0]?.split("=")[1] ?? "";
      expect(devices.whose(zonedToken)).toMatchObject({ name: "iPhone, Safari" });
      expect(devices.whose(zonedToken)).not.toHaveProperty("from");

      // Refused, an empty 403: the device says why in its own words.
      expect(refused(yield* post(first))).toEqual([403, 0]);
      const second = tokenOf(yield* devices.link("terminal", yes));
      yield* TestClock.adjust(PAIRING_LINK_MS);
      expect(refused(yield* post(second))).toEqual([403, 0]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "a computer's Matter names its ID as it pairs: a device without one is a phone or browser and buying a ticket never backfills it, and a malformed ID is refused",
  () =>
    Effect.gen(function* () {
      const { send, devices, device, origin } = yield* listening;
      const host = `${NAME}:${ADDRESS_PORT}`;
      const tokenOf = (link: string) => new URL(link).hash.slice(1);
      const tokenSet = (answer: { headers: Record<string, string[] | string | undefined> }) =>
        String(answer.headers["set-cookie"] ?? "")
          .split(";")[0]
          ?.split("=")[1] ?? "";
      const computerPairs = (computer: string) =>
        Effect.gen(function* () {
          const token = tokenOf(yield* devices.link("terminal", yes));
          const body = new URLSearchParams({ token, code: CODE, name: "Matter on mac", computer });
          return yield* Effect.promise(() =>
            send("POST", "/pair", { origin, host }, body.toString()),
          );
        });
      const MAC = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b";
      const STUDIO = "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e";

      const paired = yield* computerPairs(MAC);
      expect(paired.status).toBe(204);
      expect(devices.whose(tokenSet(paired))).toMatchObject({
        name: "Matter on mac",
        computer: MAC,
      });
      // Only an ID: anything else is no pairing of Matter's, and spends nothing.
      expect((yield* computerPairs("mac")).status).toBe(404);

      // A device paired without a computer ID is a phone or browser, always:
      // buying a ticket never backfills a computer ID onto it.
      const before = yield* device;
      expect(devices.whose(before.token)).not.toHaveProperty("computer");
      const buys = (computer?: string) =>
        Effect.promise(() =>
          send("POST", COMPUTER_TICKET_PATH, {
            cookie: before.cookie,
            origin,
            ...(computer === undefined ? {} : { "matter-computer": computer }),
          }),
        );
      expect((yield* buys()).status).toBe(200);
      expect(devices.whose(before.token)).not.toHaveProperty("computer");
      expect((yield* buys(STUDIO)).status).toBe(200);
      expect(devices.whose(before.token)).not.toHaveProperty("computer");
      const view = yield* devices.view;
      expect(view.ok && view.devices.map((each) => each.computer)).toEqual([MAC, undefined]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

/** What Matter logged as an error, in a test that collects it. */
const errorsLogged: string[] = [];
const collectingErrors = Logger.layer([
  Logger.make(({ logLevel, message }) => {
    if (logLevel === "Error") errorsLogged.push([message].flat().join(" "));
  }),
]);

/** In a UUID's shape, but with the version digit 0, which no UUID has:
 * no device's record keeps it. */
const SHAPED = "0b9e8d7c-6a5f-0e3d-8c2b-1a0f9e8d7c6b";

it.effect(
  "an ID in a UUID's shape that a device's record can't keep is no computer's: its pairing is refused as a malformed post, before any card shows",
  () =>
    Effect.gen(function* () {
      const { send, devices, origin } = yield* listening;
      let cards = 0;
      const token = new URL(
        yield* devices.link("terminal", (question) => {
          cards += 1;
          return yes(question);
        }),
      ).hash.slice(1);
      const body = new URLSearchParams({
        token,
        code: CODE,
        name: "Matter on mac",
        computer: SHAPED,
      });
      const pairs = yield* Effect.promise(() =>
        send("POST", "/pair", { origin, host: `${NAME}:${ADDRESS_PORT}` }, body.toString()),
      );
      expect([pairs.status, cards]).toEqual([404, 0]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "a ticket that names an ID a device's record can't keep is answered, keeping nothing and logging no error",
  () =>
    Effect.gen(function* () {
      const { send, devices, device, origin } = yield* listening;
      const before = yield* device;
      errorsLogged.length = 0;
      const buys = yield* Effect.promise(() =>
        send("POST", COMPUTER_TICKET_PATH, {
          cookie: before.cookie,
          origin,
          "matter-computer": SHAPED,
        }),
      );
      expect(buys.status).toBe(200);
      expect(devices.whose(before.token)).not.toHaveProperty("computer");
      expect(errorsLogged).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(listenerServices, collectingErrors))),
);

it.live(
  "a pairing that fails but for its link is an empty 500, which says nothing of the computer",
  () =>
    Effect.gen(function* () {
      const { send, origin } = yield* listeningWith("not the devices' format");
      const answer = yield* Effect.promise(() =>
        send(
          "POST",
          "/pair",
          { origin, host: `${NAME}:${ADDRESS_PORT}`, "user-agent": IPHONE },
          form("A".repeat(43), CODE),
        ),
      );
      expect([answer.status, answer.headers["set-cookie"], answer.body.length]).toEqual([
        500,
        undefined,
        0,
      ]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a device's post asks with the code it posted, and a device that stops waiting ends its ask and saves nothing",
  () =>
    Effect.gen(function* () {
      const { devices, origin, listener } = yield* listening;
      const asked = yield* Deferred.make<PairingAsked>();
      const ended = yield* Deferred.make<void>();
      const link = new URL(
        yield* devices.link("terminal", (question) =>
          Deferred.succeed(asked, question).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(ended, undefined)),
          ),
        ),
      );
      // The device's request, sent and left waiting, then closed.
      const waiting = request({
        host: "127.0.0.1",
        port: listener.port,
        method: "POST",
        path: "/pair",
        headers: { origin, host: `${NAME}:${ADDRESS_PORT}`, "user-agent": IPHONE },
      });
      waiting.on("error", () => {});
      waiting.end(form(link.hash.slice(1), "0471"));
      expect(yield* Deferred.await(asked)).toEqual({ name: "iPhone, Safari", code: "0471" });
      waiting.destroy();
      yield* Deferred.await(ended);
      expect(yield* devices.view).toEqual({ ok: true, devices: [] });
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "Matter quitting closes each paired device's socket as quitting, never as unpaired, and each stays paired",
  () =>
    Effect.gen(function* () {
      const { devices, device, origin } = yield* listening;
      const door = makeDoor<never>(() => {});
      const { port, close } = yield* Effect.promise(() =>
        served(door, undefined, undefined, false, { devices }),
      );
      // Two devices, as two computers that added this one, each with its socket open.
      const one = yield* device;
      const two = yield* device;
      const pages = [one, two].map(({ cookie }) => socketAt(port, { cookie, origin }));
      for (const page of pages) yield* Effect.promise(() => page.next("snapshot"));
      yield* Effect.promise(close);
      for (const page of pages)
        expect(yield* Effect.promise(() => page.closed)).toEqual({
          code: QUITTING_CLOSE,
          reason: "MATTER_QUITTING",
        });
      expect(yield* devices.view).toMatchObject({
        devices: expect.arrayContaining([
          expect.objectContaining({ id: one.device.id }),
          expect.objectContaining({ id: two.device.id }),
        ]),
      });
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

/** A socket at `port` as a browser opens it, with the headers it sends. */
const socketAt = (port: number, headers: Record<string, string>, build = BUILD) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?renderer=${build}`, {
    headers,
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const frames: ReturnType<typeof readToClient>[] = [];
  const arrived: (() => void)[] = [];
  let ended = false;
  const wake = () => {
    for (const heard of arrived.splice(0)) heard();
  };
  socket.addEventListener("message", ({ data }) => {
    frames.push(readToClient(new Uint8Array(data as ArrayBuffer)));
    wake();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    socket.addEventListener("close", ({ code, reason }) => {
      ended = true;
      wake();
      resolve({ code, reason });
    }),
  );
  /** The next frame of `type`, once it came; a rejection once the socket closed. */
  const next = async (type: string) => {
    for (;;) {
      const found = frames.findIndex((frame) => frame.type === type);
      if (found >= 0) return frames.splice(found, 1)[0];
      if (ended) throw new Error(`Closed before a ${type}`);
      await new Promise<void>((heard) => arrived.push(heard));
    }
  };
  let calls = 0;
  /** Says the page's presence, as its page does, and waits for the reply. */
  const present = async (presence: { visible: boolean; focused: boolean }) => {
    socket.send(written({ type: "call", id: calls++, path: "matter.presence", args: [presence] }));
    await next("reply");
  };
  return { socket, closed, next, present, frames: () => frames.length };
};

it.live(
  "a paired page's socket opens by its cookie from its origin, says its own presence, and ends with the unpaired code as it is unpaired, or once it is silent past the limit after it said it shows",
  () =>
    Effect.gen(function* () {
      const { devices, device, origin } = yield* listening;
      const door = makeDoor<never>(() => {});
      const said: unknown[] = [];
      door.answer("matter.presence", (presence) =>
        Connection.use((connection) =>
          Effect.sync(() => {
            const before = connection.presence();
            connection.report(presence);
            said.push({
              device: connection.kind === "device" ? connection.device : undefined,
              before,
              after: connection.presence(),
            });
          }),
        ),
      );
      const { port, adjust } = yield* Effect.promise(() =>
        served(door, undefined, undefined, false, { devices, clock: true }),
      );
      const { cookie, device: paired } = yield* device;

      // Refused: no cookie, another origin, and none at all, which a browser always sends.
      const refusals: Record<string, string>[] = [
        { origin },
        { cookie, origin: "https://elsewhere.example" },
        { cookie },
      ];
      for (const headers of refusals) {
        const refused = socketAt(port, headers);
        expect((yield* Effect.promise(() => refused.closed)).code, JSON.stringify(headers)).toBe(
          1006,
        );
      }
      // Its page of another build is closed as the app's is.
      const stale = socketAt(port, { cookie, origin }, "another-build");
      expect(yield* Effect.promise(() => stale.closed)).toEqual({
        code: 4001,
        reason: BUILD_MISMATCH.code,
      });

      // Unpaired between its upgrade's check and its connection: closed with
      // the unpaired code, sent nothing.
      const checked = new Set<string>();
      const once: typeof devices = {
        ...devices,
        whose: (token) => {
          if (checked.has(token)) return undefined;
          checked.add(token);
          return devices.whose(token);
        },
      };
      const late = yield* Effect.promise(() =>
        served(door, undefined, undefined, false, { devices: once }),
      );
      const unpairing = socketAt(late.port, { cookie, origin });
      expect(yield* Effect.promise(() => unpairing.closed)).toEqual({
        code: UNPAIRED_CLOSE,
        reason: UNPAIRED.code,
      });
      expect(unpairing.frames()).toBe(0);

      // The device's own connection, off screen until its page says it
      // shows, from the address Tailscale Serve says it came from.
      const page = socketAt(port, { cookie, origin, "x-forwarded-for": "100.64.0.9" });
      yield* Effect.promise(() => page.next("snapshot"));
      expect(yield* devices.view).toMatchObject({
        devices: [{ id: paired.id, from: "100.64.0.9" }],
      });
      yield* Effect.promise(() => page.present({ visible: true, focused: false }));
      expect(said).toEqual([
        {
          device: paired.id,
          before: { visible: false, focused: false },
          after: { visible: true, focused: false },
        },
      ]);

      yield* devices.unpair(paired.id);
      expect(yield* Effect.promise(() => page.closed)).toEqual({
        code: UNPAIRED_CLOSE,
        reason: UNPAIRED.code,
      });

      // Silent: while its page last said it shows, each frame it sends
      // holds it, and the limit after the last ends it. Alive at the limit
      // from its start, it was held.
      const again = yield* device;
      const quiet = socketAt(port, { cookie: again.cookie, origin });
      const shows = { visible: true, focused: true };
      const hidden = { visible: false, focused: false };
      const wait = (ms: number) => Effect.promise(() => adjust(ms));
      const present = (presence: typeof shows) => Effect.promise(() => quiet.present(presence));
      yield* Effect.promise(() => quiet.next("snapshot"));
      // Never said it shows, it is kept however long it says nothing.
      yield* wait(SILENT_MS * 2);
      yield* present(shows);
      yield* wait(SILENT_MS - 1);
      yield* present(shows);
      yield* wait(1);
      yield* present(shows);
      // Hidden, it is kept too, until it says it shows again.
      yield* present(hidden);
      yield* wait(SILENT_MS * 3);
      yield* present(shows);
      yield* wait(SILENT_MS);
      expect(yield* Effect.promise(() => quiet.closed)).toEqual({
        code: 1008,
        reason: "CLIENT_SILENT",
      });
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "while Remote access turns off, a device that comes again before Tailscale answers is refused at its handshake, as a computer away, never as unpaired, and each request of its is answered 503; the switch on, it comes in",
  () =>
    Effect.gen(function* () {
      // Tailscale's turn off answers only when the test says.
      const answers = yield* Deferred.make<void>();
      const tailscale = fakeTailscale();
      const { devices, device, origin, send } = yield* listeningWith(undefined, undefined, {
        ...tailscale,
        serve: (on, address, door) =>
          on
            ? tailscale.serve(on, address, door)
            : Effect.andThen(Deferred.await(answers), tailscale.serve(on, address, door)),
      });
      const door = makeDoor<never>(() => {});
      const { port } = yield* Effect.promise(() =>
        served(door, undefined, undefined, false, { devices }),
      );
      const { cookie } = yield* device;
      const page = socketAt(port, { cookie, origin });
      yield* Effect.promise(() => page.next("snapshot"));

      const turning = yield* Effect.forkChild(devices.serve(false));
      expect((yield* Effect.promise(() => page.closed)).code).toBe(1000);
      // Told off, Tailscale still turning: its page tries again at once.
      const again = socketAt(port, { cookie, origin });
      expect((yield* Effect.promise(() => again.closed)).code).toBe(1006);
      expect(again.frames()).toBe(0);
      // Its requests too, whatever they ask: never unpaired, never a 404.
      const host = `${NAME}:${ADDRESS_PORT}`;
      const opens = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      for (const [method, path, headers] of [
        ["GET", "/computer", { cookie, origin }],
        ["POST", "/computer/ticket", { cookie, origin }],
        ["GET", "/vendor/react.js", { cookie, origin }],
        ["GET", "/", { cookie, host, "sec-fetch-site": "none", ...opens }],
      ] as const) {
        const answer = yield* Effect.promise(() => send(method, path, headers));
        expect([answer.status, answer.body.length], `${method} ${path}`).toEqual([503, 0]);
      }
      yield* Deferred.succeed(answers, undefined);
      yield* Fiber.join(turning);

      yield* devices.serve(true);
      const back = socketAt(port, { cookie, origin });
      yield* Effect.promise(() => back.next("snapshot"));
      expect(
        (yield* Effect.promise(() => send("GET", "/computer", { cookie, origin }))).status,
      ).toBe(200);
      back.socket.close();
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "Remote access turned off ends each device's connection with an ordinary close, none listed as connected, its pairing kept; on again, the same session connects with no new link",
  () =>
    Effect.gen(function* () {
      const { devices, device, origin } = yield* listening;
      const door = makeDoor<never>(() => {});
      const { port } = yield* Effect.promise(() =>
        served(door, undefined, undefined, false, { devices }),
      );
      const { cookie, device: paired } = yield* device;
      yield* devices.serve(true);
      /** Done once the devices read as `connected` says. */
      const listed = (connected: boolean) =>
        Effect.gen(function* () {
          const seen = yield* Deferred.make<void>();
          const check = (view: {
            ok: boolean;
            devices?: readonly { id: string; connected: boolean }[];
          }) => {
            if (view.devices?.find((each) => each.id === paired.id)?.connected === connected)
              Deferred.doneUnsafe(seen, Effect.void);
          };
          yield* devices.heard(check);
          check(yield* devices.view);
          return seen;
        });
      const on = yield* listed(true);
      const page = socketAt(port, { cookie, origin });
      yield* Effect.promise(() => page.next("snapshot"));
      yield* Deferred.await(on);

      const off = yield* listed(false);
      yield* devices.serve(false);
      expect(yield* Effect.promise(() => page.closed)).toEqual({
        code: 1000,
        reason: "REMOTE_ACCESS_OFF",
      });
      yield* Deferred.await(off);
      // Still paired: nothing of its pairing went with the switch.
      expect(devices.whose(cookie.split("=")[1]?.split(";")[0] ?? "")?.id).toBe(paired.id);

      yield* devices.serve(true);
      const back = yield* listed(true);
      const again = socketAt(port, { cookie, origin });
      yield* Effect.promise(() => again.next("snapshot"));
      yield* Deferred.await(back);
      again.socket.close();
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.effect(
  "the cookie set at pairing and read at admission is named for the address's port, not the door's",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("device-session"));
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.listening({ address: ADDRESS_PORT, door: 5000, forward: true });
        const origin = `https://${NAME}:${ADDRESS_PORT}`;
        const link = new URL(yield* devices.link("terminal", yes));
        const answer = yield* pairPosted(
          devices,
          new Request("http://127.0.0.1:5000/pair", {
            method: "POST",
            body: form(link.hash.slice(1), CODE),
            headers: { origin, host: `${NAME}:${ADDRESS_PORT}`, "user-agent": IPHONE },
          }),
          () => Effect.succeed(false),
        );
        const [pair = ""] = (answer.headers.get("set-cookie") ?? "").split("; ");
        const [name, token = ""] = pair.split("=");
        expect(name).toBe(`__Host-matter-${ADDRESS_PORT}`);
        const admitted = (cookie: string) => pairedBy(new Headers({ cookie, origin }), devices);
        expect(admitted(pair)).toMatchObject({ device: { name: "iPhone, Safari", origin } });
        expect(admitted(`__Host-matter-5000=${token}`)).toBeUndefined();
      }).pipe(
        Effect.provide(
          Devices.layerWith(fakeTailscale()).pipe(
            Layer.provide(HomeFiles.layer),
            Layer.provide(Home.layerTest(home)),
          ),
        ),
      );
    }),
);

it.effect(
  "before the door registers its ports during startup, pairedBy answers CLOSED (503) rather than undefined (unpaired)",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("session-startup"));
      yield* Effect.gen(function* () {
        const devices = yield* Devices;
        expect(devices.address()).toBeUndefined();
        expect(pairedBy(new Headers({ cookie: `__Host-matter-${ADDRESS_PORT}=x` }), devices)).toBe(
          CLOSED,
        );
      }).pipe(
        Effect.provide(
          Devices.layerWith(fakeTailscale()).pipe(
            Layer.provide(HomeFiles.layer),
            Layer.provide(Home.layerTest(home)),
          ),
        ),
      );
    }),
);

it("a device's address is the last X-Forwarded-For Serve wrote, as an address, and none for anything else", () => {
  const from = (said?: string) =>
    fromOf(new Headers(said === undefined ? {} : { "x-forwarded-for": said }));
  expect(from("100.64.0.7")).toBe("100.64.0.7");
  expect(from("203.0.113.5, 100.64.0.7")).toBe("100.64.0.7");
  expect(from("::ffff:100.64.0.7")).toBe("100.64.0.7");
  expect(from("fd7a:115c:a1e0::9")).toBe("fd7a:115c:a1e0::9");
  for (const said of [undefined, "", "phone.example.ts.net", "100.64.0.7, <script>"])
    expect(from(said), said).toBeUndefined();
  // An address a record can't keep, as an IPv6 one with a long zone: none.
  expect(from("fe80::1%eth0")).toBe("fe80::1%eth0");
  expect(from(`fe80::1%${"z".repeat(40)}`)).toBeUndefined();
});
