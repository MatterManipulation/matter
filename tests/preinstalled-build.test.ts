import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { TEST_KIT } from "../scripts/kit-paths.mjs";
import { buildPreinstalledQuarks } from "../scripts/preinstalled-quarks.ts";
import { InstalledQuarks, readManifest } from "../src/home/registry.ts";
import { packageRuntime } from "../src/installer/package-runtime.ts";
import { installPreinstalledQuarks, preinstalledQuarks } from "../src/installer/preinstalled.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { loadInstalledQuarks, runOnHome } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { prepareKitAt } from "./prepared-kit.ts";
import { tempFolder } from "./temp-folder.ts";

/** A checkout's quarks/ holding the greeter fixture, each folder named for its ID. */
async function fixture(folders: Record<string, string> = { greeter: "tests/fixtures/greeter" }) {
  const root = await tempFolder("preinstalled-build");
  const quarks = join(root, "quarks");
  for (const [name, from] of Object.entries(folders))
    await cp(resolve(from), join(quarks, name), { recursive: true });
  return { root, quarks, output: join(root, "preinstalled") };
}

test("builds each folder in quarks/ with this kit into a package Matter installs and runs", async () => {
  const { root, quarks, output } = await fixture();
  const files = async () => (await readdir(join(quarks, "greeter"), { recursive: true })).sort();
  const source = await files();
  const packages = await prepareKitAt(join(root, "build-home"), TEST_KIT, { extraction: "caller" });
  const read = await buildPreinstalledQuarks(quarks, output, { ...buildEnvironment, packages });
  expect(read).toContain(join(quarks, "greeter", "quark.json"));
  expect(await Effect.runPromise(preinstalledQuarks(output))).toEqual(["greeter"]);
  expect(await Effect.runPromise(readManifest(join(output, "greeter")))).toMatchObject({
    id: "greeter",
    kit: KIT,
    runtime: packageRuntime(),
  });
  // Built from a copy: the checkout's folder gets no editor links.
  expect(await files()).toEqual(source);
  const home = join(root, "home");
  await runOnHome(home, InstalledQuarks.layer)(installPreinstalledQuarks(output));
  const host = testHost(await loadInstalledQuarks(home), home);
  onTestFinished(() => host.dispose());
  await host.start();
  expect(
    await callNow(host, "greeter", {
      service: "greeter.greeter",
      member: "greet",
      input: { name: "Ada" },
    }),
  ).toBe("Hello, Ada!");
});

test("a quark that doesn't build fails Matter's build, naming it, and ships no index", async () => {
  const { quarks, output } = await fixture({
    broken: "tests/fixtures/greeter",
    greeter: "tests/fixtures/greeter",
  });
  await writeFile(
    join(quarks, "broken", "src", "index.ts"),
    "export const broken: number = 'tide';\n",
  );
  // What the build's tools said reaches whoever builds Matter.
  await expect(buildPreinstalledQuarks(quarks, output, buildEnvironment)).rejects.toMatchObject({
    code: "PREINSTALLED_BUILD_FAILED",
    message: expect.stringMatching(/quarks\/broken[\s\S]*src\/index\.ts/),
  });
  await expect(stat(join(output, "index.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a folder named other than its quark's ID fails the build", async () => {
  const { quarks, output } = await fixture({ hello: "tests/fixtures/greeter" });
  await expect(buildPreinstalledQuarks(quarks, output, buildEnvironment)).rejects.toMatchObject({
    code: "PREINSTALLED_BUILD_FAILED",
    message: expect.stringContaining("PREINSTALLED_FOLDER_MISNAMED"),
  });
  await expect(stat(join(output, "index.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("an empty quarks/ ships an empty index and nothing from an earlier build", async () => {
  const { quarks, output } = await fixture({});
  await mkdir(quarks);
  await mkdir(output);
  await writeFile(join(output, "stale"), "old package");
  await buildPreinstalledQuarks(quarks, output, buildEnvironment);
  expect(JSON.parse(await readFile(join(output, "index.json"), "utf8"))).toEqual([]);
  await expect(stat(join(output, "stale"))).rejects.toMatchObject({ code: "ENOENT" });
});
