import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// Chromium measures the shared transcript, without an engine or Matter's main graph.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a hidden conversation follows new messages when shown and preserves a reader's place",
  async () => {
    const folder = await tempFolder("conversation-anchor");
    await build({
      entryPoints: ["tests/fixtures/conversation-anchor/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: { "@matter/ui": resolve("src/ui/index.tsx") },
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
      logLevel: "silent",
    });
    await build({
      entryPoints: ["tests/fixtures/conversation-anchor/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      '<!doctype html><link rel="stylesheet" href="page.css"><div id="root"></div><script src="page.js"></script>',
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
      if (child.exitCode === null && child.signalCode === null) child.kill();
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
    const line = output.split("\n").find((each) => each.startsWith("ANCHOR "));
    expect(line, errors).toBeDefined();
    const result = JSON.parse(line?.slice(7) ?? "null");
    expect(result.hiddenHeight).toBe(0);
    for (const scene of [result.initial, result.shown, result.mountedHidden, result.shortThread]) {
      expect(scene.bottom, JSON.stringify(result)).toBeGreaterThan(scene.top);
      expect(scene.visible, JSON.stringify(result)).toBe(true);
    }
    expect(result.reading.after).toBeCloseTo(result.reading.before, 0);
    expect(result.reading.top).toBeCloseTo(result.reading.restored, 0);
    // The kept copy's place holds as the live read of the same rows takes it.
    expect(result.keptToLive.after).toBeCloseTo(result.keptToLive.before, 0);
    // The part before what is held, drawn above, leaves what is in view where it is,
    // and a row drawn again whole is the same words in the same place.
    for (const scene of [result.turns, result.inOneTurn, result.insideTurn]) {
      expect(scene.asked, JSON.stringify(result)).toBe(1);
      expect(scene.drewIt, JSON.stringify(result)).toBe(true);
      // Offsets are whole pixels, summed up another row's ancestors.
      expect(Math.abs(scene.after - scene.before), JSON.stringify(result)).toBeLessThan(2);
    }
    // Reopened where the person was while the live read holds that row, else
    // at the latest: never between.
    for (const scene of [result.reopenedHeld, result.reopenedLong])
      expect(scene.after, JSON.stringify(result)).toBeCloseTo(scene.before, 0);
    // While the phone's copy that lacks his row shows, his place stays; the
    // live read lands there, or at the latest.
    for (const scene of [result.lackedHeld, result.lackedLong]) {
      expect(scene.anchor, JSON.stringify(result)).toBe("message-52");
      expect(
        Math.abs(scene.after - result.reopenedHeld.after),
        JSON.stringify(result),
      ).toBeLessThan(2);
    }
    expect(result.lackedGone.anchor).toBe("message-52");
    // As any conversation opened at its latest rests here.
    expect(result.lackedGone.bottom, JSON.stringify(result)).toBeCloseTo(result.fresh, 0);
    // Read at a row that is no record's, news leaves the view there.
    expect(result.atStart.row).toBe("starting:next");
    expect(result.atStart.after, JSON.stringify(result)).toBeCloseTo(result.atStart.before, 0);
    expect(result.reopenedGone.bottom, JSON.stringify(result)).toBeLessThan(2);
    expect(result.inOneTurn.first).toBe("said-8");
  },
);
