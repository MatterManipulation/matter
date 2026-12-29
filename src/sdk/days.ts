/** Midnight of the computer's day that `at` falls on. */
export const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** How many of the computer's days before `now` the one `at` falls on is.
 * Rounded, as a day the clocks change on isn't 24 hours long. */
export const daysSince = (at: number, now: number) =>
  Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
