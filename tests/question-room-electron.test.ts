import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of a question card's room over the message box,
// with real components, CSS and wheel; no main graph or engine.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a card of several questions takes no more than the conversation's room: its × and Send in sight, its questions scrolled by the wheel and the keys; a short card is as it was; an approval opened in a short pane keeps its room too",
  async () => {
    const folder = await tempFolder("question-room");
    await build({
      entryPoints: ["tests/fixtures/question-room/page.tsx"],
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
      entryPoints: ["tests/fixtures/question-room/main.ts"],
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
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
      <div id="root"></div><script src="page.js"></script>`,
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
    const line = output.split("\n").find((line) => line.startsWith("LAYOUT "));
    const { before, wheeled, focused } = JSON.parse(line?.slice(7) ?? "null");
    // Three questions in a 980×680 window's conversation: the card stays in
    // its room, × and Send in sight, its questions scrolling between them.
    expect(before.three).toMatchObject({
      cardInRoom: true,
      declineInRoom: true,
      sendInRoom: true,
      scrolls: true,
      scrollTop: 0,
    });
    expect(wheeled.three.scrollTop).toBeGreaterThan(0);
    expect(focused.inView).toBe(true);
    // One question has room: it is as tall in this room as in a taller one.
    expect(before.one).toMatchObject({ cardInRoom: true, declineInRoom: true, scrolls: false });
    expect(before.one.height).toBe(before.oneTall.height);
    // An approval opened to its Details in a short pane stays in its room
    // too, its answers in sight.
    expect(before.approval).toEqual({ cardInRoom: true, answersInRoom: true });
  },
);
