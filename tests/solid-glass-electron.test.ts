import { type ChildProcess, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, expect, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

interface Ground {
  background: string;
  filter: string;
}
interface Surfaces {
  pill: Ground;
  box: Ground;
  card: Ground;
  window: Ground;
  fixed: { x: number; y: number };
}

// Tokyo Night's window and raised, so the two can't be mistaken for each other.
const WINDOW = "rgb(26, 27, 38)";
const RAISED = "rgb(35, 36, 49)";

/** How far a computed colour lets what is behind it through: 1 is solid. */
const opacity = (color: string) =>
  Number(/\/ ([\d.]+)\)$/.exec(color)?.[1] ?? /^rgba\(.*, ([\d.]+)\)$/.exec(color)?.[1] ?? 1);

const skip = process.platform === "linux" && !process.env.DISPLAY;

/** One real window, read under Solid and under glass, shared by both tests. */
let drawn: Promise<{ solid: Surfaces; glass: Surfaces }> | undefined;
const surfaces = () => {
  drawn ??= draw();
  return drawn;
};

let child: ChildProcess | undefined;
afterAll(() => {
  if (child?.exitCode === null) child.kill();
});

async function draw() {
  const folder = await tempFolder("solid-glass");
  await build({
    entryPoints: ["tests/fixtures/solid-glass/page.tsx"],
    outfile: join(folder, "page.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: { "@matter/ui": resolve("src/ui/index.tsx") },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
    loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
  });
  await build({
    entryPoints: ["tests/fixtures/solid-glass/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css">
    <style>html,body,#root{height:100%;margin:0}:root{--matter-window:${WINDOW};--matter-raised:${RAISED};--matter-text:#c0caf5;--matter-text-strong:#fff;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
    <div id="root"></div><script src="page.js"></script>`,
  );
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const running = spawn(
    electron,
    [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: programEnv(process.env, {}),
    },
  );
  child = running;
  let output = "";
  let errors = "";
  running.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  running.stderr.on("data", (chunk) => {
    errors += String(chunk);
  });
  const code = await new Promise<number | null>((done, fail) => {
    running.once("error", fail);
    running.once("exit", done);
  });
  if (code !== 0) throw new Error(`The window ended with ${code}: ${errors}`);
  const line = output.split("\n").find((line) => line.startsWith("SURFACES "));
  if (!line) throw new Error(`The window read nothing: ${errors}`);
  return JSON.parse(line.slice(9)) as { solid: Surfaces; glass: Surfaces };
}

test.skipIf(skip)(
  "with Solid glass, Scroll to end and the message box are raised and solid; with glass they stay see-through",
  async () => {
    const { solid, glass } = await surfaces();
    expect(solid.pill).toEqual({ background: RAISED, filter: "none" });
    expect(solid.box).toEqual({ background: RAISED, filter: "none" });
    for (const surface of [glass.pill, glass.box]) {
      expect(opacity(surface.background)).toBeLessThan(1);
      expect(surface.filter).toContain("blur(");
    }
  },
);

test.skipIf(skip)(
  "with Solid glass, a card over the windows is raised above their colour; with glass it is the window's own",
  async () => {
    const { solid, glass } = await surfaces();
    expect(solid.card.background).toBe(RAISED);
    expect(glass.card.background).toBe(WINDOW);
  },
);

test.skipIf(skip)(
  "with Solid glass, a window filters nothing behind it; with glass it blurs what is behind",
  async () => {
    const { solid, glass } = await surfaces();
    expect(solid.window.filter).toBe("none");
    expect(opacity(solid.window.background)).toBe(1);
    expect(glass.window.filter).toContain("blur(");
  },
);

test.skipIf(skip)(
  "what a window holds fixed is placed in the window, with Solid glass as with glass",
  async () => {
    const { solid, glass } = await surfaces();
    // The window's corner inside its 1 px edge, plus the child's own offset.
    expect(glass.fixed).toEqual({ x: 331, y: 241 });
    expect(solid.fixed).toEqual(glass.fixed);
  },
);
