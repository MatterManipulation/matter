import type { Standing } from "../src/contract/computers.ts";
import type { ComputerFacts } from "../src/renderer/shell/computers.ts";

/** What the page holds of each computer whose reach stands as `stands` says,
 * by its ID, as `factsAtom` keeps it. */
export const reached = (
  stands: Readonly<Record<string, Standing>>,
): Readonly<Record<string, ComputerFacts>> =>
  Object.fromEntries(Object.entries(stands).map(([id, reach]) => [id, { reach }]));
