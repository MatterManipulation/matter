import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { stripObject } from "./build/strip-object.ts";
import { DATE_VERSION } from "./date-version.ts";
import { issuesText } from "./errors.ts";
import { MARKETPLACE_LIMITS, officialRepositoryUrl } from "./marketplace.ts";

// Matter's own marketplace as Matter's site serves it: the listing, which
// the `quarks` repository's CI signs and publishes, and one archive of each
// listed commit. The Worker only serves them; Matter and the site's Quarks
// page read the listing. The two paths and the v1 listing's fields are
// frozen: a breaking change gets a listing of its own at `/marketplace/v2/`,
// and v1 keeps being served for the Matters that read it.

/** Where the listing every Matter of this version reads is. */
export const LISTING_PATH = "/marketplace/v1/listing.json";

/** What the listing's signatures are over, so they can never be taken for
 * another document's, Matter's update manifest among them. */
export const LISTING_SIGNED_AS = "matter marketplace listing\n";

/** The most of a listing Matter reads: an icon of each quark at its bound. */
export const LISTING_MAX_BYTES = 8 * 1024 * 1024;

/** The most an archive may be: what Matter downloads of one. */
export const ARCHIVE_MAX_BYTES = 128 * 1024 * 1024;

/** The most quarks a listing holds. */
const LISTED_MAX = 1000;

const ARCHIVES = "/marketplace/archives/";
/** A repository's name as GitHub takes one: at most 100 ASCII letters,
 * digits, `.`, `-` and `_` (GitHub Docs, "Creating a new repository"). */
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;
/** A Git object's ID: SHA-1's 40 hex digits, or SHA-256's 64. */
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const ARCHIVE = /^([\w.-]+)\/([0-9a-f]{40}(?:[0-9a-f]{24})?)\.tar\.gz$/;
/** An icon as a data URL of base64 alone: nothing in it can leave a CSS
 * `url("…")` or an attribute it is drawn in. */
const SVG_ICON = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/;
const LISTING = /^\/marketplace\/v[1-9]\d{0,3}\/listing\.json$/;

/** Where the archive of one listed repository at one commit is: written once
 * and never changed. */
export const marketplaceArchivePath = (repository: string, commit: string) =>
  `${ARCHIVES}${repository}/${commit}.tar.gz`;

/** The repository and commit an archive's path names; undefined for any other path. */
export function archiveOf(pathname: string): { repository: string; commit: string } | undefined {
  if (!pathname.startsWith(ARCHIVES)) return undefined;
  const [, repository, commit] = ARCHIVE.exec(pathname.slice(ARCHIVES.length)) ?? [];
  return repository && commit && repository !== "." && repository !== ".."
    ? { repository, commit }
    : undefined;
}

/** Whether `pathname` is a listing's: v1's, or a later version's. */
export const listingPathOf = (pathname: string) => LISTING.test(pathname);

const text = (max: number) =>
  Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(max));
const hex = (pattern: RegExp) => Schema.String.check(Schema.isPattern(pattern));

/** One listed quark: its repository at the commit its pin names, the archive
 * of that commit, and what its tile shows. `platforms` are open strings, so a
 * system a later Matter adds reads here too. */
const listedPinSchema = stripObject(
  Schema.Struct({
    url: text(2048),
    repository: hex(REPOSITORY),
    commit: hex(OBJECT_ID),
    tree: hex(OBJECT_ID),
    kit: hex(DATE_VERSION),
    archive: stripObject(
      Schema.Struct({
        url: text(2048),
        size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ARCHIVE_MAX_BYTES })),
        sha256: hex(/^[0-9a-f]{64}$/),
      }),
    ),
    summary: stripObject(
      Schema.Struct({
        id: text(64),
        title: text(60),
        version: text(64),
        summary: text(1024),
        platforms: Schema.optional(Schema.Array(text(32)).check(Schema.isMaxLength(32))),
        icon: Schema.optional(
          Schema.String.check(Schema.isPattern(SVG_ICON)).check(
            Schema.isMaxLength(MARKETPLACE_LIMITS.iconBytes * 2),
          ),
        ),
      }),
    ),
    readme: Schema.Boolean,
    screenshots: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: MARKETPLACE_LIMITS.screenshots }),
    ),
  }),
);
export type ListedPin = typeof listedPinSchema.Type;

const listingSchema = stripObject(
  Schema.Struct({
    version: Schema.Literal(1),
    name: text(60),
    description: Schema.optional(text(200)),
    commit: hex(OBJECT_ID),
    /** When it was signed, in whole UTC seconds: a Matter refuses one older
     * than the newest it accepted. */
    issued: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    quarks: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(LISTED_MAX)),
  }),
);

/** A listed quark this Matter reads, or one it can't, by its URL where it
 * says one: written for a later Matter, which shows as one row. */
type ListingEntry = { ok: true; pin: ListedPin } | { ok: false; url?: string };

export interface Listing {
  name: string;
  description?: string;
  /** The commit of the `quarks` repository the listing was published from. */
  commit: string;
  /** When it was signed, in whole UTC seconds. */
  issued: number;
  quarks: ListingEntry[];
}

/** Why a listing isn't read: no key is set to check it with, its
 * signatures don't check, it is of a later version, or its fields don't fit. */
export type ListingRefusal = {
  ok: false;
  kind: "keyless" | "untrusted" | "newer" | "invalid";
  report: string;
};

/** One entry: a pin only when the whole of it is what Matter reaches it by:
 * one of Matter's repositories under that repository's own URL, and its
 * archive at `address`, the site's, under the path its repository and
 * commit make. Any other is one row this Matter can't read, so no later
 * read, cached or not, meets an entry that wasn't checked here. */
const entryOf =
  (address: string) =>
  (raw: unknown): ListingEntry => {
    const decoded = Schema.decodeUnknownResult(listedPinSchema)(raw);
    if (Result.isSuccess(decoded)) {
      const pin = decoded.success;
      const named = pin.repository !== "." && pin.repository !== "..";
      if (
        named &&
        pin.url === officialRepositoryUrl(pin.repository) &&
        pin.archive.url === `${address}${marketplaceArchivePath(pin.repository, pin.commit)}`
      )
        return { ok: true, pin };
    }
    const url =
      raw !== null && typeof raw === "object" && "url" in raw && typeof raw.url === "string"
        ? raw.url
        : undefined;
    return url === undefined ? { ok: false } : { ok: false, url };
  };

/** Each repository once, at its first entry: a later one naming it again,
 * in any letter case, as GitHub's names are, is dropped. */
const firsts = (entries: readonly ListingEntry[]) => {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (!entry.ok) return true;
    const identity = entry.pin.repository.toLowerCase();
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
};

/** A listing's fields, signatures aside, as Matter and the site's Quarks
 * page read them, for the site at `address`: fields a later publisher adds
 * are dropped, and each entry is read on its own. */
export function decodeListing(
  fields: unknown,
  address: string,
): { ok: true; listing: Listing } | ListingRefusal {
  const version =
    fields !== null && typeof fields === "object" && "version" in fields
      ? fields.version
      : undefined;
  if (typeof version === "number" && Number.isInteger(version) && version > 1)
    return { ok: false, kind: "newer", report: `The listing is version ${version}` };
  const decoded = Schema.decodeUnknownResult(listingSchema)(fields);
  if (Result.isFailure(decoded))
    return { ok: false, kind: "invalid", report: issuesText(decoded.failure) };
  const { name, description, commit, issued, quarks } = decoded.success;
  return {
    ok: true,
    listing: {
      name,
      ...(description === undefined ? {} : { description }),
      commit,
      issued,
      quarks: firsts(quarks.map(entryOf(address))),
    },
  };
}
