import { createPrivateKey, sign } from "node:crypto";
import { expect, test } from "vitest";
import { installerOf } from "../src/updates/installer.ts";
import {
  type Manifest,
  manifestChannel,
  signManifest,
  verifyManifest,
} from "../src/updates/manifest.ts";
import { testSigner, trustedKeys } from "./release-signers.ts";

const release = testSigner("release-1");
const backup = testSigner("backup-1");
const stranger = testSigner("release-9");
/** A loader built with the two keys. */
const keys = trustedKeys(release, backup);

const manifest: Manifest = {
  version: "2026.11.10.01",
  platform: "darwin-arm64",
  electron: 45,
  minLoader: 1,
  homeFormat: 1,
  minHomeFormat: 1,
  archive: { url: "https://example.test/archive", size: 1, sha256: "a".repeat(64) },
};

/** What the loader says of `text`: the manifest, or its refusal's report. */
function verdict(text: string, trusted = keys): Manifest | string {
  try {
    return verifyManifest(text, trusted);
  } catch (error) {
    expect(error).toMatchObject({ code: "UPDATE_UNTRUSTED" });
    return String((error as { detail?: { report?: string } }).detail?.report);
  }
}

/** `signatures` replaced by `map`, the fields as signed. */
const withSignatures = (text: string, map: unknown) =>
  JSON.stringify({ ...JSON.parse(text), signatures: map });
const signaturesOf = (text: string): Record<string, string> => JSON.parse(text).signatures;

test("a manifest is trusted by one good signature of a known key, or two", () => {
  expect(verdict(signManifest(manifest, [release]))).toEqual(manifest);
  expect(verdict(signManifest(manifest, [backup]))).toEqual(manifest);
  const both = signManifest(manifest, [release, backup]);
  expect(Object.keys(signaturesOf(both)).sort()).toEqual(["backup-1", "release-1"]);
  expect(verdict(both)).toEqual(manifest);
});

test("an unknown key ID is ignored, whatever it holds, beside a good signature", () => {
  const signed = signManifest(manifest, [release, stranger]);
  expect(verdict(signed)).toEqual(manifest);
  const odd = withSignatures(signed, { ...signaturesOf(signed), "later-scheme": { alg: "x" } });
  expect(verdict(odd)).toEqual(manifest);
  // Unknown alone trusts nothing.
  expect(verdict(signManifest(manifest, [stranger]))).toMatch(/no key this Matter trusts/);
});

test("a known key ID with a bad signature refuses the whole manifest, a good one beside it too", () => {
  // backup-1's ID, signed by another key.
  const forged = signManifest(manifest, [release, { ...stranger, id: "backup-1" }]);
  expect(verdict(forged)).toMatch(/backup-1/);
  const malformed = withSignatures(signManifest(manifest, [release]), {
    ...signaturesOf(signManifest(manifest, [release])),
    "backup-1": "not a signature",
  });
  expect(verdict(malformed)).toMatch(/backup-1/);
  const notText = withSignatures(signManifest(manifest, [release]), {
    ...signaturesOf(signManifest(manifest, [release])),
    "backup-1": 7,
  });
  expect(verdict(notText)).toMatch(/backup-1/);
});

test("a key the loader lists but has no public half for is no key", () => {
  const signed = signManifest(manifest, [release, { ...stranger, id: "backup-1" }]);
  expect(verdict(signed, { "release-1": release.key, "backup-1": null })).toEqual(manifest);
  expect(verdict(signManifest(manifest, [release]), { "release-1": null })).toMatch(
    /no key this Matter trusts/,
  );
});

test("no signatures, an empty map, or more than eight are refused", () => {
  const signed = signManifest(manifest, [release]);
  const { signatures: _, ...unsigned } = JSON.parse(signed);
  expect(verdict(JSON.stringify(unsigned))).toMatch(/no signatures/);
  expect(verdict(withSignatures(signed, {}))).toMatch(/no signatures/);
  expect(verdict(withSignatures(signed, [signaturesOf(signed)["release-1"]]))).toMatch(
    /no signatures/,
  );
  const eight = Object.fromEntries(
    Array.from({ length: 7 }, (_, at) => [`other-${at}`, "x"]).concat([
      ["release-1", signaturesOf(signed)["release-1"] ?? ""],
    ]),
  );
  expect(verdict(withSignatures(signed, eight))).toEqual(manifest);
  const nine = { ...eight, "other-7": "x" };
  expect(verdict(withSignatures(signed, nine))).toMatch(/more than 8 signatures/);
});

test("signatures are over the same bytes as before, and a manifest signed the old way, one `signature`, is refused", () => {
  const { signatures: _, ...fields } = JSON.parse(signManifest(manifest, [release]));
  const bytes = Buffer.from(`matter latest.json\n${canonical(fields)}`, "utf8");
  const signature = sign(null, bytes, createPrivateKey(release.pem)).toString("base64");
  expect(verdict(JSON.stringify({ ...fields, signatures: { "release-1": signature } }))).toEqual(
    manifest,
  );
  expect(verdict(JSON.stringify({ ...fields, signature }))).toMatch(/no signatures/);
});

test("every field but `signatures` is signed: one changed or added after signing refuses it, one signed with the rest is kept out of the manifest", () => {
  const signed = JSON.parse(signManifest(manifest, [release]));
  expect(verdict(JSON.stringify({ ...signed, version: "2026.12.31.23" }))).toMatch(/release-1/);
  expect(verdict(JSON.stringify({ ...signed, later: true }))).toMatch(/release-1/);
  expect(verdict(signManifest({ ...manifest, later: { field: 1 } }, [release]))).toEqual(manifest);
});

test("platform, minLoader and minHomeFormat are required, and minHomeFormat is at most homeFormat", () => {
  for (const field of ["platform", "minLoader", "minHomeFormat"] as const) {
    const { [field]: _, ...without } = manifest;
    expect(verdict(signManifest(without as Manifest, [release]))).toMatch(field);
  }
  expect(
    verdict(signManifest({ ...manifest, minHomeFormat: 3, homeFormat: 2 }, [release])),
  ).toMatch(/minHomeFormat/);
  expect(verdict(signManifest({ ...manifest, minLoader: 0 }, [release]))).toMatch(/minLoader/);
});

test("an archive larger than Matter downloads is still read: the limit is the download's", () => {
  const large = { ...manifest.archive, size: 3 * 1024 ** 3 };
  expect(verdict(signManifest({ ...manifest, archive: large }, [release]))).toEqual({
    ...manifest,
    archive: large,
  });
  expect(verdict(signManifest({ ...manifest, archive: { ...large, size: 0 } }, [release]))).toMatch(
    /archive\.size/,
  );
});

test("signed release and installer URLs retain their historical whitespace conversion", () => {
  for (const url of [" https://example.test/archive ", "https://exa\tmple.test/ar\nchive\r"]) {
    const file = { ...manifest.archive, url };
    const signed = signManifest({ ...manifest, archive: file, app: file }, [release]);
    expect(verifyManifest(signed, keys).archive.url).toBe(manifest.archive.url);
    expect(installerOf(signed)?.url).toBe(manifest.archive.url);
  }
  for (const url of [
    "https:example.test/archive",
    "https:/example.test/archive",
    "ht\ntps://example.test/archive",
  ]) {
    const file = { ...manifest.archive, url };
    const signed = signManifest({ ...manifest, archive: file, app: file }, [release]);
    expect(() => verifyManifest(signed, keys)).toThrow();
    expect(installerOf(signed)).toBeUndefined();
  }
});

test("signed manifest refusals identify the failing field", () => {
  for (const [fields, field] of [
    [{ ...manifest, electron: 0 }, "electron"],
    [{ ...manifest, version: "typo" }, "version"],
    [{ ...manifest, archive: { ...manifest.archive, sha256: "typo" } }, "archive.sha256"],
  ] as const) {
    expect(verdict(signManifest(fields, [release]))).toContain(`${field}:`);
  }
});

/** JSON with every object's keys in order, as the release signs it. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

test("a manifest's signed channel: none is Stable, test a test build's, anything else neither", () => {
  expect(manifestChannel(signManifest(manifest, [release]))).toBe("stable");
  expect(manifestChannel(signManifest({ ...manifest, channel: "test" }, [release]))).toBe("test");
  expect(manifestChannel(signManifest({ ...manifest, channel: "stable" }, [release]))).toBe(
    "unknown",
  );
  expect(manifestChannel(signManifest({ ...manifest, channel: null }, [release]))).toBe("unknown");
  expect(manifestChannel("[]")).toBe("unknown");
  expect(manifestChannel("{not json")).toBe("unknown");
  // Signed with the rest: a channel added after signing refuses the manifest.
  const added = JSON.stringify({
    ...JSON.parse(signManifest(manifest, [release])),
    channel: "test",
  });
  expect(verdict(added)).toMatch(/signature/);
});
