import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import type { TabsRead } from "./fixtures/tabs-steady/page.tsx";

// The tabs of a pane drawn in Chromium, pressed one by one with a real
// pointer: a tab is where it is, whichever window of the pane is in front.
interface Drawn {
  scenes: {
    width: number;
    computers: boolean;
    more: number;
    fronts: (TabsRead & { before: TabsRead; pressed: number; clear: boolean })[];
  }[];
  rest: TabsRead;
  hovered: TabsRead;
  renamed: TabsRead;
  quiet: TabsRead;
  recorded: TabsRead;
  stop: boolean;
  stopped: TabsRead;
  left: TabsRead;
  lastQuiet: TabsRead;
  lastRecorded: TabsRead;
  lastClear: boolean;
  focused: boolean[];
  lastStop: boolean;
  lastStopped: TabsRead;
  noBack: TabsRead;
  back: TabsRead;
  without: TabsRead;
  bare: TabsRead;
}

async function drawnTabs(folder: string): Promise<Drawn> {
  await build({
    entryPoints: ["tests/fixtures/tabs-steady/page.tsx"],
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
    entryPoints: ["tests/fixtures/tabs-steady/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{--matter-font:sans-serif}</style><script src="page.js"></script>`,
  );
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: programEnv(process.env, {}),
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
  const line = output.split("\n").find((each) => each.startsWith("TABS "));
  return JSON.parse(line?.slice(5) ?? "null");
}

const boxes = ({ tabs, scroll }: TabsRead) =>
  tabs.map(({ left, width }) => ({ left: left + scroll, width }));

describe.skipIf(process.platform === "linux" && !process.env.DISPLAY)("a pane's tabs", () => {
  let drawn: Drawn;
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-tabs-steady-"));
    drawn = await drawnTabs(folder);
  }, 90_000);
  afterAll(() => rm(folder, { recursive: true, force: true }));

  test("every tab keeps its left edge and width whichever window is in front, wide and narrow, on one computer and on two", () => {
    expect(drawn.scenes).toHaveLength(6);
    for (const { width, computers, more, fronts } of drawn.scenes) {
      expect(fronts.length).toBeGreaterThan(1);
      const [first] = fronts;
      if (!first) throw Error("No window in front");
      for (const front of fronts)
        for (const [at, box] of boxes(front).entries()) {
          const where = `${width} ${computers} ${more}: tab ${at}, ${front.pressed} in front`;
          expect(Math.abs(box.left - (boxes(first)[at]?.left ?? 0)), where).toBeLessThan(0.5);
          expect(Math.abs(box.width - (boxes(first)[at]?.width ?? 0)), where).toBeLessThan(0.5);
        }
    }
  });
  test("a press on a tab in view leaves it under the pointer, and its words where they were", () => {
    for (const { fronts } of drawn.scenes)
      for (const { before, tabs, pressed, scroll } of fronts) {
        const was = before.tabs[pressed];
        const is = tabs[pressed];
        if (!was || !is) throw Error("No pressed tab");
        expect(is.selected).toBe(true);
        const inView = was.left >= before.left && was.left + was.width <= before.right;
        if (!inView || scroll !== before.scroll) continue;
        expect(is.left).toBeCloseTo(was.left, 0);
        expect(is.words).toBeCloseTo(was.words, 0);
      }
  });
  test("Matter's conversation keeps its name whole and its computer's where it is, in front as behind", () => {
    for (const { computers, fronts } of drawn.scenes) {
      const own = fronts.map(({ tabs, scroll }) => {
        const tab = tabs.find(({ text }) => text.startsWith("Matter"));
        if (!tab) throw Error("No conversation tab");
        if (computers) expect(tab.label).toBeGreaterThanOrEqual(30);
        return [tab.label, tab.computer.left + scroll, tab.computer.width];
      });
      for (const each of own)
        for (const [at, value] of each.entries())
          expect(Math.abs(value - (own[0]?.[at] ?? 0))).toBeLessThan(0.6);
    }
  });
  test("the front window's controls keep clear of the strip", () => {
    for (const { fronts } of drawn.scenes) for (const { clear } of fronts) expect(clear).toBe(true);
  });
  test("with room every name is whole and no tab takes more than its own room", () => {
    const wide = drawn.scenes.find(({ width, computers }) => width === 1200 && !computers);
    const [front] = wide?.fronts ?? [];
    if (!front) throw Error("No wide scene");
    expect(front.scrollable).toBeLessThanOrEqual(1);
    const last = front.tabs.at(-1);
    // Spare room is after the last tab, never inside one.
    expect((last?.left ?? 0) + (last?.width ?? 0)).toBeLessThan(front.right - 20);
  });
  test("a tab behind shows its close on hover, in room it already had", () => {
    expect(drawn.rest.tabs.every(({ close }) => close >= 20)).toBe(true);
    expect(drawn.rest.tabs[1]?.closeShown).toBe(false);
    expect(drawn.hovered.tabs[1]?.closeShown).toBe(true);
    expect(boxes(drawn.hovered)).toEqual(boxes(drawn.rest));
  });
  test("a title that changes changes its own tab's width and no other's", () => {
    for (const [at, { width }] of boxes(drawn.renamed).entries())
      if (at !== 1) expect(width).toBeCloseTo(drawn.rest.tabs[at]?.width ?? 0, 0);
      else expect(width).toBeGreaterThan(drawn.rest.tabs[1]?.width ?? 0);
  });
  test("a recording's start, its stop and leaving it for another tab move no tab, and its Stop takes a press", () => {
    expect(drawn.stop).toBe(true);
    for (const read of [drawn.recorded, drawn.stopped, drawn.left])
      expect(boxes(read)).toEqual(boxes(drawn.quiet));
  });
  test("recording the last tab of a full strip brings its name and close clear of the recording's words, as the keyboard's focus brings any tab, and its stop puts the strip back", () => {
    expect(drawn.lastClear).toBe(true);
    expect(drawn.focused).toEqual([true, true, true, true]);
    expect(drawn.lastStop).toBe(true);
    // No tab's width or place among the others changes, nor the strip's box.
    expect(boxes(drawn.lastRecorded)).toEqual(boxes(drawn.lastQuiet));
    expect([drawn.lastRecorded.left, drawn.lastRecorded.right]).toEqual([
      drawn.lastQuiet.left,
      drawn.lastQuiet.right,
    ]);
    expect(drawn.lastStopped).toEqual(drawn.lastQuiet);
  });
  test("Back, come and gone inside a window, moves no tab", () => {
    expect(boxes(drawn.back)).toEqual(boxes(drawn.noBack));
  });
  test("controls no window of the pane holds any more keep no room from the tabs", () => {
    const width = ({ left, right }: TabsRead) => right - left;
    // Projects' three actions and right panel after the strip, its sidebar before it.
    expect(width(drawn.bare) - width(drawn.without)).toBeGreaterThan(4 * 24);
    expect(drawn.bare.tabs[0]?.width).toBeGreaterThan(drawn.without.tabs[0]?.width ?? 0);
  });
});
