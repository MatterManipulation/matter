import { generateKeyPairSync } from "node:crypto";
import { describe, expect, test } from "vitest";
import { readListing } from "../src/installer/official-listing.ts";
import {
  archiveOf,
  LISTING_SIGNED_AS,
  listingPathOf,
  marketplaceArchivePath,
} from "../src/sdk/marketplace-site.ts";
import { signDocument } from "../src/signatures.ts";

const pair = generateKeyPairSync("ed25519");
const key = {
  id: "marketplace-1",
  privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
};
const trusted = new Map([[key.id, pair.publicKey.export({ format: "jwk" }).x as string]]);

const COMMIT = "c".repeat(40);
const SITE = "https://mattermanipulation.com";
const pin = {
  url: "https://github.com/MatterManipulation/quark-draw.git",
  repository: "quark-draw",
  commit: "a".repeat(40),
  tree: "b".repeat(40),
  kit: "2026.11.21.22",
  archive: {
    url: `https://mattermanipulation.com${marketplaceArchivePath("quark-draw", "a".repeat(40))}`,
    size: 1234,
    sha256: "d".repeat(64),
  },
  summary: { id: "draw", title: "Draw", version: "0.1.1", summary: "Boards." },
  readme: true,
  screenshots: 2,
};
const ISSUED = 1_800_000_000;
const listing = {
  version: 1,
  name: "Matter",
  description: "Matter's own quarks.",
  commit: COMMIT,
  issued: ISSUED,
};
const signed = (fields: Record<string, unknown>) =>
  JSON.stringify(signDocument(fields, LISTING_SIGNED_AS, [key]));

describe("the official marketplace's listing", () => {
  test("reads a listing whose signature checks", () => {
    expect(readListing(signed({ ...listing, quarks: [pin] }), trusted, SITE)).toEqual({
      ok: true,
      listing: {
        name: "Matter",
        description: "Matter's own quarks.",
        commit: COMMIT,
        issued: ISSUED,
        quarks: [{ ok: true, pin }],
      },
    });
  });

  test("a listing from a later Matter drops what it doesn't know and keeps each entry apart", () => {
    const later = {
      ...listing,
      published: "anything a later publisher adds",
      quarks: [
        {
          ...pin,
          channel: "stable",
          archive: { ...pin.archive, mirrors: ["https://elsewhere.test/a.tar.gz"] },
          summary: { ...pin.summary, platforms: ["linux", "freebsd"], rating: 5 },
        },
        // A shape this Matter can't read: a row of its own.
        { kind: "release", url: "https://github.com/MatterManipulation/quark-next.git" },
        "https://github.com/MatterManipulation/quark-plain.git",
      ],
    };
    const read = readListing(signed(later), trusted, SITE);
    expect(read).toEqual({
      ok: true,
      listing: {
        name: "Matter",
        description: "Matter's own quarks.",
        commit: COMMIT,
        issued: ISSUED,
        quarks: [
          {
            ok: true,
            pin: { ...pin, summary: { ...pin.summary, platforms: ["linux", "freebsd"] } },
          },
          { ok: false, url: "https://github.com/MatterManipulation/quark-next.git" },
          { ok: false },
        ],
      },
    });
  });

  test("an entry that names another URL or host than its repository's own is one row, never a pin", () => {
    const elsewhere = [
      { ...pin, url: "https://example.com/quark-draw.git" },
      { ...pin, url: "https://github.com/MatterManipulation/quark-other.git" },
      { ...pin, url: "https://github.com/MatterManipulation/quark-draw" },
      { ...pin, repository: "..", url: "https://github.com/MatterManipulation/...git" },
      { ...pin, summary: { ...pin.summary, icon: 'data:image/svg+xml;base64,AAAA") red' } },
    ];
    const read = readListing(signed({ ...listing, quarks: [...elsewhere, pin] }), trusted, SITE);
    expect(read).toMatchObject({
      ok: true,
      listing: {
        quarks: [
          { ok: false, url: "https://example.com/quark-draw.git" },
          { ok: false, url: "https://github.com/MatterManipulation/quark-other.git" },
          { ok: false, url: "https://github.com/MatterManipulation/quark-draw" },
          { ok: false },
          { ok: false, url: pin.url },
          { ok: true, pin },
        ],
      },
    });
  });

  test("an entry whose archive isn't the site's own path for it, or whose name GitHub wouldn't take, is one row", () => {
    const long = "q".repeat(101);
    const entries = [
      {
        ...pin,
        archive: {
          ...pin.archive,
          url: `https://elsewhere.test${new URL(pin.archive.url).pathname}`,
        },
      },
      {
        ...pin,
        archive: {
          ...pin.archive,
          url: `${SITE}/marketplace/archives/quark-other/${pin.commit}.tar.gz`,
        },
      },
      {
        ...pin,
        repository: long,
        url: `https://github.com/MatterManipulation/${long}.git`,
        archive: {
          ...pin.archive,
          url: `${SITE}/marketplace/archives/${long}/${pin.commit}.tar.gz`,
        },
      },
    ];
    const read = readListing(signed({ ...listing, quarks: entries }), trusted, SITE);
    expect(read).toMatchObject({
      ok: true,
      listing: {
        quarks: [
          { ok: false, url: pin.url },
          { ok: false, url: pin.url },
          { ok: false, url: `https://github.com/MatterManipulation/${long}.git` },
        ],
      },
    });
  });

  test("one repository in any letter case is read at its first entry", () => {
    const shouted = {
      ...pin,
      repository: "Quark-Draw",
      url: "https://github.com/MatterManipulation/Quark-Draw.git",
      archive: {
        ...pin.archive,
        url: `${SITE}/marketplace/archives/Quark-Draw/${pin.commit}.tar.gz`,
      },
    };
    expect(
      readListing(signed({ ...listing, quarks: [pin, shouted] }), trusted, SITE),
    ).toMatchObject({ ok: true, listing: { quarks: [{ ok: true, pin }] } });
  });

  test("a repository listed twice is read at its first entry alone", () => {
    const later = {
      ...pin,
      commit: "e".repeat(40),
      archive: {
        ...pin.archive,
        url: `${SITE}${marketplaceArchivePath("quark-draw", "e".repeat(40))}`,
      },
    };
    expect(readListing(signed({ ...listing, quarks: [pin, later] }), trusted, SITE)).toMatchObject({
      ok: true,
      listing: { quarks: [{ ok: true, pin }] },
    });
  });

  test("a repository in SHA-256 reads, and a listing with no issued is refused", () => {
    const sha256 = {
      ...pin,
      commit: "a".repeat(64),
      tree: "b".repeat(64),
      archive: {
        ...pin.archive,
        url: `${SITE}${marketplaceArchivePath("quark-draw", "a".repeat(64))}`,
      },
    };
    expect(readListing(signed({ ...listing, quarks: [sha256] }), trusted, SITE)).toMatchObject({
      ok: true,
      listing: { quarks: [{ ok: true, pin: sha256 }] },
    });
    const { issued: _, ...undated } = listing;
    expect(readListing(signed({ ...undated, quarks: [] }), trusted, SITE)).toMatchObject({
      ok: false,
      kind: "invalid",
    });
  });

  test("a pin for a newer kit is read as any other: the kit is the reader's to judge", () => {
    const newer = { ...pin, kit: "2099.01.01.00" };
    const read = readListing(signed({ ...listing, quarks: [newer] }), trusted, SITE);
    expect(read).toMatchObject({ ok: true, listing: { quarks: [{ ok: true, pin: newer }] } });
  });

  test("a listing of a later version at v1's path is refused whole, as needing a newer Matter", () => {
    expect(readListing(signed({ ...listing, version: 2, quarks: [] }), trusted, SITE)).toEqual({
      ok: false,
      kind: "newer",
      report: "The listing is version 2",
    });
  });

  test("a bad signature, a missing one or an unknown key alone is refused whole", () => {
    const good = JSON.parse(signed({ ...listing, quarks: [pin] }));
    const changed = JSON.stringify({ ...good, name: "Not Matter" });
    expect(readListing(changed, trusted, SITE)).toEqual({
      ok: false,
      kind: "untrusted",
      report: "Its signature by marketplace-1 doesn't match",
    });
    const { signatures: _, ...unsigned } = good;
    expect(readListing(JSON.stringify(unsigned), trusted, SITE)).toMatchObject({
      ok: false,
      kind: "untrusted",
    });
    const stranger = JSON.stringify(
      signDocument({ ...listing, quarks: [pin] }, LISTING_SIGNED_AS, [{ ...key, id: "other-1" }]),
    );
    expect(readListing(stranger, trusted, SITE)).toEqual({
      ok: false,
      kind: "untrusted",
      report: "It is signed by no key this Matter trusts (other-1)",
    });
  });

  test("a document signed as Matter's update manifest is no listing", () => {
    const asManifest = JSON.stringify(
      signDocument({ ...listing, quarks: [] }, "matter latest.json\n", [key]),
    );
    expect(readListing(asManifest, trusted, SITE)).toMatchObject({ ok: false, kind: "untrusted" });
  });

  test("with no key set, nothing is read and the listing says so", () => {
    expect(readListing(signed({ ...listing, quarks: [pin] }), new Map(), SITE)).toEqual({
      ok: false,
      kind: "keyless",
      report: "This Matter has no key set for its marketplace's listing",
    });
  });
});

describe("the official marketplace's paths", () => {
  test("names each archive by repository and commit, and nothing else", () => {
    const path = marketplaceArchivePath("quark-draw", COMMIT);
    expect(path).toBe(`/marketplace/archives/quark-draw/${COMMIT}.tar.gz`);
    expect(archiveOf(path)).toEqual({ repository: "quark-draw", commit: COMMIT });
    for (const other of [
      `/marketplace/archives/quark-draw/${COMMIT}`,
      `/marketplace/archives/quark-draw/main.tar.gz`,
      `/marketplace/archives/../${COMMIT}.tar.gz`,
      `/marketplace/archives/a/b/${COMMIT}.tar.gz`,
      "/marketplace/head",
    ])
      expect(archiveOf(other)).toBeUndefined();
  });

  test("serves a listing of each version at its own path", () => {
    expect(listingPathOf("/marketplace/v1/listing.json")).toBe(true);
    expect(listingPathOf("/marketplace/v2/listing.json")).toBe(true);
    expect(listingPathOf("/marketplace/v1/other.json")).toBe(false);
    expect(listingPathOf("/marketplace/vx/listing.json")).toBe(false);
  });
});
