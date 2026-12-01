import * as Effect from "effect/Effect";
import type { Marketplace } from "../home/marketplaces.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import { MARKETPLACE_LIMITS, marketplaceLayout } from "../sdk/marketplace.ts";
import { type ListEntry, parseMarketplaceManifest } from "../sdk/marketplace-schema.ts";
import { gitRemoteRefusal } from "../sdk/quark-installs.ts";
import {
  EntryNeedsNewerMatter,
  EntryRefused,
  MarketplaceListNotFound,
  MarketplaceManifestInvalid,
  MarketplaceNeedsNewerMatter,
  QuarkUnlisted,
} from "./failures.ts";
import type { Repositories } from "./repositories.ts";

/** What reading a third-party marketplace list found. */
export interface ListPins {
  /** The list itself is pinned to a tag or commit: its pins never move. */
  readonly pinned: boolean;
  /** The entries in `marketplace.json`'s `quarks` array; empty when the
   * repository has no list manifest. */
  readonly entries: readonly ListEntry[];
}

/** Reads a third-party marketplace list's `marketplace.json` entries from Git.
 * With `skipPinned`, a list pinned to a tag or commit returns without reading
 * its repository, since its pins can never move. */
export const resolveListPins = Effect.fn("ListPins.resolve")(function* (
  repositories: Repositories["Service"],
  list: Marketplace,
  options?: { readonly skipPinned?: boolean },
) {
  const resolved = yield* repositories.resolve(list).pipe(
    Effect.catchIf(
      (error) => isCodedFailure(error) && error.code === "GIT_REPO_NOT_FOUND",
      (error) => {
        const { report } = problemOf(error);
        return Effect.fail(
          new MarketplaceListNotFound({
            list: list.url,
            ...(report === undefined ? {} : { report }),
          }),
        );
      },
    ),
  );
  if (options?.skipPinned && resolved.pinned)
    return { pinned: true, entries: [] as readonly ListEntry[] } satisfies ListPins;
  const snapshot = yield* repositories.at(list, resolved);
  const layout = marketplaceLayout(yield* snapshot.entries);
  if (!layout.manifest) return { pinned: resolved.pinned, entries: [] } satisfies ListPins;
  const text = yield* snapshot.read(layout.manifest, MARKETPLACE_LIMITS.textBytes);
  const parsed = parseMarketplaceManifest(text.toString("utf8"));
  if (!parsed.ok && "newer" in parsed) return yield* new MarketplaceNeedsNewerMatter({});
  if (!parsed.ok)
    return yield* new MarketplaceManifestInvalid({ url: list.url, problem: parsed.problem });
  return {
    pinned: resolved.pinned,
    entries: parsed.value.quarks ?? [],
  } satisfies ListPins;
});

/** Finds the pin in `entries` for `target`'s repository and optional folder,
 * failing coded when the list no longer pins it or its entry can't be read. */
export const pinInList = Effect.fn("ListPins.pin")(function* (
  entries: readonly ListEntry[],
  list: Marketplace,
  target: { readonly url: string; readonly path?: string; readonly title: string },
) {
  let plain = false;
  for (const entry of entries) {
    if (entry.kind === "pin" && entry.url === target.url && entry.path === target.path) {
      const refused = gitRemoteRefusal(entry.url);
      if (refused !== undefined)
        return yield* new EntryRefused({ url: entry.url, reason: refused });
      return entry;
    }
    if (entry.kind === "url" && entry.url === target.url) plain = true;
    if (entry.kind === "unknown" && entry.url === target.url)
      return yield* new EntryNeedsNewerMatter({ url: entry.url });
    if (entry.kind === "refused" && entry.url === target.url)
      return yield* new EntryRefused({ url: entry.url, reason: entry.problem });
  }
  return yield* new QuarkUnlisted({
    title: target.title,
    list: list.url,
    ...(plain ? { unpinned: true as const } : {}),
  });
});
