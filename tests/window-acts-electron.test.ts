// A window's acts drawn for real: the fixture's and the starter's, on a
// computer, in a narrow pane and on a phone's page under a finger.
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

async function page(folder: string) {
  const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  await build({
    entryPoints: ["tests/fixtures/window-acts/page.tsx"],
    outfile: join(folder, "page.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@matter/ui/host": resolve("src/ui/host.tsx"),
      "@matter/ui": resolve("src/ui/index.tsx"),
      "@matter/sdk/window": resolve("src/sdk/window.ts"),
      "@matter/sdk": resolve("src/sdk/index.ts"),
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
  });
  await build({
    entryPoints: ["tests/fixtures/window-acts/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css"><style>body{${theme};--matter-font:sans-serif;--matter-font-display:sans-serif}</style><script defer src="page.js"></script>`,
  );
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}
interface Read {
  window: Box;
  body: Box;
  acts: (Box & { name: string; hit: boolean; cut: boolean })[];
  pill: Box | null;
  dot: Box | null;
  menu: Box | null;
  rows: (Box & {
    name: string;
    second: Box | null;
    keys: string | null;
    words: number;
    hit: boolean;
  })[];
  sideways: boolean;
  page: string;
}
interface Seen {
  desktop: Record<"wide" | "narrow" | "starter", Read>;
  failed: Read;
  compact: Record<
    "320" | "412",
    Record<"off" | "rest" | "sheet" | "opening" | "opened" | "starter", Read>
  >;
}

async function seen(folder: string): Promise<Seen> {
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(
    electron,
    [
      "--force-device-scale-factor=1",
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
  const line = output.split("\n").find((each) => each.startsWith("ACTS "));
  expect(line, errors).toBeDefined();
  return JSON.parse(line?.slice(5) ?? "null") as Seen;
}

const inside = (inner: Box, outer: Box) =>
  inner.left >= outer.left - 1 &&
  inner.right <= outer.right + 1 &&
  inner.top >= outer.top - 1 &&
  inner.bottom <= outer.bottom + 1;

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a window's acts show whole where the view puts them on a computer, narrow too, and as a finger's rows in a phone's sheet",
  async () => {
    const folder = await tempFolder("window-acts");
    await page(folder);
    const { desktop, failed, compact } = await seen(folder);

    for (const read of Object.values(desktop))
      for (const act of read.acts) {
        expect(act).toMatchObject({ hit: true, cut: false });
        expect(inside(act, read.body)).toBe(true);
      }
    // The lead alone: the rest is the page's own to draw there.
    const names = (read: Read) => read.acts.map(({ name }) => name);
    expect(names(desktop.wide)).toEqual(["Publish"]);
    expect(names(desktop.starter)).toEqual(["Check all"]);
    expect(failed.page).toContain("The page is locked.");

    for (const { off, rest, sheet, opening, opened, starter } of Object.values(compact)) {
      expect(rest.acts).toEqual([]);
      // The dot comes and goes inside the pill, which keeps its size.
      expect(off.dot).toBeNull();
      expect(rest.dot && rest.pill && inside(rest.dot, rest.pill)).toBe(true);
      expect(rest.pill?.width).toBe(off.pill?.width);
      for (const read of [sheet, opening, opened, starter]) {
        expect(read.sideways).toBe(false);
        expect(read.menu && inside(read.menu, read.window)).toBe(true);
        expect(read.rows.every(({ height }) => height >= 44)).toBe(true);
        expect(read.rows.every(({ keys }) => keys === null)).toBe(true);
      }
      expect(sheet.rows.map(({ name }) => name)).toEqual([
        "Publish",
        "Share",
        "Sync",
        "Save draft",
        "Open in",
        "Print",
        "Wrap lines",
        "Delete note…",
        "About this quark",
        "Close window",
      ]);
      // No sign in its group: its words start at the row's own edge.
      const words = (name: string) => {
        const row = sheet.rows.find((each) => each.name === name);
        return row && Math.round(row.words - row.left);
      };
      expect([words("Publish"), words("Share"), words("Close window")]).toEqual([10, 35, 35]);
      // Why one is off stands under it, whole.
      const draft = sheet.rows.find(({ name }) => name === "Save draft");
      expect(draft?.second && inside(draft.second, draft)).toBe(true);
      // Its submenu unfolds under its row, its words no further out, and is filled there.
      const row = opened.rows.find(({ name }) => name === "Open in");
      const zed = opened.rows.find(({ name }) => name === "Zed");
      expect(opening.rows.map(({ name }) => name)).toContain("Looking for apps…");
      expect(zed?.top).toBeGreaterThanOrEqual((row?.bottom ?? 0) - 1);
      expect(opened.rows.find(({ name }) => name === "Print")?.top).toBeGreaterThan(zed?.top ?? 0);
      expect(zed?.words).toBeGreaterThanOrEqual(row?.words ?? Number.POSITIVE_INFINITY);
      expect(zed?.hit).toBe(true);
      // Its lead is always there, and waits for nobody.
      expect(starter.dot).toBeNull();
      expect(starter.rows.map(({ name }) => name).slice(0, 2)).toEqual([
        "Check all",
        "Remove done",
      ]);
    }
  },
);
