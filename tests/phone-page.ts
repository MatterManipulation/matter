// A phone's page drawn for real: a fixture's `page.tsx`, in a browser under a
// finger, and what its `scenes` measured there.
import { spawn } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

async function page(fixture: string, folder: string) {
  await build({
    entryPoints: [`tests/fixtures/${fixture}/page.tsx`],
    outfile: join(folder, "page.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@matter/ui/host": resolve("src/ui/host.tsx"),
      "@matter/ui": resolve("src/ui/index.tsx"),
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.platform": JSON.stringify(process.platform),
      __MATTER_RUNTIME__: '"tests"',
      __MATTER_BUILD__: '"tests"',
      __MATTER_TEST_SITE__: '""',
    },
    loader: { ".woff2": "file", ".png": "file", ".svg": "file", ".wav": "file" },
    logLevel: "silent",
    plugins: [
      {
        name: "browser-appearance",
        setup(builder) {
          builder.onResolve({ filter: /\?url(?:&|$)/ }, (args) => ({
            path: resolve(dirname(args.importer), args.path.split("?")[0] ?? ""),
            namespace: "file-url",
          }));
          builder.onLoad({ filter: /.*/, namespace: "file-url" }, async (args) => {
            const file = basename(args.path);
            await copyFile(args.path, join(folder, file));
            return { contents: `export default ${JSON.stringify(`./${file}`)};`, loader: "js" };
          });
          builder.onLoad({ filter: /tests\/appearance-fixture\.ts$/ }, () => ({
            contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
            loader: "js",
          }));
        },
      },
    ],
  });
  await build({
    entryPoints: ["tests/fixtures/phone-page/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="page.css"><script defer src="page.js"></script>',
  );
}

/** What `fixture`'s `scenes` measured, at a phone's width under a finger, then
 * (`sized`) what its `sized` did at each size it `wants`. */
export async function phonePage(fixture: string) {
  const folder = await tempFolder(fixture);
  await page(fixture, folder);
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(
    electron,
    [
      join(folder, "main.cjs"),
      ...sandbox,
      `--user-data-dir=${join(folder, "electron")}`,
      join(folder, "page.html"),
    ],
    {
      ...groupLeader,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "" },
    },
  );
  let group: ProcessGroup | undefined = groupOf(child);
  const ended = new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  onTestFinished(async () => {
    await group?.kill();
    group = undefined;
    await ended.catch(() => {});
  });
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  expect(await ended, `${errors}\n${output}`).toBe(0);
  const line = output.split("\n").find((each) => each.startsWith("SCENES "));
  expect(line, errors).toBeDefined();
  return JSON.parse(line?.slice(7) ?? "null");
}

/** Whether this machine has no screen to draw one on. */
export const noScreen = process.platform === "linux" && !process.env.DISPLAY;
