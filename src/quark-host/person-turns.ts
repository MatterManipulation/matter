import type { ConfirmationDecision } from "../sdk/confirmations.js";

/** Hears a call's turns with the person: `asking` when a confirmation of it
 * opens while none is open, with what its agent may read while they decide,
 * and how they answered once none is. */
export type PersonTurns = (turn: "asking" | ConfirmationDecision, toRead?: ToRead) => void;
/** What an agent may read while the person decides on its call: the task the
 * call becomes names it in its answers until it ends. */
export interface ToRead {
  folder: string;
}
