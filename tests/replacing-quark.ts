import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installQuark } from "./home.ts";
import { installerIn } from "./installer-services.ts";
import { writePackage } from "./package-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A home holding `sample` from one folder, and another folder holding a
 * quark of that ID, which an agent asks to replace it with. */
export async function replacing() {
  const root = await tempFolder("replacing");
  const home = join(root, "home");
  const installed = join(root, "installed");
  await writePackage(installed);
  await installQuark(home, installed, { source: { kind: "folder", path: installed } });
  const folder = join(root, "replacement");
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "sample",
      title: "Sample",
      description: "Its replacement.",
      version: "2.0.0",
      kit: "2026.11.30.05",
    }),
  );
  await writeFile(join(folder, "src/index.ts"), "");
  const installer = installerIn(home);
  return { folder, installer };
}
