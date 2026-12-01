// The release keys Matter's loader trusts, by key ID: the public half of each
// Ed25519 key that may sign `latest.json`, as base64url, or null for one not
// made yet, which trusts nothing. `pnpm release:key --id <key ID>` writes a
// key's public half in, and only that. `pnpm package` and `pnpm release`
// refuse while any is null (`refuseUnmade`, scripts/release-files.ts). An ID
// is never given a second key. A change to this list in a loader that has
// shipped raises LOADER_VERSION (src/updates/eligible.ts), which every
// release then names as its minLoader. The loader is built with it, and alone
// checks updates against it.
import type { ReleaseKeys } from "./manifest.ts";

export const RELEASE_KEYS: ReleaseKeys = {
  "release-1": "NbzRrAOU7hyw9smkuHj0tJZ30OT2bca0ZIXimKH0YNY",
  "backup-1": "W3oJbMOHE69y8m336RKoHqSYVB6ATgjfvFjmv4Jwk1s",
};
