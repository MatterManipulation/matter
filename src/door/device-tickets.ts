import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Device } from "./devices.ts";

/** How long a device's socket ticket works once bought: long enough for a
 * page to open the socket it bought it for, over a slow tailnet. */
export const DEVICE_TICKET_MS = 60_000;

/** A ticket's bytes, as it is given out. */
const TICKET_BYTES = 32;

/** The paired device a ticket was bought by, as it was let in then. */
export interface Ticketed {
  readonly device: Device;
  readonly token: string;
}

/**
 * The socket tickets paired devices bought (another computer's Matter, whose
 * page can't send this computer's cookie): one per device, a new one
 * replacing its last, good for `DEVICE_TICKET_MS` by `now`, and spent by the
 * upgrade that redeems it. What it admits is checked again at the upgrade
 * (`ticketAdmitted`): a device unpaired since it bought one gets nothing.
 * Held in memory only.
 */
export const deviceTickets = (now: () => number) => {
  const held = new Map<string, { readonly ticket: Buffer; readonly made: number } & Ticketed>();
  return {
    /** A new ticket for `paired`, in place of its last. */
    issue: (paired: Ticketed): string => {
      const ticket = randomBytes(TICKET_BYTES).toString("base64url");
      held.set(paired.device.id, { ...paired, ticket: Buffer.from(ticket), made: now() });
      return ticket;
    },
    /** Who `given` was bought by, if it is a ticket held and still good,
     * which it spends; one past its life is dropped. */
    redeem: (given: string): Ticketed | undefined => {
      const bytes = Buffer.from(given);
      for (const [id, each] of held) {
        if (bytes.length !== each.ticket.length || !timingSafeEqual(bytes, each.ticket)) continue;
        held.delete(id);
        return now() - each.made < DEVICE_TICKET_MS ? each : undefined;
      }
      return undefined;
    },
  };
};
export type DeviceTickets = ReturnType<typeof deviceTickets>;
