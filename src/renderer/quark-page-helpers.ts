import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { type NeedPlace, placeOf, quarkNeeds, type SaidNeed } from "../sdk/setup.ts";

/** Tabs around the settings pages. Page IDs cannot contain a colon. */
export const OVERVIEW_TAB = ":overview";

/** The first thing a quark still needs set up, with where it is set up:
 * the card in its own windows and Matter's menu offer it. */
export function firstNeed(
  quark: QuarkDescriptor,
): { place: NeedPlace; need: SaidNeed } | undefined {
  const [need] = quarkNeeds(quark.setup);
  const place = need && placeOf(need, quark.manifest);
  return need && place ? { place, need } : undefined;
}
