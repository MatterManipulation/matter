import { officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import { decodeListing } from "../src/sdk/marketplace-site.ts";
import { knownPlatforms, type QuarkPlatform } from "../src/sdk/quark-platforms.ts";
import { MATTER_SITE } from "../src/updates/site.ts";

export { LISTING_PATH } from "../src/sdk/marketplace-site.ts";

/** A quark as the Quarks page shows it. */
export interface ShelfQuark {
  url: string;
  title: string;
  summary: string;
  /** The systems it runs on; every one when absent. */
  platforms?: QuarkPlatform[];
  /** Its icon.svg as a data URL, which the page draws as a mask in its ink. */
  icon?: string;
}

/** The official marketplace's quarks, or none when its listing can't be read. */
export type Shelf = { ok: true; quarks: ShelfQuark[] } | { ok: false };

/** The quarks the official listing pins, as the page shows them: the same
 * listing Matter reads, read here unsigned, and Matter alone checks its
 * signatures before it installs anything, so the page shows tiles and a
 * request to copy. An entry this page can't read isn't shown. */
export function shelfOf(document: unknown): Shelf {
  const read = decodeListing(document, MATTER_SITE);
  if (!read.ok) return { ok: false };
  return {
    ok: true,
    quarks: read.listing.quarks.flatMap((entry) => {
      if (!entry.ok) return [];
      const { repository, summary } = entry.pin;
      return [
        {
          // What a visitor copies for Matter's agent names the repository
          // by Matter's own URL for it, never one the listing wrote.
          url: officialRepositoryUrl(repository),
          title: summary.title,
          summary: summary.summary,
          ...(summary.platforms ? { platforms: knownPlatforms(summary.platforms) } : {}),
          ...(summary.icon ? { icon: summary.icon } : {}),
        },
      ];
    }),
  };
}

/** What a visitor copies for Matter's agent to install a quark. */
export function installRequest(quark: Pick<ShelfQuark, "title" | "url">): string {
  return `Install the ${JSON.stringify(quark.title)} quark from Matter's official marketplace: ${quark.url}, repository root.`;
}
