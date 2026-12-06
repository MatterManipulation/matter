import { spawn } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";

// A renderer layout check of a phone's conversation, composer layout, subagents,
// and agent picker under a finger — all in a single Electron launch.
const drawable = process.platform !== "linux" || !!process.env.DISPLAY;

describe.skipIf(!drawable)("phone conversation, subagents, and picker in Electron", () => {
  // biome-ignore lint/suspicious/noExplicitAny: renderer probe JSON shape.
  let measured: Record<string, any>;
  let folder = "";

  afterAll(async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-phone-rest-"));
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    const darkStyle = `html,body,#root,.app-root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-raised:#2a2a2a;--matter-accent:#5af;--matter-on-accent:#000;--matter-font:sans-serif;--matter-font-mono:monospace}`;
    await Promise.all([
      build({
        entryPoints: ["tests/fixtures/phone-rest/page.tsx"],
        outfile: join(folder, "page.js"),
        bundle: true,
        platform: "browser",
        jsx: "automatic",
        alias: { "@matter/ui": resolve("src/ui/index.tsx") },
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
        loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
      }),
      build({
        entryPoints: ["tests/fixtures/phone-composer-layout/page.tsx"],
        outfile: join(folder, "phone-composer-layout.js"),
        bundle: true,
        platform: "browser",
        jsx: "automatic",
        alias: { "@matter/ui": resolve("src/ui/index.tsx") },
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
        loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
      }),
      build({
        entryPoints: ["tests/fixtures/phone-subagents/page.tsx"],
        outfile: join(folder, "phone-subagents.js"),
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
          __MATTER_RUNTIME__: '"tests"',
          __MATTER_BUILD__: '"tests"',
          __MATTER_TEST_SITE__: '""',
        },
        loader: { ".woff2": "file", ".png": "file", ".svg": "file", ".wav": "file" },
        logLevel: "silent",
        plugins: [
          {
            name: "browser-appearance",
            setup(builder) {
              builder.onResolve({ filter: /\?url(?:&|$)/ }, (args) => ({
                path: resolve(dirname(args.importer), args.path.split("?")[0] ?? ""),
                namespace: "file-url",
              }));
              builder.onLoad({ filter: /.*/, namespace: "file-url" }, async (args) => {
                const file = basename(args.path);
                await copyFile(args.path, join(folder, file));
                return { contents: `export default ${JSON.stringify(`./${file}`)};`, loader: "js" };
              });
              builder.onLoad({ filter: /tests\/appearance-fixture\.ts$/ }, () => ({
                contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
                loader: "js",
              }));
            },
          },
        ],
      }),
      build({
        entryPoints: ["tests/fixtures/picker-layout/page.tsx"],
        outfile: join(folder, "picker-layout.js"),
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
      }),
      build({
        entryPoints: ["tests/fixtures/phone-rest/main.ts"],
        outfile: join(folder, "main.cjs"),
        bundle: true,
        platform: "node",
        format: "cjs",
        external: ["electron"],
        logLevel: "silent",
      }),
    ]);
    await Promise.all([
      writeFile(
        join(folder, "page.html"),
        `<!doctype html><link rel="stylesheet" href="page.css"><style>${darkStyle}</style><div id="root"></div><script src="page.js"></script>`,
      ),
      writeFile(
        join(folder, "phone-composer-layout.html"),
        `<!doctype html><link rel="stylesheet" href="phone-composer-layout.css"><style>${darkStyle}</style><div id="root"></div><script src="phone-composer-layout.js"></script>`,
      ),
      writeFile(
        join(folder, "phone-subagents.html"),
        `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="phone-subagents.css"><script defer src="phone-subagents.js"></script>`,
      ),
      writeFile(
        join(folder, "picker-layout.html"),
        `<!doctype html><link rel="stylesheet" href="picker-layout.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="picker-layout.js"></script>`,
      ),
    ]);
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
      { stdio: ["ignore", "pipe", "pipe"], env: programEnv(process.env, {}) },
    );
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
    const line = output.split("\n").find((each) => each.startsWith("REST "));
    expect(line, errors).toBeDefined();
    measured = JSON.parse(line?.slice(5) ?? "null");
  });

  test("a phone's message box rests as one line, opens at a touch, closes as the person leaves it, and the conversation holds its place; a list fills the screen", () => {
    const scene = measured.rest;
    // At rest: one line, Send beside it, nothing else of the box.
    expect(scene.rest).toMatchObject({ open: false, usage: false, send: true, focused: false });
    expect(scene.rest.boxHeight).toBeLessThanOrEqual(56);
    expect(scene.rest.atEnd).toBe(true);
    // The pill's glass, with no blur of its own; whole where a card is tucked behind it.
    expect(scene.rest).toMatchObject({ boxGlass: "none", boxClear: true });
    expect(scene.card).toMatchObject({ boxGlass: "none", boxClear: false });
    // What is brought into view keeps clear of the box and of the fade over it.
    expect(scene.rest.clears).toBe(`${scene.rest.dock + 24}px`);
    // What a message carried stays in its column at any width, its name cut short.
    for (const { chips } of scene.carried) {
      expect(chips).toHaveLength(2);
      for (const chip of chips) {
        expect(chip).toMatchObject({ inside: true, cut: true, dots: "ellipsis" });
        expect(chip.wide).toBeLessThanOrEqual(240);
      }
      expect(chips.some((chip: { ends: number }) => chip.ends === 0)).toBe(true);
    }
    // Touched, all of it, the words ready to take the keys and the end still in view above it.
    expect(scene.open).toMatchObject({ open: true, usage: true, send: true, focused: true });
    expect(scene.open.boxHeight).toBeGreaterThan(scene.rest.boxHeight + 30);
    expect(scene.open.boxBottom).toBe(scene.rest.boxBottom);
    expect(scene.open.gap).toBe(scene.rest.gap);
    expect(scene.keyboard).toMatchObject({ open: true, focused: true, gap: scene.rest.gap });
    // The keyboard dismissed, one line again, with nothing left under the last row.
    expect(scene.keyboardGone).toEqual(scene.rest);
    // Reading back, what is read stays where it is.
    expect(scene.readingOpen.open).toBe(true);
    expect(scene.readingClosed.open).toBe(false);
    expect(scene.readingOpen.readTop).toBe(scene.reading.readTop);
    expect(scene.readingClosed.readTop).toBe(scene.reading.readTop);
    // A card answered leaves the last row where it was, over an open box too.
    expect(scene.cardOpen.gap).toBe(scene.card.gap);
    expect(scene.cardGone.room).toBeGreaterThan(0);
    expect(scene.cardGoneClosed).toMatchObject({ open: false, room: 0, gap: scene.rest.gap });
    // A draft's first words, and Send from the line.
    expect(scene.draftOpen.boxHeight).toBeGreaterThan(scene.open.boxHeight);
    expect(scene.draft).toMatchObject({ open: false, boxHeight: scene.rest.boxHeight });
    expect(scene.draft.field.scroll).toBe(0);
    expect(scene.sentFromLine.open).toBe(false);
    expect(scene.running).toMatchObject({ open: false, stop: true, send: false });
    expect(scene.stopped.open).toBe(false);
    // A box that takes no words opens at a touch on its line too.
    expect(scene.blocked.open).toBe(false);
    expect(scene.blockedOpen.usage).toBe(true);
    // The list is the page, not a drawer beside a strip of it.
    expect(scene.list).toMatchObject({ listWidth: 360, listShown: true, listOver: true });
    expect(scene.landscape.boxHeight).toBeLessThanOrEqual(56);
    // Tilted and back, the end stays in view above the box, with no room left under it.
    for (const tilt of [scene.tilt1, scene.tilt2, scene.tilt3])
      expect(tilt).toMatchObject({ open: false, room: 0, atEnd: true, gap: scene.upright.gap });
    for (const tilt of [scene.tilt1Back, scene.tilt2Back, scene.tilt3Back])
      expect(tilt).toEqual(scene.upright);
    expect(scene.openTilted).toMatchObject({ open: true, atEnd: true });
    expect(scene.openTiltedBack).toMatchObject({ open: true, atEnd: true, room: 0 });
    // The open thread's own row closes the list and leaves the thread as it is.
    expect(scene.pickedAtEnd).toMatchObject({ listShown: false, gap: scene.upright.gap });
    expect(scene.picked).toMatchObject({ listShown: false, readTop: scene.beforePick.readTop });
    // Stop stands where Send stands, and nothing moves as a turn starts and ends.
    for (const each of [scene.turn, scene.turnDraft, scene.idleDraft])
      expect([each.glyphLeft, each.actRight]).toEqual([scene.idle.glyphLeft, scene.idle.actRight]);
    expect(scene.stoppedTwice).toMatchObject({ open: false, sends: scene.turnDraft.sends });
    expect(scene.sentLater.sends).toBe(scene.turnDraft.sends + 1);
    expect(scene.turnDraft).toMatchObject({ stop: true, send: false });
    // A question with the keyboard up has the room the open box doesn't need: an option and
    // most of the next, where a whole box left 1.4.
    expect(scene.question.options).toBeGreaterThan(1.7);
    expect(scene.addMenu.menuRows).not.toEqual([]);
    for (const height of scene.addMenu.menuRows) expect(height).toBeGreaterThanOrEqual(44);
  });

  test("on a short compact page with the box focused, Subagents isn't drawn, the box takes its short form, and Send stays whole", () => {
    const { landscape, landscapeFocused, keyboard180, keyboard150, portraitFocused } =
      measured.composerLayout;
    expect(landscape.subagents).toBeGreaterThan(0);
    expect(landscape.sendInside).toBe(true);
    expect(landscapeFocused.subagents).toBe(0);
    expect(landscapeFocused.boxHeight).toBeLessThan(landscape.boxHeight);
    for (const scene of [landscapeFocused, keyboard180, keyboard150]) {
      expect(scene.subagents).toBe(0);
      expect(scene.sendInside).toBe(true);
      expect(scene.sendHit).toBe(true);
      expect(scene.sendHeight).toBeGreaterThanOrEqual(40);
    }
    expect(portraitFocused.subagents).toBeGreaterThan(0);
    expect(portraitFocused.sendInside).toBe(true);
  });

  test("on a phone a conversation's subagents fold by swipe or handle press, preserve scroll position, and yield to a pending card with keyboard up", () => {
    const { compact, sized } = measured.phoneSubagents;
    expect(compact).toBe(true);
    const all = [...sized];
    const keyboard = all.pop();
    // Pending card keeps its room and buttons reachable while keyboard is up.
    expect(keyboard.open).toBe("true");
    expect(keyboard.buttons.length).toBeGreaterThanOrEqual(2);
    for (const each of keyboard.buttons) expect(each).toMatchObject({ reached: true });
    expect(keyboard.card.top).toBeGreaterThanOrEqual(0);
    expect(keyboard.line.bottom).toBeLessThanOrEqual(keyboard.card.bottom);
    expect(keyboard.card.bottom).toBeLessThanOrEqual(keyboard.pending.top);
    for (const at of all) {
      const { rests, readUp, folded, unfolded, working, swiped, pressed } = at;
      const size = `${folded.page.width}x${folded.page.height}`;
      expect(rests.before, size).toMatchObject({ room: 0, under: 0, scrolls: true });
      for (const after of [rests.pressed, rests.swiped]) expect(after, size).toEqual(rests.before);
      for (const during of [rests.open, rests.ended])
        expect(during, size).toMatchObject({ room: 0, under: 0, above: rests.before.above });
      expect(readUp.before.under, size).toBeGreaterThan(400);
      for (const after of [readUp.pressed, readUp.open, readUp.swiped, readUp.ended])
        expect(after, size).toMatchObject({ room: 0, at: readUp.before.at });
      for (const read of [folded, unfolded, working]) {
        expect(read.sideways, size).toBe(false);
        expect(read.line.overflows, size).toBe(false);
        expect(read.card.bottom, size).toBeLessThanOrEqual(read.composer.top + 0.5);
      }
      // Swipe down folds from head, handle, or row; handle press also folds.
      expect(swiped.map((line: { open: string }) => line.open)).toEqual(
        Array(3).fill(["false", "true"]).flat(),
      );
      expect(pressed.open, size).toBe("false");
    }
  });

  test("at a phone's size under a finger the agent picker takes the room the screen has, keeps Effort in sight, raises no keyboard and has 40 px tabs", () => {
    const { upright, keyboard, side, short } = measured.pickerLayout;
    for (const { height, ...shown } of [upright, keyboard, side, short])
      for (const each of Object.values(shown) as { top: number; bottom: number }[]) {
        expect(each.top).toBeGreaterThanOrEqual(0);
        expect(each.bottom).toBeLessThanOrEqual(height);
      }
    expect(upright.opened.models.seen).toBeGreaterThanOrEqual(3);
    expect(upright.opened.effort).toEqual({ rows: 5, seen: 5 });
    expect(upright.opened).toMatchObject({ paneAboveFoot: true, planHit: true, fastMode: true });
    expect(upright.looking.models.seen).toBeGreaterThanOrEqual(5);
    expect(keyboard.opened).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: true,
      effortShown: true,
    });
    expect(keyboard.searched).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: false,
      effortShown: false,
      effort: { seen: 0 },
    });
    expect(keyboard.searched.models.seen).toBeGreaterThanOrEqual(1);
    expect(keyboard.cleared).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: true,
      effortShown: true,
    });
    expect(keyboard.cleared.effort.rows).toBe(5);
    expect(side.opened.models.seen).toBeGreaterThanOrEqual(3);
    expect(side.opened.effort.seen).toBeGreaterThanOrEqual(3);
    expect(short.opened.height).toBeLessThan(222);
    expect(short.opened.tabCount).toBe(5);
    for (const [name, shown] of Object.entries({
      upright: upright.opened,
      looking: upright.looking,
      side: side.opened,
      short: short.opened,
    }))
      expect([name, shown.focusMoved, shown.tabs]).toEqual([name, false, true]);
  });
});
