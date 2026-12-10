// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/auth/http.ts, EnvironmentAuth.ts
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { UNPAIRED, UNPAIRED_CLOSE } from "../contract/start.ts";
import { isDeviceAddress } from "../home/devices.ts";
import { DEVICE_UNUSED_MS } from "../sdk/devices.ts";
import type { Device, Devices } from "./devices.ts";
import type { Admitted, Leaving } from "./socket.ts";

/** The cookie a paired browser holds its device's token in, named for the
 * port of Matter's address (`door.json`), which every Matter now shares
 * (`ADDRESS_PORT`): one name has one Matter's address, so its cookie is
 * that Matter's. `__Host-` makes the browser keep it only as set: Secure,
 * from this host, for every path. */
export const sessionCookieName = (address: number): string => `__Host-matter-${address}`;
/** How long a browser keeps it from when it was last set: as long as the
 * device stays paired unused, the most Chromium keeps any cookie. Each page a
 * paired device opens sets it again (`listenedRoutes`), so a device in use
 * ends only when it is unpaired. */
const SESSION_LIFE_S = DEVICE_UNUSED_MS / 1000;

/** The `Set-Cookie` that gives a browser its device's token, for Matter's
 * address at port `address`: never without `Secure`, so a browser over plain
 * HTTP keeps nothing. */
export const sessionCookie = (address: number, token: string): string =>
  `${sessionCookieName(address)}=${token}; Max-Age=${SESSION_LIFE_S}; Path=/; Secure; HttpOnly; SameSite=Strict`;

/** The token a request's `Cookie` header holds under `name`, if it holds one. */
const tokenOf = (cookies: string | null, name: string): string | undefined => {
  for (const part of cookies?.split(";") ?? []) {
    const [named, ...value] = part.trim().split("=");
    if (named === name) return value.join("=");
  }
  return undefined;
};

/** Whether a request comes from `origin`: its `Origin` is that origin, or,
 * with none, it came to that origin's host (its name and port: the cookie
 * goes to every port of a name) and the browser says it came from the same
 * origin or from no page at all (an address typed, a bookmark). A page
 * elsewhere that only embeds Matter's address sends `cross-site` or
 * `same-site`, and a client that says neither is refused. */
const fromOrigin = (headers: Headers, origin: string): boolean => {
  const said = headers.get("origin");
  if (said !== null) return said === origin;
  const site = headers.get("sec-fetch-site");
  return (
    headers.get("host") === new URL(origin).host && (site === "same-origin" || site === "none")
  );
};

/** The origin a pairing posts from: its `Origin`, which must be there and
 * name the host the request came to. None for any other. */
export const pairingOrigin = (headers: Headers): string | undefined => {
  const said = headers.get("origin");
  if (said === null) return undefined;
  try {
    const url = new URL(said);
    return url.origin === said && url.host === headers.get("host") ? said : undefined;
  } catch {
    return undefined;
  }
};

/** What a paired device's request is answered while Remote access is off:
 * nobody comes in, whatever Tailscale answers, and it is told so as a
 * computer away is (503), never as one unpaired. */
export const CLOSED = "closed";

/** The device a request is, by the token in the cookie named for Matter's
 * address and from the origin that device paired at, `CLOSED` while the
 * person's switch keeps Remote access off (`Devices.open`) or before the
 * door's ports are registered during startup (answered 503 so reconnecting
 * peers retry instead of reading a startup race as unpaired); none for any
 * other. */
export const pairedBy = (
  headers: Headers,
  devices: Devices["Service"],
): { readonly device: Device; readonly token: string } | typeof CLOSED | undefined => {
  const address = devices.address();
  if (address === undefined) return CLOSED;
  const token = tokenOf(headers.get("cookie"), sessionCookieName(address));
  const device = token === undefined ? undefined : devices.whose(token);
  if (!device || token === undefined || !fromOrigin(headers, device.origin)) return undefined;
  return devices.open() ? { device, token } : CLOSED;
};

/** The address a request came from, as Tailscale Serve, the one way to the
 * door from another machine, says it in `X-Forwarded-For` (its last entry,
 * the one Serve wrote); none when nothing said one, as from this computer,
 * or one a device's record can't keep: the device pairs all the same. A
 * program on this computer can write any address there, so it decides no
 * entry: a knock takes it to say which of the person's computers asks, and
 * to name it on the card, so such a program can raise the card, and only
 * the person's yes lets anything in. */
export const fromOf = (headers: Headers): string | undefined => {
  const said = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  const address = said?.startsWith("::ffff:") ? said.slice("::ffff:".length) : said;
  return address && isDeviceAddress(address) ? address : undefined;
};

/** Unpaired: its page says so and doesn't try again (`UNPAIRED_CLOSE`). */
const UNPAIRED_LEAVING: Leaving = { code: UNPAIRED_CLOSE, reason: UNPAIRED.code };
/** Remote access turned off: WebSocket's ordinary close, which its page
 * reads as its computer away, and tries again; it is still paired, and its
 * session opens it again once Remote access is on. */
const OFF_LEAVING: Leaving = { code: 1000, reason: "REMOTE_ACCESS_OFF" };

/** For the scope this runs in, its connection's: device `paired` has a page
 * open, come `from` that address, and what is answered is done once it is
 * let out (`leftOf`). */
const leavesOf = (
  devices: Devices["Service"],
  paired: { readonly device: Device; readonly token: string },
  from: string | undefined,
) => Effect.andThen(devices.opened(paired.device.id, from), leftOf(devices, paired));

/** For the scope this runs in: done once device `paired` is let out, with
 * the close that ends what it holds open: unpaired, at once if it already
 * is, or Remote access turned off. */
export const leftOf = (
  devices: Devices["Service"],
  { device, token }: { readonly device: Device; readonly token: string },
) =>
  Effect.gen(function* () {
    const left = yield* Deferred.make<Leaving>();
    yield* devices.unpaired((id) => {
      if (id === device.id) Deferred.doneUnsafe(left, Effect.succeed(UNPAIRED_LEAVING));
    });
    yield* devices.off(() => Deferred.doneUnsafe(left, Effect.succeed(OFF_LEAVING)));
    // Unpaired, or Remote access turned off, between the request's check
    // and now, before this heard it: out all the same.
    if (devices.whose(token)?.id !== device.id) yield* Deferred.succeed(left, UNPAIRED_LEAVING);
    else if (!devices.open()) yield* Deferred.succeed(left, OFF_LEAVING);
    return left;
  });

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Windows/, "Windows"],
  [/CrOS/, "Chromebook"],
  [/Linux/, "Linux"],
];
/** In this order: Edge's, Firefox's and Chrome's say "Safari" too, and
 * Edge's "Chrome". */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Version\/.*Safari\//, "Safari"],
];

/** A device's name as its browser's `User-Agent` says it ("iPhone,
 * Safari"), or "A browser" when it says neither. */
export const deviceName = (agent: string | null): string => {
  const found = (known: readonly (readonly [RegExp, string])[]) =>
    known.find(([said]) => said.test(agent ?? ""))?.[1];
  const named = [found(SYSTEMS), found(BROWSERS)].filter((part) => part !== undefined);
  return named.length ? named.join(", ") : "A browser";
};

/** The connection of device `paired`, whose handshake has `headers`, ended
 * once it is unpaired or Remote access is turned off. */
const admittedAs = (
  devices: Devices["Service"],
  paired: { readonly device: Device; readonly token: string },
  headers: Headers,
): Admitted => {
  // Renamed since, by the person or by that computer as it is renamed: as it
  // is called now. Read again at each change while it is connected, since an
  // unpaired device's record is gone before its log line says it left.
  let last = paired.device.name;
  const name = () => (last = devices.whose(paired.token)?.name ?? last);
  return {
    kind: "device",
    device: paired.device.id,
    name,
    leaves: Effect.tap(leavesOf(devices, paired, fromOf(headers)), () =>
      devices.heard(() => void name()),
    ),
  };
};

/** What an upgrade with no ticket opens: a paired device's page, by its
 * cookie from the origin it paired at (a browser always sends `Origin` on
 * a socket's handshake), or nothing; nothing while Remote access is off,
 * a handshake refused as any is, which its page reads as its computer away
 * (1006) and tries again. No ticket, which would lock its other tabs out. */
export const deviceAdmitted = (
  devices: Devices["Service"],
  headers: Headers,
): Admitted | undefined => {
  const paired = pairedBy(headers, devices);
  return paired === CLOSED ? undefined : paired && admittedAs(devices, paired, headers);
};

/** What a device's socket ticket opens (`deviceTickets`), whatever the
 * handshake's `Origin`: the connection of the device that bought it, as the
 * cookie would open it, if it is still paired now and Remote access is on;
 * nothing for one unpaired since, or while it is off (`deviceAdmitted`). */
export const ticketAdmitted = (
  devices: Devices["Service"],
  paired: { readonly device: Device; readonly token: string } | undefined,
  headers: Headers,
): Admitted | undefined =>
  paired && devices.whose(paired.token)?.id === paired.device.id && devices.open()
    ? admittedAs(devices, paired, headers)
    : undefined;
