// The starter and the examples type-check and pass their tests in the workshop.

import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { EXAMPLES, testQuarks, tool, workshop } from "./workshop-fixture.ts";

test("the workshop holds the starter and the examples, which type-check there", async () => {
  const { folder, failures } = await workshop();
  expect(failures).toEqual([]);
  expect((await readdir(join(folder, "examples"))).filter((name) => !name.startsWith("."))).toEqual(
    EXAMPLES,
  );
  // Every example with code, against Matter's packages and the example provider's
  // contract. Not the quark Matter ships: its own tests run where it lives.
  // Run in small batches so a 4-vCPU runner isn't saturated by 13 concurrent tsc processes.
  const typed = EXAMPLES.filter(
    (name) => name !== "theme" && name !== "appearance" && name !== "skills",
  );
  for (let i = 0; i < typed.length; i += 4)
    await Promise.all(
      typed.slice(i, i + 4).map((name) => tool(folder, "tsc", ["-p", join("examples", name)])),
    );
});

test("the workshop's starter and examples pass their tests there", async () => {
  const { folder, failures } = await workshop();
  expect(failures).toEqual([]);
  // Each builds with Matter's kit and runs in a real quark host through @matter/testing.
  await testQuarks(folder, ["examples"]);
});

test("the starter renamed in its quark.json alone, as the guide says, type-checks and passes its test", async () => {
  const { folder } = await workshop();
  const quark = join(folder, "reading-list");
  await cp(join(folder, "examples", "starter"), quark, { recursive: true });
  const manifest = join(quark, "quark.json");
  await writeFile(
    manifest,
    JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), id: "reading-list" }),
  );
  await tool(folder, "tsc", ["-p", "reading-list"]);
  await testQuarks(folder, ["reading-list"]);
});
