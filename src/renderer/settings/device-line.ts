import type { PairedDevice } from "../../sdk/devices.ts";

/** Midnight of the computer's day that `at` falls on. */
const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** How many of the computer's days ago `at` was: "today", "yesterday",
 * "3 days ago". */
const daysAgo = (at: number, now: number) => {
  const days = Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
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
