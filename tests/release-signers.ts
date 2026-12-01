import { generateKeyPairSync } from "node:crypto";
import type { ReleaseKeys } from "../src/updates/manifest.ts";

/** A throwaway Ed25519 pair under a key ID, made for one test file: its
 * public half as the trusted list holds it, and its private half as
 * `pnpm release` reads it. It is never written anywhere. */
export interface TestSigner {
  readonly id: string;
  readonly key: string;
  readonly pem: string;
}

export function testSigner(id: string): TestSigner {
  const pair = generateKeyPairSync("ed25519");
  return {
    id,
    key: pair.publicKey.export({ format: "jwk" }).x ?? "",
    pem: String(pair.privateKey.export({ format: "pem", type: "pkcs8" })),
  };
}

/** The trusted list a loader built with these signers holds. */
export const trustedKeys = (...signers: readonly TestSigner[]): ReleaseKeys =>
  Object.fromEntries(signers.map(({ id, key }) => [id, key]));
