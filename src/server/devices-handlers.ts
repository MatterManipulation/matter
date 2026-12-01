import * as Effect from "effect/Effect";
import { shownDeviceName } from "../contract/computers.ts";
import { Connection } from "../door/connection.ts";
import {
  type Approves,
  type ApprovesKnock,
  Devices,
  type KnockAsked,
  type PairingAsked,
} from "../door/devices.ts";
import type { Answers } from "../door/dispatch.ts";
import type { ThisComputer } from "../home/computer.ts";
import { type ConfirmationInput, MATTER_REQUESTER } from "../sdk/confirmations.ts";
import { Confirmations } from "./confirmations.ts";

/** The card a device that opened a page's link waits on: the device, the
 * code its screen shows, and what pairing gives it. Nothing of a token. */
const pairingCard = ({ name, code }: PairingAsked): ConfirmationInput => ({
  title: "Pair this device?",
  summary: `Pair it only if it is your device and its screen shows the code ${code}. A device you pair can do everything you do in Matter. Agents on it can work here too. What needs your yes still asks you.`,
  rows: [{ label: "Device", value: name }],
  confirmLabel: "Pair",
  declineLabel: "Refuse",
  deliberate: true,
});

/** The card another computer's knock waits on: the computer by the machine
 * name Tailscale gives the address it asked from, which it can't choose,
 * then the name it gives itself when different, the code its screen shows,
 * and what letting it in gives it. Nothing of a token. */
const knockCard = (
  { name, code, computer, machine }: KnockAsked,
  host: string,
): ConfirmationInput => {
  const called = shownDeviceName({ name, computer });
  const named = called === machine ? "" : `${machine} calls itself ${called}. `;
  return {
    title: `Let ${machine} open ${host}?`,
    summary: `${named}Allow only if ${machine} shows the code ${code}. ${machine} can do everything you do in Matter on ${host}, and agents on ${machine} can work on ${host} too.`,
    rows: [],
    confirmLabel: "Allow",
    declineLabel: "Refuse",
    deliberate: true,
  };
};

/** The person's yes on Matter's card for a knock, as `onACard` asks it:
 * only they answer it, never an agent. */
export const onAKnockCard =
  (confirmations: Confirmations["Service"], self: ThisComputer["Service"]): ApprovesKnock =>
  (asked) =>
    Effect.gen(function* () {
      const { name } = yield* self.now;
      const { decision } = yield* confirmations.ask(knockCard(asked, name), MATTER_REQUESTER);
      return decision === "confirmed";
    });

/** The person's yes on Matter's own card, in every connection of theirs, as
 * Matter's other asks reach them: only they answer it, never an agent, the
 * link an agent asked for included. */
export const onACard =
  (confirmations: Confirmations["Service"]): Approves =>
  (asked) =>
    Effect.map(
      confirmations.ask(pairingCard(asked), MATTER_REQUESTER),
      ({ decision }) => decision === "confirmed",
    );

/**
 * The devices the person paired, as their connections read and change them:
 * the list and how devices reach Matter, asked as Settings → Connections opens,
 * which device the page is on, a new link, Serve's forward turned on or off,
 * renaming, unpairing one, and unpairing all but the device asking. These
 * are the switch's only ways, and a link's but one: an agent's tool has one
 * made for Matter's window and shown there; it also turns Serve, only at the
 * person's yes on Matter's card (`agent-remote-access.ts`). No command or
 * file does either. A link shows on its asker's page: its closing sheet or
 * its end hides it, and no other connection's does. The person's link is one
 * fact: every connection reads how long it has left and may end it (End
 * it). A device that opens it is let in at the card's yes.
 */
export function registerDevicesIpc(door: Answers<Devices | Confirmations>) {
  door.answer("matter.devices.snapshot", () => Devices.use((devices) => devices.view));
  door.answer("matter.devices.reach", () => Devices.use((devices) => devices.reach));
  door.read(
    "matter.devices.here",
    Effect.map(Connection, (connection) =>
      connection.kind === "device" ? connection.device : null,
    ),
  );
  door.answer("matter.devices.link", () =>
    Effect.gen(function* () {
      return yield* (yield* Devices).link(yield* Connection, onACard(yield* Confirmations));
    }),
  );
  door.answer("matter.devices.serve", (on) => Devices.use((devices) => devices.serve(on)));
  door.answer("matter.devices.hideLink", () =>
    Effect.gen(function* () {
      yield* (yield* Devices).hideLink(yield* Connection);
    }),
  );
  // Whichever computer's link the sheet shows, this computer's windows are guarded.
  door.answer("matter.devices.sheet", (id, shows) =>
    Effect.gen(function* () {
      yield* (yield* Devices).sheet(yield* Connection, id, shows);
    }),
  );
  door.answer("matter.devices.endLink", () => Devices.use((devices) => devices.endLink));
  door.answer("matter.devices.linkLeft", () =>
    Devices.use((devices) => Effect.map(devices.linkLeft, (left) => left ?? null)),
  );
  door.answer("matter.devices.unpair", (id) => Devices.use((devices) => devices.unpair(id)));
  // Never the device that asks: a page on one keeps it, Matter's window keeps none.
  door.answer("matter.devices.unpairOthers", (ids) =>
    Effect.gen(function* () {
      const connection = yield* Connection;
      return yield* (yield* Devices).unpairOthers(
        connection.kind === "device" ? connection.device : undefined,
        ids,
      );
    }),
  );
  door.answer("matter.devices.rename", (id, name) =>
    Devices.use((devices) => devices.rename(id, name)),
  );
}
