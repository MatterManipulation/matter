import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const EMPTY = "/home/person/Documents/projects/matter-agents/tmp/proof-look-y/repos/hello";

// Renderer geometry only: Matter's own chooser of another computer's folders,
// with its real styles, in a 1440 window.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "Matter's chooser keeps its size and its controls in place as a folder turns out empty, so a second press on Up goes up; its path shows the folder it is in, and its hidden switch says what it does",
  async () => {
    const folder = await tempFolder("chooser-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    await build({
      entryPoints: ["tests/fixtures/chooser-layout/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: {
        "@matter/ui/host": resolve("src/ui/host.tsx"),
        "@matter/ui": resolve("src/ui/index.tsx"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
      logLevel: "silent",
    });
    await build({
      entryPoints: ["tests/fixtures/chooser-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), EMPTY, join(folder, "page.html")],
      { stdio: ["ignore", "pipe", "pipe"], env: programEnv(process.env, {}) },
    );
    onTestFinished(() => {
      if (child.exitCode === null) child.kill();
    });
    let output = "",
      errors = "";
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
    const line = output.split("\n").find((each) => each.startsWith("CHOOSER "));
    expect(line).toBeDefined();
    const { full, emptied, pressed, answered } = JSON.parse(line?.slice(8) ?? "null");
    // The empty folder keeps the sheet's size, and Up and Choose where they were.
    expect(emptied.folder).toBe(EMPTY);
    expect(emptied.sheet).toEqual(full.sheet);
    expect(emptied.up).toEqual(full.up);
    expect(emptied.choose).toEqual(full.choose);
    // So a press where Up was goes up, and the chooser stays, unanswered.
    expect(answered).toBeNull();
    expect(pressed?.folder).toBe(EMPTY.slice(0, EMPTY.lastIndexOf("/")));
    // A path longer than its field shows its end: the folder the person is in.
    expect(pressed.path).toMatchObject({ cut: true, end: true });
    // The switch for hidden names says so beside it, and is named so.
    expect(full.hidden).toEqual({ words: "Show hidden", holds: true, shown: true });
    expect(full.toggle).toBe("Show hidden");
  },
);
