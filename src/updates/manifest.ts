import { createHash } from "node:crypto";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { DATE_VERSION } from "../sdk/date-version.ts";
import { issuesText, problemText } from "../sdk/errors.ts";
import { urlSchema } from "../sdk/url-schema.ts";
import { signDocument, verifyDocument } from "../signatures.ts";

/** The most of `latest.json` Matter reads: a small document. */
export const MANIFEST_MAX_BYTES = 16 * 1024;
/** The largest file Matter downloads, an archive or an installer: a
 * manifest naming a larger one is still read, and its release offered where
 * it can be (`check.ts`). */
export const DOWNLOAD_MAX_BYTES = 2 * 1024 ** 3;

/** A file a release puts on the site: where it is, its size and its sha256. */
export const releaseFileSchema = Schema.Struct({
  url: urlSchema(true),
  size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type ReleaseFile = typeof releaseFileSchema.Type;

/** A whole number a manifest says of the code it names. */
const count = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }));

/** What `<site>/updates/<platform>/latest.json` says of the newest Matter:
 * its version, the platform it was built for (`${process.platform}-${process.arch}`),
 * the Electron major, the lowest loader it runs under (`LOADER_VERSION`,
 * `eligible.ts`), the home formats it opens, from `minHomeFormat` to the
 * `homeFormat` it writes, and its archive. Fields a later release adds are
 * signed with the rest and left out here: every app built with this schema
 * keeps it, so a field it requires could never change shape (`installer.ts`
 * reads `app`). */
export const manifestSchema = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(DATE_VERSION)),
  platform: Schema.String.check(Schema.isBetweenCodePoints(1, 64)),
  electron: count,
  minLoader: count,
  homeFormat: count,
  minHomeFormat: count,
  archive: releaseFileSchema,
});
export type Manifest = typeof manifestSchema.Type;

/** The release keys a loader trusts, by key ID: each one's Ed25519 public
 * half as `pnpm release:key` writes it (32 bytes, base64url), or null for
 * one not made yet, which trusts nothing (`release-keys.ts`). */
export type ReleaseKeys = Readonly<Record<string, string | null>>;

/** A key a release is signed with: its ID in the trusted list, and its
 * private half in PEM. */
export interface Signer {
  readonly id: string;
  readonly pem: string;
}

/** What a signature is over, so it can never be taken for another document's:
 * the shared rule's prefix for `latest.json` (`src/signatures.ts`). */
const SIGNED_AS = "matter latest.json\n";

/** A refusal of what was downloaded: the person sees nothing of it, and Matter's log says why. */
export class DownloadUntrusted extends matterFailure<DownloadUntrusted>()("UPDATE_UNTRUSTED", {
  fields: { report: Schema.String },
  message: "The update Matter downloaded isn't one it can trust",
}) {}
export const untrusted = (report: string) => new DownloadUntrusted({ report });

/** `latest.json` as `pnpm release` writes it: the fields, those a later
 * release added among them, and `signatures`, one by each key given, over
 * every field but itself (`signDocument`). */
export function signManifest(
  fields: Manifest & Record<string, unknown>,
  signers: readonly Signer[],
): string {
  if (signers.length === 0) throw new Error("A release is signed by at least one key");
  const signed = signDocument(
    fields,
    SIGNED_AS,
    signers.map(({ id, pem }) => ({ id, privateKeyPem: pem })),
  );
  return `${JSON.stringify(signed, null, 2)}\n`;
}

/** `latest.json`'s manifest once it checks with `keys`, the release keys
 * the loader was built with; UPDATE_UNTRUSTED otherwise. The signature rule
 * is the one Matter's documents share (`verifyDocument`): `signatures` maps
 * key IDs to signatures, one to eight of them; it is trusted when a key of
 * `keys` signed it, and any of `keys` whose signature doesn't check refuses
 * it whole. An ID `keys` doesn't hold, a key not made yet among them, is
 * passed over, whatever it holds. */
export function verifyManifest(text: string, keys: ReleaseKeys): Manifest {
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) throw untrusted("latest.json is too large");
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw untrusted(`latest.json isn't JSON: ${problemText(error)}`);
  }
  const trusted = new Map(
    Object.entries(keys).filter((entry): entry is [string, string] => entry[1] !== null),
  );
  const verified = verifyDocument(document, SIGNED_AS, trusted);
  if (!verified.ok) throw untrusted(`latest.json: ${verified.reason}`);
  const decoded = Schema.decodeUnknownResult(manifestSchema)(verified.fields);
  if (Result.isFailure(decoded))
    throw untrusted(`latest.json doesn't fit its format: ${issuesText(decoded.failure)}`);
  if (decoded.success.minHomeFormat > decoded.success.homeFormat)
    throw untrusted("latest.json doesn't fit its format: minHomeFormat is above homeFormat");
  return decoded.success;
}

/** Which feed a signed manifest's text was released to, by its signed
 * `channel`, which stays out of `manifestSchema` as every loader keeps it:
 * none is Stable's `latest.json`, `"test"` a test build's `test.json`, and
 * anything else, or text that isn't a JSON object, neither. A check takes a
 * manifest only from the feed it names (`check.ts`), so a test build signed
 * with the release keys never passes as Stable. */
export function manifestChannel(text: string): "stable" | "test" | "unknown" {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return "unknown";
  }
  if (document === null || typeof document !== "object" || Array.isArray(document))
    return "unknown";
  const { channel } = document as { channel?: unknown };
  if (channel === undefined) return "stable";
  return channel === "test" ? "test" : "unknown";
}

/** Checks a file's bytes as they are read once, from the one open file they
 * are unpacked or copied from, so what is checked is what is used. */
export interface ArchiveCheck {
  update(chunk: Uint8Array): void;
  /** Refuses, UPDATE_UNTRUSTED, bytes whose size or sha256 isn't the manifest's. */
  finish(): void;
}

/** The check of a manifest's archive, against the size and sha256 its
 * verified manifest says. */
export const archiveCheck = (manifest: Manifest): ArchiveCheck => fileCheck(manifest.archive);

export function fileCheck(file: Pick<ReleaseFile, "size" | "sha256">): ArchiveCheck {
  const hash = createHash("sha256");
  let size = 0;
  return {
    update(chunk) {
      size += chunk.length;
      if (size <= file.size) hash.update(chunk);
    },
    finish() {
      if (size !== file.size)
        throw untrusted(`The file is ${size} bytes, not the ${file.size} it should be`);
      const found = hash.digest("hex");
      if (found !== file.sha256)
        throw untrusted(`The file's sha256 is ${found}, not ${file.sha256}`);
    },
  };
}
