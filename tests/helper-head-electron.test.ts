import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A helper's view drawn in Chromium with its real CSS, at the widths its
// column takes: its plain one-line head and its starter row in the dock.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a helper's head keeps its name whole where the column has room, and its starter row never overflows sideways; Escape after a press on its words goes back",
  async () => {
    const folder = await tempFolder("helper-head");
    await build({
      entryPoints: ["tests/fixtures/helper-head/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: {
        "@matter/ui/host": resolve("src/ui/host.tsx"),
        "@matter/ui": resolve("src/ui/index.tsx"),
      },
      define: { "process.env.NODE_ENV": '"production"', __MATTER_RUNTIME__: '"tests"' },
      logLevel: "silent",
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    });
    await build({
      entryPoints: ["tests/fixtures/helper-head/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{margin:0}body{--matter-font:sans-serif}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: programEnv(process.env, {}),
      },
    );
    onTestFinished(() => {
      if (child.exitCode === null) child.kill();
    });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      errors += String(chunk);
    });
    const code = await new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("exit", done);
    });
    expect(code, errors).toBe(0);
    const line = output.split("\n").find((each) => each.startsWith("HEADS "));
    const { heads, back } = JSON.parse(line?.slice(6) ?? "null");
    const [wide, phone, narrow] = heads;
    expect(back).toBe(true);
    expect(wide.title.whole).toBe(true);
    expect(phone.title.whole).toBe(true);
    expect(narrow.title.shown).toBeGreaterThan(0);
    for (const view of [wide, phone, narrow]) expect(view.starter.overflow).toBe(false);
  },
);
