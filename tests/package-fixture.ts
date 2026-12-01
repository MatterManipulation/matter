import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { QUARK_FILE } from "../src/sdk/build/source-manifest.ts";
import type { QuarkManifest } from "../src/sdk/contracts.ts";
import { KIT } from "../src/sdk/kit-version.ts";

/** Writes a built package with a backend and a UI, as the build lays one out,
 * whose quark.json says `fields` over a small default manifest. */
export async function writePackage(directory: string, fields: Partial<QuarkManifest> = {}) {
  await mkdir(join(directory, QUARK_PACKAGE.directory), { recursive: true });
  await writeFile(join(directory, QUARK_PACKAGE.backend.entry), "{}\n");
  await writeFile(join(directory, QUARK_PACKAGE.renderer), "export default {};\n");
  await writeFile(join(directory, QUARK_PACKAGE.styles), ".sample {}\n");
  await writeFile(join(directory, QUARK_PACKAGE.icon), "<svg/>\n");
  const id = fields.id ?? "sample";
  const manifest: QuarkManifest = {
    id,
    title: fields.title ?? id,
    version: "1.0.0",
    kit: KIT,
    backend: QUARK_PACKAGE.backend,
    renderer: QUARK_PACKAGE.renderer,
    styles: [QUARK_PACKAGE.styles],
    window: { width: 600, height: 400 },
    views: {
      main: {
        title: "Main",
        params: { type: "object", properties: {}, additionalProperties: false },
      },
    },
    icon: QUARK_PACKAGE.icon,
    description: `${id} documentation`,
    operations: [],
    ...fields,
  };
  await writeFile(join(directory, QUARK_FILE), `${JSON.stringify(manifest)}\n`);
}

/** Changes a built package's manifest in place, valid or not. */
export async function editPackage(
  directory: string,
  change: (manifest: Record<string, unknown>) => Record<string, unknown>,
) {
  const file = join(directory, QUARK_FILE);
  await writeFile(file, `${JSON.stringify(change(JSON.parse(await readFile(file, "utf8"))))}\n`);
}
