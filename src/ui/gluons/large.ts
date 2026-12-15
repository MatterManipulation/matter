import { createContext } from "react";
import type { GluonRef } from "../../sdk/gluons.ts";

/** How a held item opens large over the conversation it is drawn in, as a
 * picture does, given by the conversation to every held item it draws. A
 * list in a quark's own window has none. */
export interface Large {
  /** The item shown large now, by `gluonKey`. */
  shown: string | undefined;
  /** Shows `gluon` large over the conversation. */
  open(gluon: GluonRef): void;
}

export const LargeContext = createContext<Large | null>(null);
