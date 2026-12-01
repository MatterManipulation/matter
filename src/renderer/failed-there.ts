import { isIpcFailure } from "../sdk/ipc-failure.ts";

/** What a failure nobody declared says, from a computer the person isn't at:
 * its cause is in that computer's log, not this one's. */
export const wentWrongOn = (name: string) => `Something went wrong on ${name}.`;

/**
 * A request's failure from a computer the person isn't at, named `name()` as
 * it is named now: one nobody
 * declared (no code, or `UNEXPECTED`) names that computer, whose log holds
 * its cause, and reads as `UNEXPECTED`, so a notice offers that log; any
 * other, a coded failure's own words among them, is as it came.
 */
export const failedThere =
  (name: () => string) =>
  (cause: unknown): unknown =>
    isIpcFailure(cause) && (cause.code === undefined || cause.code === "UNEXPECTED")
      ? { ...cause, code: "UNEXPECTED", message: wentWrongOn(name()) }
      : cause;
