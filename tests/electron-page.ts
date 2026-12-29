// Electron as a test starts it: the bundles it runs, its launch to the end,
// and the JSON its main prints.
import { spawn } from "node:child_process";
import { copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { type BuildOptions, build } from "esbuild";
import { onTestFinished } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";

export const electron = createRequire(import.meta.url)("electron") as string;
/** Where Ubuntu keeps Chromium's sandbox from an app no AppArmor profile names,
 * Electron starts only without it: Matter's own rules hold either way, and the
 * system's sandbox is checked on macOS and Windows. */
export const sandbox =
  process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
/** Whether Electron has a display to draw on, which Linux may lack. */
export const drawable = process.platform !== "linux" || !!process.env.DISPLAY;

/** An Electron main as one file. */
export const bundleMain = (entry: string, outfile: string) =>
  build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });

/** A page as one script, with its styles in a `.css` beside it. */
export const bundlePage = (entry: string, outfile: string, more?: BuildOptions) =>
  build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@matter/ui/host": resolve("src/ui/host.tsx"),
      "@matter/ui": resolve("src/ui/index.tsx"),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "file", ".png": "file", ".svg": "file", ".wav": "file" },
    logLevel: "silent",
    ...more,
  });

/** A page that draws Matter's shell: with the constants Matter's build defines,
 * its `?url` files beside it, and the look read here, as a page reads no file. */
export const bundleShellPage = (entry: string, outfile: string) =>
  bundlePage(entry, outfile, {
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.platform": JSON.stringify(process.platform),
      __MATTER_RUNTIME__: '"tests"',
      __MATTER_BUILD__: '"tests"',
      __MATTER_TEST_SITE__: '""',
    },
    plugins: [
      {
        name: "shell-page",
        setup(builder) {
          builder.onResolve({ filter: /\?url(?:&|$)/ }, (args) => ({
            path: resolve(dirname(args.importer), args.path.split("?")[0] ?? ""),
            namespace: "file-url",
          }));
          builder.onLoad({ filter: /.*/, namespace: "file-url" }, async (args) => {
            const file = basename(args.path);
            await copyFile(args.path, join(dirname(outfile), file));
            return { contents: `export default ${JSON.stringify(`./${file}`)};`, loader: "js" };
          });
          // esbuild names a file by its own system's separator.
          builder.onLoad({ filter: /tests[\\/]appearance-fixture\.ts$/ }, () => ({
            contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
            loader: "js",
          }));
        },
      },
    ],
  });

/** The dark theme's colours, for a page's `body`. */
export const themeStyle = () =>
  Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");

/** What Electron, given `args`, wrote to stdout by its end; one that ends
 * badly throws what it said. `onEnd` takes what stops it early: the running
 * test's end, unless a suite's `beforeAll` launches it. */
export async function runElectron(
  args: string[],
  env: Record<string, string | null> = {},
  onEnd: (stop: () => Promise<void>) => void = onTestFinished,
) {
  const child = spawn(electron, [...sandbox, ...args], {
    ...groupLeader,
    stdio: ["ignore", "pipe", "pipe"],
    env: programEnv(process.env, env),
  });
  const group = groupOf(child);
  // Its output's close: what it wrote last is read by then.
  const ended = new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  let output = "";
  let errors = "";
  onEnd(async () => {
    // Still running, it outlasted the test: what it said is all there is to go by.
    if (child.exitCode === null && child.signalCode === null) process.stderr.write(errors);
    await group.kill();
    await ended.catch(() => {});
  });
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  const code = await ended;
  if (code !== 0) throw new Error(`Electron ended (${code}): ${errors}\n${output}`);
  return output;
}

/** The JSON after `word` on each line of `output` that starts with it, or of
 * each line that is an object. */
export function jsonLines(output: string, word = "") {
  const lines = output.split("\n").filter((line) => line.startsWith(word || "{"));
  if (!lines.length) throw new Error(`Electron printed no ${word}JSON: ${output}`);
  return lines.map((line) => JSON.parse(line.slice(word.length)));
}
