import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * One window's ticket to the door: a new one replaces the last, and the
 * upgrade that redeems it spends it. It has no clock: a page that is slow to
 * connect is still let in, and its ticket opens nothing a second time.
 */
export const ticketSlot = <A>() => {
  let held: { readonly ticket: Buffer; readonly admits: A } | undefined;
  return {
    /** A new ticket, which admits `admits` once, in place of the last. */
    issue: (admits: A): string => {
      const ticket = randomBytes(32);
      held = { ticket: Buffer.from(ticket.toString("base64url")), admits };
      return held.ticket.toString();
    },
    /** What `given` admits, if it is the ticket held now, which it spends. */
    redeem: (given: string): A | undefined => {
      const now = held;
      const bytes = Buffer.from(given);
      if (!now || bytes.length !== now.ticket.length || !timingSafeEqual(bytes, now.ticket))
        return undefined;
      held = undefined;
      return now.admits;
    },
  };
};
