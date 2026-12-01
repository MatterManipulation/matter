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

// Renderer geometry only: Settings → Connections and its real styles, from
// Settings' own column in a wide window down to a phone's.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "Settings → Connections keeps its rows' shape at every width: This computer's switch at its end, its address and command whole, its address adding one line as it turns on, a step's actions under its words, each computer one row, its name on one line with Connect and its \"…\" beside it, each phone's line whole, and Remove quiet until reached",
  async () => {
    const folder = await tempFolder("connections-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    await build({
      entryPoints: ["tests/fixtures/connections-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/connections-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    // Colours change at once, so a look is read where it ends; the page
    // scrolls, so a row below the window's height can be reached.
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html:root{--matter-motion-quick:0ms}html,body{margin:0}#root{height:auto}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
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
    const line = output.split("\n").find((each) => each.startsWith("CONNECTIONS "));
    expect(line).toBeDefined();
    const result = JSON.parse(line?.slice(12) ?? "null");
    // At every width This computer's row keeps its shape, the switch at its
    // end; what there is to copy shows whole with its
    // button inside the card, nothing scrolls sideways, and each phone keeps
    // Remove at the end of its name's line.
    for (const pane of result.panes) {
      expect(pane).toMatchObject({
        switchAtEnd: true,
        whole: true,
        overflows: false,
        copyInside: true,
        wordsWhole: true,
        rows: [true, true, true, true, true],
      });
      // The Computers card's lead sits clear of the card's top border at every width.
      expect(pane.leadGap).toBeGreaterThanOrEqual(10);
    }
    // Each computer is one row: its name keeps to one line, cut with an
    // ellipsis rather than wrapped, and never runs under its Connect; its
    // Connect and "…" sit side by side at the row's end beside its words, a
    // phone's narrowest pane too, every card's "…" in one line. One let in
    // here says so in one line under its own.
    for (const pane of result.panes)
      for (const computer of pane.computers)
        expect([pane.name, computer]).toEqual([
          pane.name,
          {
            name: computer.name,
            rows: 1,
            oneLine: true,
            cut: computer.cut,
            nameBeforeConnect: true,
            moreAtEnd: true,
            connectBesideMore: true,
            more: pane.computers[0].more,
            opens: ["studio", "Garage Linux box"].includes(computer.name)
              ? { lines: 1, under: true, aligned: true }
              : null,
          },
        ]);
    const longName = (name: string) =>
      result.panes
        .find((pane: { name: string }) => pane.name === name)
        .computers.find((computer: { name: string }) => computer.name.startsWith("The MacBook"));
    expect(longName("on 680").cut).toBe(false);
    expect(longName("on 320").cut).toBe(true);
    // Each phone's state is whole at every width, on one line from a 398
    // pane up; an address shows beside it where it fits, and is never cut.
    // In a pane under 360 only the tooltip says it.
    for (const pane of result.panes)
      for (const device of pane.devices) {
        expect([pane.name, device.stateWhole, device.from === "cut"]).toEqual([
          pane.name,
          true,
          false,
        ]);
        if (pane.width >= 398) expect([pane.name, device.one]).toEqual([pane.name, true]);
        if (pane.width < 360) expect(device.from).not.toBe("shown");
      }
    const fromAt = (name: string) =>
      result.panes
        .find((pane: { name: string }) => pane.name === name)
        .devices.map((device: { from: string }) => device.from);
    expect(fromAt("on 680")).toEqual(["shown", "shown", "none", "shown", "none"]);
    // At a 398 pane the IPv4 addresses still fit beside their time.
    expect(fromAt("on 398")[0]).toBe("shown");
    // A step's quiet actions sit under the row's words, inside the card,
    // each whole.
    for (const width of [680, 320])
      expect(
        result.panes.find((pane: { name: string }) => pane.name === `https ${width}`),
      ).toMatchObject({ setUp: { under: true, inside: true, whole: true } });
    // Turned on, an address that fits its line adds that one line under the
    // row's words, and nothing else moves.
    const height = (name: string) =>
      result.panes.find((pane: { name: string }) => pane.name === name).height;
    for (const width of [680, 524, 398, 360, 320]) {
      const added = height(`on ${width}`) - height(`off ${width}`);
      expect([width, added >= 16 && added <= 24]).toEqual([width, true]);
    }
    // A long one wraps, whole, at a phone's width.
    expect(
      result.panes.find((pane: { name: string }) => pane.name === "long 320").lines,
    ).toBeGreaterThan(1);
    // At rest no outline and none of the danger colour; reached, the danger colour.
    expect(result.rest.border).toBe("rgba(0, 0, 0, 0)");
    expect(result.rest.color).not.toBe(result.danger);
    expect(result.pointed.color).toBe(result.danger);
    expect(result.focused.color).toBe(result.danger);
  },
);
