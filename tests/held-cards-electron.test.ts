import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check, with real components and CSS; no main graph or engine.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a sent message's cards show their ways only when reached for, by pointer or keyboard, where their status was, and nothing in them moves; a reply's card shows them at rest; a call's card's way out sits at its step row's end",
  async () => {
    const folder = await tempFolder("held-cards");
    await build({
      entryPoints: ["tests/fixtures/held-cards/page.tsx"],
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
      entryPoints: ["tests/fixtures/held-cards/main.ts"],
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
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-faint:#777;--matter-font:sans-serif}</style>
      <div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const args = [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")];
    // It focuses its window for real input: on a display of its own, it takes
    // focus and hover from no other Electron fixture sharing the suite's.
    const isolated = process.platform === "linux";
    const child = spawn(
      isolated ? "xvfb-run" : electron,
      isolated
        ? [
            "-a",
            "-f",
            join(folder, "Xauthority"),
            "-s",
            "-screen 0 1280x1024x24 -noreset",
            electron,
            ...args,
          ]
        : args,
      {
        ...groupLeader,
        stdio: ["ignore", "pipe", "pipe"],
        env: programEnv(process.env, {}),
      },
    );
    // The display and Electron go together, whatever ends the test.
    const group = groupOf(child);
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) await group.kill();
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
    const line = output.split("\n").find((each) => each.startsWith("HELD "));
    expect(line, errors).toBeDefined();
    const { rest, pointed, unavailable, focused, focus } = JSON.parse(line?.slice(5) ?? "null");
    // A call's card's way out is at its step row's end, clear of a long title, either way text runs.
    expect(rest.rows).toEqual({
      ltr: { inRow: true, clear: true, atEnd: true },
      rtl: { inRow: true, clear: true, atEnd: true },
    });
    // A reply's card keeps its two ways; a card with no way in (its quark
    // removed) keeps saying why under the pointer.
    expect(rest.reply).toEqual([true]);
    expect(unavailable.sent[2]).toMatchObject({ status: true });
    // With the keyboard's focus in the second card, its ways show, past the name and inside the card.
    expect(focus).toBe(true);
    expect(focused.sent[1]).toMatchObject({ ways: true, clear: true, inside: true });
    // Nothing in a card moves or changes width when it is reached for.
    for (const scene of [pointed, focused])
      for (const [index, card] of scene.sent.entries())
        expect([card.box, card.title]).toEqual([rest.sent[index].box, rest.sent[index].title]);
    // Its own press still opens it beside.
    expect(focused.pressed).toEqual({ beside: ["t1"], opened: [] });
    // Where the pointer can't hover (Chromium takes a 2-in-1's touch screen
    // as its pointer), every card keeps its ways shown, as the design says.
    if (!rest.hovers) {
      for (const card of rest.sent) expect(card.ways).toBe(true);
      return;
    }
    // At rest: mark, name and status.
    for (const card of rest.sent) expect([card.ways, card.status]).toEqual([false, true]);
    // Under the pointer the ways show over the status, past the name and inside the card.
    expect(pointed.sent[0]).toMatchObject({ ways: true, status: false, clear: true, inside: true });
    expect(pointed.sent[1]).toMatchObject({ ways: false, status: true });
    expect(focused.sent[1]).toMatchObject({ status: false });
  },
);
