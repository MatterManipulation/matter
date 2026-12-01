import { createHash, generateKeyPairSync } from "node:crypto";
import { officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import {
  LISTING_SIGNED_AS,
  type ListedPin,
  marketplaceArchivePath,
} from "../src/sdk/marketplace-site.ts";
import { type SigningKey, signDocument } from "../src/signatures.ts";

/** A throwaway key pair under `id`, made for one test run: the public half
 * as Matter compiles one in, the private half as the `quarks` CI holds one. */
export const throwawayKey = (id: string) => {
  const pair = generateKeyPairSync("ed25519");
  return {
    id,
    publicKey: pair.publicKey.export({ format: "jwk" }).x as string,
    privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
};

const everyday = throwawayKey("marketplace-1");

/** The keys a test Matter checks the official listing against. */
export const TEST_KEYS: ReadonlyMap<string, string> = new Map([[everyday.id, everyday.publicKey]]);

/** When a test's listing was signed unless it says: any time will do, as
 * Matter compares it only with the listings it accepted before. */
export const ISSUED = 1_800_000_000;

/** A listing's text, signed by `keys` (the test's own key unless given). */
export const signedListing = (
  fields: Record<string, unknown>,
  keys: readonly SigningKey[] = [everyday],
) =>
  JSON.stringify(signDocument({ version: 1, issued: ISSUED, ...fields }, LISTING_SIGNED_AS, keys));

/** One listed quark's pin, its archive's size and sha256 those of `archive`. */
export const pinOf = (options: {
  address: string;
  repository: string;
  commit: string;
  tree: string;
  archive: Uint8Array;
  kit?: string;
  summary?: Partial<ListedPin["summary"]>;
}): ListedPin => ({
  url: officialRepositoryUrl(options.repository),
  repository: options.repository,
  commit: options.commit,
  tree: options.tree,
  kit: options.kit ?? "2026.11.01.20",
  archive: {
    url: `${options.address}${marketplaceArchivePath(options.repository, options.commit)}`,
    size: options.archive.length,
    sha256: createHash("sha256").update(options.archive).digest("hex"),
  },
  summary: {
    id: "greeter",
    title: "Greeter",
    version: "1.0.0",
    summary: "Says hello.",
    ...options.summary,
  },
  readme: false,
  screenshots: 0,
});
