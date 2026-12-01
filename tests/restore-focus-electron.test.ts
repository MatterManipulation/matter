import { spawn } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a restored front rejects mount focus and accepts real input in Matter and a guest page",
  async () => {
    const folder = await tempFolder("restore-focus");
    await build({
      entryPoints: ["tests/fixtures/restore-focus/page.tsx"],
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
            builder.onLoad({ filter: /tests[\\/]appearance-fixture\.ts$/ }, () => ({
              contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
              loader: "js",
            }));
          },
        },
      ],
    });
    await build({
      entryPoints: ["tests/fixtures/restore-focus/main.ts"],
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
    // Other drawing fixtures must not take this window's native keyboard focus.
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
        env: programEnv(process.env, {}),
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
    const line = output.split("\n").find((line) => line.startsWith("FOCUS "));
    expect(line, errors).toBeDefined();
    const result = JSON.parse(line?.slice(6) ?? "null");
    for (const mount of result.mounts) {
      expect(mount.before).toEqual({ active: "Settings", focus: "Name" });
      expect(mount.restored).toEqual({ active: "Settings", focus: "Name" });
      expect(mount.trusted).toBe(true);
      expect(mount.pressed).toEqual({ active: "Late", focus: "Late field" });
      expect(mount.afterward).toEqual({ active: "Settings", focus: "Name" });
    }
    expect(result.keyboard).toEqual({
      trusted: true,
      after: { active: "Late", focus: "Late field" },
    });
    expect(result.explicit.active).toBe("Late");
    expect(result.followed).toEqual({ active: "Late", focus: "Late field" });
    expect(result.trusted).toBe(true);
    expect(result.used).toEqual({ active: "Settings", focus: "Name" });
    expect(result.fresh).toEqual({ active: "Early", focus: "Early field" });
    expect(result.page.before).toEqual({ active: "Settings", focus: "Name" });
    expect(result.page.byCode).toEqual({ active: "Settings", focus: null });
    expect(result.page.afterCode).toEqual({ active: "Settings", focus: "Name" });
    expect(result.page.trusted).toBe(true);
    expect(result.page.clicked).toEqual({
      active: "Late",
      focus: null,
      guest: true,
      hostInputs: 0,
    });
    expect(result.page.typed).toBe(true);
    expect(result.page.value).toBe("x");
    expect(result.overlay).toEqual({ active: "Settings", focus: "Name" });
  },
);
