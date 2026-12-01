import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the welcome's Next stays under the pointer through its download, and a command card names its action",
  async () => {
    const folder = await tempFolder("day-p3-layout");
    await build({
      entryPoints: ["tests/fixtures/day-p3/page.tsx"],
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
      },
      loader: { ".woff2": "file", ".png": "file", ".svg": "file", ".wav": "file" },
      logLevel: "silent",
      plugins: [
        {
          name: "browser-fixtures",
          setup(b) {
            b.onResolve({ filter: /appearance-fixture\.ts$/ }, () => ({
              path: resolve("tests/fixtures/day-p3/appearance.ts"),
            }));
          },
        },
      ],
    });
    await build({
      entryPoints: ["tests/fixtures/day-p3/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script>window.dayAppearance=${JSON.stringify(appearanceSnapshot())}</script><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      process.platform === "linux" ? "dbus-run-session" : electron,
      process.platform === "linux"
        ? ["--", electron, ...sandbox, join(folder, "main.cjs"), join(folder, "page.html")]
        : [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
      {
        ...groupLeader,
        stdio: ["ignore", "pipe", "pipe"],
        env: programEnv(process.env, {}),
      },
    );
    const group = groupOf(child);
    onTestFinished(async () => {
      await group.kill();
    });
    let output = "",
      errors = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const code = await new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("exit", done);
    });
    expect(code, errors).toBe(0);
    const line = output.split("\n").find((line) => line.startsWith("DAY "));
    expect(line).toBeDefined();
    const results = JSON.parse(line?.slice(4) ?? "[]");
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toMatchObject({
        stillNext: true,
        advanced: true,
        heading: "Run a command",
        putAway: true,
      });
      for (const position of result.positions) {
        expect(position.y).toBe(result.positions[0].y);
        expect(position.height).toBeCloseTo(result.positions[0].height, 0);
      }
    }
  },
);
