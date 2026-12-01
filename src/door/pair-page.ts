import * as Effect from "effect/Effect";
import { PAIR_HEADER } from "../contract/computer-paths.ts";
import type { DevicesUnreadable } from "../home/devices.ts";
import { isComputerId } from "../home/devices.ts";
import type { Unsaved } from "../home/file.ts";
import { isOneLineName } from "../sdk/one-line-rule.ts";
import { abandoned } from "./abandoned.ts";
import {
  type ApprovesKnock,
  type Device,
  type Devices,
  type KnockBusy,
  KnockRefused,
  type KnockUnanswered,
  type KnockWaits,
  PairingLinkRefused,
} from "./devices.ts";
import { deviceName, fromOf, pairingOrigin, sessionCookie } from "./session.ts";

/** The most a pairing's body may be: a token is 43 characters, the code
 * four, and a name `NAME_MAX` characters, encoded. It protects Matter's
 * memory from a body anyone can post. */
const BODY_MAX = 1024;

/** The code a pairing device shows and posts: four digits, which the person
 * finds again on the card. Not a secret: it tells two screens apart. */
const CODE = /^[0-9]{4}$/;

/** The most characters of the name a device that pairs may
 * give itself (another computer's Matter: "Matter on studio"), as a device's
 * record keeps it. */
const NAME_MAX = 80;
/** A name of one line: 1 to `NAME_MAX` characters, none a control. Self-said,
 * as a browser's `User-Agent` is: the code on both screens is what the
 * person checks. */
const isName = (name: string) => {
  const characters = Array.from(name);
  return (
    characters.length >= 1 &&
    characters.length <= NAME_MAX &&
    name.trim() === name &&
    isOneLineName(name)
  );
};

/** What answers a client's own request as it should: nothing of Matter's,
 * private to it, and never sniffed. */
const PRIVATE = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** What a pairing link opened anywhere but Matter's apps reads, the same for
 * everyone: plain text, with nothing in it that pairs, and `PAIR_HEADER`. A
 * `HEAD` gets its 200 too, which Matter's phone apps ask before they post,
 * and another of the person's computers asks to find Matter here. */
export const pairLinkOpened = (): Response =>
  new Response(
    "Open this link in Matter's app on your phone, or in Settings → Connections in Matter on another computer.\n",
    {
      status: 200,
      headers: {
        ...PRIVATE,
        "content-type": "text/plain; charset=utf-8",
        [PAIR_HEADER]: "1",
      },
    },
  );

/** The body of `request`, as text, or none past `BODY_MAX` bytes. */
const bounded = async (request: Request): Promise<string | undefined> => {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.byteLength;
    if (size > BODY_MAX) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
};

const notFound = () => new Response(null, { status: 404 });

/** What a pairing's body names in a form: the link's token, the device's
 * code and, from a program, its name and, from another computer's Matter,
 * its ID; or a knock, from another computer's Matter with no link, which
 * names its code, its name and its ID, all three. None for any other body.
 * A body with no name is named from its `User-Agent`. Matter's phone apps
 * send no ID. */
type Posted =
  | {
      readonly kind: "link";
      readonly token: string;
      readonly code: string;
      readonly name?: string;
      readonly computer?: string;
    }
  | {
      readonly kind: "knock";
      readonly code: string;
      readonly name: string;
      readonly computer: string;
    };
const postedOf = (body: string): Posted | undefined => {
  const form = new URLSearchParams(body);
  const token = form.get("token");
  const code = form.get("code");
  const name = form.get("name");
  const computer = form.get("computer");
  if (code === null || !CODE.test(code)) return undefined;
  if (name !== null && !isName(name)) return undefined;
  if (computer !== null && !isComputerId(computer)) return undefined;
  if (token === null)
    return name === null || computer === null ? undefined : { kind: "knock", code, name, computer };
  return {
    kind: "link",
    token,
    code,
    ...(name === null ? {} : { name }),
    ...(computer === null ? {} : { computer }),
  };
};

/** What a pairing that didn't pair is answered, by its failure's code: 403
 * the link or the device refused, or a knock refused or not taken, 408 a
 * knock nobody answered in two minutes, 409 a knock while another's card
 * waits, 429 a knock within the minute after one that ended any way but
 * the person's yes.
 * Any other failure is a 500. */
const REFUSED_STATUS: Readonly<Record<string, number>> = {
  PAIRING_LINK_REFUSED: 403,
  KNOCK_REFUSED: 403,
  KNOCK_UNANSWERED: 408,
  KNOCK_BUSY: 409,
  KNOCK_WAITS: 429,
};

/**
 * A pairing posted by a program (Matter's phone app, another computer's
 * Matter): its `Origin` must be there and name the host it came to, and its
 * body is the link's token, the code its screen shows, the name it gives
 * itself and, from another computer's Matter, its ID; or, from another
 * computer's Matter with no link, a knock, which `knocks` answers on
 * Matter's card. It waits for the person's answer; the device giving up
 * ends the ask. Let in, the device's cookie is set; else a status with nothing
 * in it: the device says why in its own words (`REFUSED_STATUS`). Nothing
 * of a token reaches a log.
 */
export const pairPosted = (devices: Devices["Service"], request: Request, knocks: ApprovesKnock) =>
  Effect.gen(function* () {
    const origin = pairingOrigin(request.headers);
    const address = devices.address();
    if (origin === undefined || address === undefined) return notFound();
    const body = yield* Effect.promise(() => bounded(request).catch(() => undefined));
    const posted = body === undefined ? undefined : postedOf(body);
    if (posted === undefined) return notFound();
    const from = fromOf(request.headers);
    const asked: Effect.Effect<
      { readonly device: Device; readonly token: string },
      | PairingLinkRefused
      | KnockRefused
      | KnockUnanswered
      | KnockBusy
      | KnockWaits
      | DevicesUnreadable
      | Unsaved
    > =
      posted.kind === "knock"
        ? devices.knock({ ...posted, origin, from }, knocks)
        : devices.redeem({
            ...posted,
            origin,
            name: posted.name ?? deviceName(request.headers.get("user-agent")),
            from,
          });
    // Gone, it is refused, and its ask with it: nobody reads the answer.
    const gone = posted.kind === "knock" ? new KnockRefused() : new PairingLinkRefused();
    return yield* asked.pipe(
      Effect.raceFirst(Effect.andThen(abandoned(request.signal), Effect.fail(gone))),
      Effect.match({
        onSuccess: ({ token: own }) =>
          new Response(null, {
            status: 204,
            headers: { ...PRIVATE, "set-cookie": sessionCookie(address, own) },
          }),
        onFailure: (failure) =>
          new Response(null, {
            status: REFUSED_STATUS[failure._tag] ?? 500,
            headers: PRIVATE,
          }),
      }),
    );
  });
