import { createContext } from "react";

/** Where a part is drawn for a computer the person isn't at (another
 * computer's window here, or any computer's on a phone): what a failure
 * nobody declared says there, naming it, and how to show the log there that
 * holds its cause: a quark's own (`quark`, its ID), where a quark's handler
 * writes its bugs, else Matter's. None at the computer itself. */
export interface ComputerLog {
  readonly said: string;
  show(quark: string | null): void;
}

export const ComputerLogContext = createContext<ComputerLog | null>(null);
