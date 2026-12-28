import { dayOf, daysSince } from "../../sdk/clock.ts";
import type { PairedDevice } from "../../sdk/devices.ts";

/** How many of the computer's days ago `at` was: "today", "yesterday",
 * "3 days ago". */
const daysAgo = (at: number, now: number) => {
  const days = daysSince(at, now);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};

/** What a paired device's row says under its name, when it isn't this
 * device or connected: when it was last used, or that it wasn't since the
 * day it paired. */
export const deviceLine = ({ paired, used }: PairedDevice, now: number): string => {
  if (used !== undefined && dayOf(used) > dayOf(paired)) return `Last used ${daysAgo(used, now)}`;
  return dayOf(paired) === dayOf(now)
    ? "Paired today"
    : `Paired ${daysAgo(paired, now)}, never used since`;
};
