import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import { officialRepositoryUrl } from "../src/sdk/marketplace.ts";
import {
  LISTING_SIGNED_AS,
  type ListedPin,
  marketplaceArchivePath,
} from "../src/sdk/marketplace-site.ts";
import { type SigningKey, signDocument } from "../src/signatures.ts";
import { sourceOnly } from "./temp-folder.ts";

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

/** The Greeter's own repository made in `folder`, nothing committed yet:
 * `publish` commits all it holds and answers the commit, and `pack` packs one
 * as `git archive` does, under one top folder. */
export async function greeterRepository(folder: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", folder]);
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  const publish = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const pack = (commit: string) =>
    new Uint8Array(
      execFileSync("git", [
        "-C",
        folder,
        "-c",
        "core.autocrlf=false",
        "archive",
        "--format=tar.gz",
        `--prefix=quark-greeter-${commit}/`,
        commit,
      ]),
    );
  return { git, publish, pack };
}
