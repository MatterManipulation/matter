import { join } from "node:path";
import { expect, test } from "vitest";
import { installQuark } from "./home.ts";
import { writePackage } from "./package-fixture.ts";
import { snapshotOn } from "./quarks-snapshot.ts";
import { tempFolder } from "./temp-folder.ts";

async function bundle(root: string, id: string) {
  await writePackage(join(root, id), { id, title: `${id} quark`, description: `What ${id} does` });
}

test("the Quarks page lists installed quarks with their summaries and icons", async () => {
  const root = await tempFolder("quarks");
  const home = join(root, "home");
  await bundle(join(root, "built"), "sample");
  expect((await snapshotOn(home)).installed).toEqual([]);

  await installQuark(home, join(root, "built", "sample"));
  const installed = await snapshotOn(home);
  expect(installed.installed).toMatchObject([
    { id: "sample", enabled: true, summary: "What sample does" },
  ]);
  expect(installed.installed[0]?.icon).toMatch(/^data:image\/svg\+xml;base64,/);
});
