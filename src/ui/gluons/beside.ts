import { createContext } from "react";
import type { GluonRef } from "../../sdk/gluons.ts";

/** How a held item opens beside the conversation it is drawn in, given by
 * the conversation to every held item it draws: in its message box, its
 * messages and its calls' answers. A window with a place of its own beside
 * the conversation gives its own (`AgentConversation`'s `beside`). A list in
 * a quark's own window has none. */
export interface Beside {
  /** The item shown beside now, by `gluonKey`. */
  shown: string | undefined;
  /** Shows `gluon` beside the conversation, in place of what was there. */
  open(gluon: GluonRef): void;
}

export const BesideContext = createContext<Beside | null>(null);
