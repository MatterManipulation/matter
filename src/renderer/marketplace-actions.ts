import type { InstalledQuarkSummary } from "../sdk/desktop.ts";
import { kitStanding } from "../sdk/kit-version.ts";
import {
  listedSource,
  type MarketplaceQuarkView,
  type MarketplaceView,
  samePlace,
} from "../sdk/marketplace.ts";
import { runsOn } from "../sdk/quark-platforms.ts";

type MarketplaceActions =
  | { kind: "unavailable" }
  | { kind: "problem"; problem: string }
  | { kind: "conflict"; installed: InstalledQuarkSummary }
  /** The person's changed version of it is installed: its original replaces it. */
  | { kind: "changed"; installed: InstalledQuarkSummary }
  /** It is made for other systems than this one: nothing to install. */
  | { kind: "elsewhere" }
  /** It is written for a newer kit than this Matter's: nothing to install or
   * update to, and the one installed, if any, stays as it is. */
  | { kind: "newer"; installed?: InstalledQuarkSummary }
  | { kind: "install" }
  | { kind: "installed"; installed: InstalledQuarkSummary }
  | { kind: "update"; installed: InstalledQuarkSummary };

/** The row and its page use the same source identity and installation gates.
 * Versions are Git's IDs of the quark's folder: installed, and listed at the
 * commit the marketplace was read at. A version made for other systems than
 * `platform` (Node's name for this one) offers nothing to install, and an
 * installed quark stays installed; one written for a newer kit than this
 * Matter's offers neither an install nor an update. */
export function marketplaceActions(
  marketplace: MarketplaceView,
  entry: MarketplaceQuarkView,
  installed: readonly InstalledQuarkSummary[],
  platform: string,
): MarketplaceActions {
  if (marketplace.read.state !== "read") return { kind: "unavailable" };
  if ("problem" in entry) return { kind: "problem", problem: entry.problem };
  const taken = installed.find((quark) => quark.id === entry.quark.id);
  const place = listedSource(marketplace, entry);
  // The person's changed copy is offered its original only where that can
  // be installed here.
  if (
    taken?.source.kind === "folder" &&
    taken.source.upstream &&
    samePlace(taken.source.upstream, place)
  ) {
    if (!runsOn(entry.quark.platforms, platform)) return { kind: "installed", installed: taken };
    if (kitStanding(entry.quark) === "newer") return { kind: "newer", installed: taken };
    return { kind: "changed", installed: taken };
  }
  // The listed ID installed from this very place: a quark the place held
  // before, under an ID it no longer has, isn't this one.
  if (taken && (taken.source.kind !== "git" || !samePlace(taken.source, place)))
    return { kind: "conflict", installed: taken };
  const own = taken;
  if (!runsOn(entry.quark.platforms, platform))
    return own ? { kind: "installed", installed: own } : { kind: "elsewhere" };
  const changed = !own || (own.source.kind === "git" && own.source.tree !== entry.tree);
  if (changed && kitStanding(entry.quark) === "newer")
    return own ? { kind: "newer", installed: own } : { kind: "newer" };
  if (!own) return { kind: "install" };
  return changed ? { kind: "update", installed: own } : { kind: "installed", installed: own };
}
