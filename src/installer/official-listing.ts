import {
  decodeListing,
  LISTING_SIGNED_AS,
  type Listing,
  type ListingRefusal,
} from "../sdk/marketplace-site.ts";
import { verifyDocument } from "../signatures.ts";

/** The listing `text` says, once its signatures check against `trusted`,
 * the listing's public keys by ID, as the site at `address` serves it. With
 * none set, nothing is trusted and nothing is read. */
export function readListing(
  text: string,
  trusted: ReadonlyMap<string, string>,
  address: string,
): { ok: true; listing: Listing } | ListingRefusal {
  if (!trusted.size)
    return {
      ok: false,
      kind: "keyless",
      report: "This Matter has no key set for its marketplace's listing",
    };
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false, kind: "invalid", report: "The listing isn't JSON" };
  }
  const verified = verifyDocument(document, LISTING_SIGNED_AS, trusted);
  if (!verified.ok) return { ok: false, kind: "untrusted", report: verified.reason };
  return decodeListing(verified.fields, address);
}

/** The public keys the official marketplace's listing may be signed with,
 * by ID, each Ed25519's 32 bytes in base64url: `marketplace-1`, which the
 * `quarks` repository's CI signs with, and `backup-1`, kept offline. Never
 * Matter's release key. A key unset here is trusted by no Matter built from
 * this; with neither set, the official marketplace reads nothing and says
 * its key isn't set. */
const MARKETPLACE_KEYS: Readonly<Record<"marketplace-1" | "backup-1", string | null>> = {
  "marketplace-1": "9bs4MiAqAU-QOdhtGriCuzTi3RLTGpGZ5CQ-95eSaFk",
  "backup-1": "W3oJbMOHE69y8m336RKoHqSYVB6ATgjfvFjmv4Jwk1s",
};

/** The keys this Matter checks the official listing against. */
export const LISTING_KEYS: ReadonlyMap<string, string> = new Map(
  Object.entries(MARKETPLACE_KEYS).flatMap(([id, key]) => (key === null ? [] : [[id, key]])),
);
