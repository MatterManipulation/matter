// Matter's page in a real browser as a quark's window changes computer at
// the same source: no frame shows an empty window (the sidebar's rows and
// the place's words in each), there and back.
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

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a window changing computer at the same source, by a row of the other computer's, there and back, shows its sidebar and its place in every frame",
  async () => {
    const folder = await tempFolder("spans-switch");
    await build({
      entryPoints: ["tests/fixtures/spans-switch/page.tsx"],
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
            // Vite's resource-URL import, kept as a real file beside this page.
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
      entryPoints: ["tests/fixtures/spans-switch/main.ts"],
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
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    let group: ProcessGroup | undefined;
    const args = [
      join(folder, "main.cjs"),
      ...sandbox,
      `--user-data-dir=${join(folder, "electron")}`,
      join(folder, "page.html"),
    ];
    const isolated = process.platform === "linux";
    const child = spawn(
      isolated ? "xvfb-run" : electron,
      isolated
        ? [
            "-a",
            "-f",
            join(folder, "Xauthority"),
            "-s",
            "-screen 0 1440x900x24 -noreset",
            electron,
            ...args,
          ]
        : args,
      {
        ...groupLeader,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "" },
      },
    );
    const ended = new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("close", done);
    });
    onTestFinished(async () => {
      await group?.kill();
      await ended.catch(() => {});
    });
    group = groupOf(child);
    let output = "",
      errors = "";
    child.stdout.on("data", (b) => {
      output += b;
    });
    child.stderr.on("data", (b) => {
      errors += b;
    });
    expect(await ended, `${errors}\n${output}`).toBe(0);
    const line = output.split("\n").find((line) => line.startsWith("SWITCH "));
    expect(line, errors).toBeDefined();
    const result = JSON.parse(line?.slice(7) ?? "null") as Record<
      "there" | "back",
      { frames: { side: number; page: string; head: string | null }[]; images: string[] }
    >;
    for (const act of ["there", "back"] as const) {
      const { frames } = result[act];
      expect(frames.length).toBeGreaterThan(20);
      // Every frame shows the sidebar's rows: the window is never empty, and
      // the place, drawn anew, waits only on what no list holds.
      expect(frames.filter((frame) => frame.side === 0)).toEqual([]);
    }
    expect(result.there.frames.at(-1)).toMatchObject({ page: "Studio item 3", head: "· studio" });
    expect(result.back.frames.at(-1)).toMatchObject({ page: "Mac item 3", head: "· mac" });
  },
);
