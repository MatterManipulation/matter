import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { engineOptions } from "../src/agent/engine-options.ts";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { wholeFiles } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

// The setup components and their real CSS, with no engine or network.
async function layout() {
  const folder = await tempFolder("engine-layout");
  const piFailure = await Effect.runPromise(
    Effect.gen(function* () {
      const owner = yield* engineOptions(folder, "pi", "0.65.0", {
        installed: () => true,
        program: () => ({
          by: "person",
          version: "0.65.0",
          path: "~/bin/pi",
          older: {
            line: "Pi 0.65.0 is older than this Matter was tried with (1.5.0)",
            update: false,
          },
        }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.fail(new Error("Pi couldn't read its choices")),
        changed: () => {},
        log: () => {},
      });
      yield* Effect.flip(owner.read("listing"));
      return owner.view;
    }).pipe(Effect.scoped, Effect.provide(wholeFiles)),
  );
  const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  await build({
    entryPoints: ["tests/fixtures/engine-layout/page.tsx"],
    outfile: join(folder, "page.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@matter/ui/host": resolve("src/ui/host.tsx"),
      "@matter/ui": resolve("src/ui/host.tsx"),
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.platform": JSON.stringify(process.platform),
      __MATTER_RUNTIME__: '"tests"',
      __PI_FAILURE__: JSON.stringify(piFailure),
    },
    plugins: [
      {
        name: "appearance-fixture",
        setup(bundle) {
          // esbuild names a file by its own system's separator.
          bundle.onLoad({ filter: /tests[\\/]appearance-fixture\.ts$/ }, () => ({
            contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
            loader: "js",
          }));
        },
      },
    ],
    loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    logLevel: "silent",
  });
  await build({
    entryPoints: ["tests/fixtures/engine-layout/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${theme};--matter-font:sans-serif}*{animation:none!important;transition:none!important}</style><div id="root"></div><script src="page.js"></script>`,
  );
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: programEnv(process.env, {}),
  });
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

  const line = output.split("\n").find((line) => line.startsWith("ENGINES "));
  expect(line).toBeDefined();
  const result = JSON.parse(line?.slice(8) ?? "null");
  return result;
}

const check = test.skipIf(process.platform === "linux" && !process.env.DISPLAY);
check(
  "engine setup holds its height across progress, ready, failure and cancellation, wide and narrow",
  async () => {
    const result = await layout();
    for (const state of result.card) {
      expect.soft(state.height).toBeCloseTo(result.card[0].height, 0);
      expect.soft(state.next).toBeCloseTo(result.card[0].next, 0);
      expect.soft(state.twoFilled).toBe(false);
      expect.soft(state.overflow).toBe(false);
    }
    // Every engine's row holds one height; one whose failure wraps, or what
    // is said of its program, grows by its lines, never cut to fit.
    for (const rows of result.rows) {
      expect(rows).toHaveLength(4);
      const grows = (row: { problem: boolean; said: boolean }) => row.problem || row.said;
      const held = rows.filter((row: { problem: boolean; said: boolean }) => !grows(row));
      for (const row of held) expect.soft(row.height).toBeCloseTo(held[0].height, 0);
      for (const row of rows)
        if (grows(row)) expect.soft(row.height).toBeGreaterThanOrEqual(held[0].height - 0.5);
    }
  },
);

check("PATH notice keeps its controls together and beside the text when they fit", async () => {
  const result = await layout();
  for (const banner of result.notices) {
    expect.soft(banner.check.top).toBeCloseTo(banner.dismiss.top, 0);
    if (banner.width === 320) expect.soft(banner.text.bottom).toBeLessThanOrEqual(banner.check.top);
    else expect.soft(banner.check.top).toBeLessThan(banner.text.bottom);
  }
});

check(
  "Pi's failure reads whole in the narrowest Settings row, its update advice first",
  async () => {
    const result = await layout();
    expect(result.recovery.text).toBe("Update it the way you installed it.");
    // A failure's words wrap, never cut.
    expect(result.recovery.words).toContain("older than this Matter was tried with");
    expect(result.recovery.whole).toBe(true);
    expect(result.recovery.left).toBeGreaterThanOrEqual(result.recovery.visible.left);
    expect(result.recovery.right).toBeLessThanOrEqual(result.recovery.visible.right);
  },
);

check(
  "a program older than Matter was tried with says so whole in the narrowest Settings row: the words wrap, never cut mid-word",
  async () => {
    const { older } = await layout();
    expect(older.words).toContain("older than Matter was tried with");
    expect(older.cut).toEqual([]);
    expect(older.inside).toBe(true);
  },
);
