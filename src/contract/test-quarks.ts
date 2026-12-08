import { OFFICIAL_MARKETPLACE, officialRepository } from "../sdk/marketplace.ts";

/** Whether `url` is the canonical lowercase URL of one of Matter's own quark
 * repositories (excluding Matter's marketplace and Matter itself). */
export function isOfficialQuarkRepository(url: string): boolean {
  const name = officialRepository(url);
  return (
    name !== undefined &&
    name === name.toLowerCase() &&
    name !== OFFICIAL_MARKETPLACE.repository &&
    name !== "matter"
  );
}
