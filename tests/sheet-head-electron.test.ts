// What a window's head opens while the window's sheet is open (a quark's
// form, the kit's ModalBackdrop) draws over that sheet and takes its own
// presses, in a real browser: a hit at each item of the head's More finds the
// item, never the sheet's dim, and a real press there chooses it and leaves
// the sheet open. At a phone's width, where a head has a menu. A real browser,
// since only its hit test says what is on top.
import { spawn } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

type Seen = {
  items: { label: string; hitsItem: boolean }[];
  after: { sheet: boolean; closedBySheet: boolean; menu: boolean };
};

async function page(folder: string) {
  await build({
    entryPoints: ["tests/fixtures/sheet-head/page.tsx"],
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
    entryPoints: ["tests/fixtures/sheet-head/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    '<!doctype html><link rel="stylesheet" href="page.css"><script defer src="page.js"></script>',
  );
}

/** The page drawn `width` by `height`, its menu shot to `shot` where given. */
async function seen(folder: string, width: number, height: number, shot = "-"): Promise<Seen> {
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(
    electron,
    [
      join(folder, "main.cjs"),
      ...sandbox,
      `--user-data-dir=${join(folder, `electron-${width}`)}`,
      join(folder, "page.html"),
      String(width),
      String(height),
      shot,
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
  const line = output.split("\n").find((each) => each.startsWith("SHEET "));
  expect(line, errors).toBeDefined();
  return JSON.parse(line?.slice(6) ?? "null") as Seen;
}

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the head's More opened over a window's sheet takes its own presses, at a phone's width",
  async () => {
    const folder = await tempFolder("sheet-head");
    await page(folder);
    const { items, after } = await seen(folder, 390, 844);
    expect(items.map((item) => item.label)).toEqual(["About this quark", "Close window"]);
    expect(
      items.every((item) => item.hitsItem),
      JSON.stringify(items),
    ).toBe(true);
    // The press chose the item, closing the menu, and left the sheet open.
    expect(after).toEqual({ sheet: true, closedBySheet: false, menu: false });
  },
);
