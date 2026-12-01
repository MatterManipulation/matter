import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeOf } from "../src/updates/app-folder.ts";

/** A downloaded version's code, as a finished unpack leaves it: its folder
 * with the entry file the loader runs, `dist/desktop/main.cjs`. */
export function placeCode(home: string, version: string): void {
  const desktop = join(codeOf(home, version), "dist", "desktop");
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, "main.cjs"), `// Matter ${version}\n`);
}
