import { createContext } from "react";

/** What a list of held items tells the conversation it is drawn in, while
 * one of its items waits for the person. */
export interface ListWaits {
  /** Its items that wait for the person, by `gluonKey`. */
  waiting: readonly string[];
  /** Whether the list is on screen. */
  onScreen: boolean;
  /** The list, which the conversation scrolls into view. */
  element: HTMLElement;
}

/** How a list of held items tells its conversation which of them wait for
 * the person, by the list's own `id`: `undefined` once none waits or the
 * list goes. A list in a quark's own window has none. */
export type TellWaits = (id: string, told: ListWaits | undefined) => void;

export const WaitsContext = createContext<TellWaits | null>(null);
