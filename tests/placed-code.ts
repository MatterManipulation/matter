import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeOf, manifestFile } from "../src/updates/app-folder.ts";
import type { Needs } from "../src/updates/eligible.ts";
import { signManifest } from "../src/updates/manifest.ts";
import type { TestSigner } from "./release-signers.ts";

/** A downloaded version's code, as a finished unpack leaves it: its folder
 * with the entry file the loader runs, `dist/desktop/main.cjs`. */
export function placeCode(home: string, version: string): void {
  const desktop = join(codeOf(home, version), "dist", "desktop");
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, "main.cjs"), `// Matter ${version}\n`);
}

/** The same, with the manifest that says what it needs, signed by `signer`. */
export function placeSigned(home: string, code: Needs, signer: TestSigner): void {
  placeCode(home, code.version);
  const archive = { url: "https://example.test/a.tar.gz", size: 10, sha256: "0".repeat(64) };
  writeFileSync(manifestFile(home, code.version), signManifest({ ...code, archive }, [signer]));
}
