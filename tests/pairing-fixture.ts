import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type Approves, Devices, type Pairing } from "../src/door/devices.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { NAME } from "./tailscale-fixture.ts";

/** Whoever asked for the link says yes at once: a test of what pairing does
 * after the person's answer. */
export const yes: Approves = () => Effect.succeed(true);

/** The code a pairing device shows. */
export const CODE = "4821";

export const tokenOf = (link: string) => new URL(link).hash.slice(1);
/** What a device sends as it pairs by a link's `token`, at the fixture's address. */
export const pairing = (token: string, name = "iPhone, Safari"): Pairing => ({
  token,
  origin: `https://${NAME}:${ADDRESS_PORT}`,
  name,
  code: CODE,
});
/** A device paired by a link of its own, at the person's yes. */
export const pairedAs = (name?: string) =>
  Devices.use((devices) =>
    Effect.flatMap(devices.link("terminal", yes), (link) =>
      devices.redeem(pairing(tokenOf(link), name)),
    ),
  );

/** The card that waits for the person, once one does. */
export const aCard = Effect.flatMap(Confirmations, (confirmations) =>
  confirmations.changes.pipe(
    Stream.filter((cards) => cards.length > 0),
    Stream.runHead,
    Effect.map((cards) => Option.getOrThrow(cards)[0] as ConfirmationRequest),
  ),
);
/** The person's answer to the card that waits, as their window sends it. */
export const answered = (decision: "confirmed" | "cancelled") =>
  Effect.gen(function* () {
    const card = yield* aCard;
    yield* ConfirmationAnswers.use((answers) => answers.resolve({ id: card.id, decision }));
    return card;
  });
/** The cards that wait for the person, once there are `count`. */
export const cardsWaiting = (count: number) =>
  Confirmations.use((confirmations) =>
    confirmations.changes.pipe(
      Stream.filter((cards) => cards.length === count),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );

/** Remote access on, for the door at `port`: a device comes in only while it is. */
export const remoteAccessOn = (port: number) =>
  Devices.use((devices) =>
    Effect.andThen(devices.listening({ address: ADDRESS_PORT, door: port }), devices.serve(true)),
  );

/** Another computer paired here by a link, at this one's address `origin`, and
 * the headers its requests carry. */
export const pairedComputer = Effect.fnUntraced(function* (
  origin: string,
  name = "Matter on studio",
) {
  const devices = yield* Devices;
  const link = new URL(yield* devices.link("terminal", yes));
  const paired = yield* devices.redeem({ token: link.hash.slice(1), origin, name, code: CODE });
  return {
    paired,
    headers: { cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}`, origin },
  };
});
