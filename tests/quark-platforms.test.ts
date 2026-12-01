import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { readManifest } from "../src/home/registry.ts";
import { readSourceText } from "../src/installer/sources.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { installQuark } from "./home.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const here = ({ darwin: "macos", linux: "linux", win32: "windows" } as const)[
  process.platform as "darwin" | "linux" | "win32"
];
const elsewhere = here === "linux" ? "windows" : "linux";

test("a quark that runs only on other systems is refused before it builds or installs", async () => {
  // Under the checkout, so the quark resolves @matter/* as a quark in quarks/ does.
  const root = resolve("artifacts", `platforms-${randomUUID()}`);
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  const directory = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), directory, { recursive: true });
  const manifest = join(directory, "quark.json");
  const runsOn = async (file: string, platforms: string[]) =>
    writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), platforms }));
  const build = (output: string) =>
    execFileSync(process.execPath, [KIT_COMMAND, "build", directory, "--out", output], {
      stdio: "pipe",
    });

  await runsOn(manifest, [elsewhere]);
  expect(() => build(join(root, "elsewhere"))).toThrow();

  await runsOn(manifest, [here, elsewhere]);
  const output = join(root, "here");
  build(output);
  expect((await Effect.runPromise(readManifest(output))).platforms).toEqual([here, elsewhere]);

  // A package built elsewhere, which skips the build here, is refused as it installs.
  await runsOn(join(output, "quark.json"), [elsewhere]);
  await expect(
    installQuark(join(await tempFolder("platforms"), "home"), output),
  ).rejects.toMatchObject({ code: "QUARK_PLATFORM_UNSUPPORTED" });
});

test("Matter refuses another system's quark as it reads its source, before any review or npm", async () => {
  const folder = await tempFolder("platforms-source");
  await mkdir(join(folder, "src"));
  await writeFile(join(folder, "src", "index.ts"), "");
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "elsewhere",
      title: "Elsewhere",
      version: "1",
      kit: "2026.11.30.05",
      description: "Runs elsewhere.",
      platforms: [elsewhere],
    }),
  );
  await expect(Effect.runPromise(readSourceText(folder))).rejects.toMatchObject({
    code: "QUARK_PLATFORM_UNSUPPORTED",
  });
});
