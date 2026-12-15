import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import type { chipPoint, chipPressed } from "./fixtures/shared-parts/chip-controls.tsx";
import type { readFingerTargets } from "./fixtures/shared-parts/finger-targets.tsx";
import type { askState, pageViewState } from "./fixtures/shared-parts/page-view.tsx";
import type {
  paneTabPoint,
  paneTabPress,
  readPaneTabs,
} from "./fixtures/shared-parts/pane-tabs.tsx";
import type {
  drawRowWorkspace,
  rowControls,
  rowPoint,
  rowPress,
} from "./fixtures/shared-parts/title-row-workspace.tsx";

const CHOOSER_EMPTY = "/home/person/Documents/projects/matter-agents/tmp/proof-look-y/repos/hello";

describe.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "shared controls drawn in Chromium",
  () => {
    let drawn: {
      chipControls: {
        density: string;
        card: boolean;
        controls: (ReturnType<typeof chipPoint> & {
          label: string;
          pressed: Awaited<ReturnType<typeof chipPressed>> | null;
        })[];
      }[];
      paneTabs: {
        density: string;
        width: number;
        layout: string;
        count: number;
        before: ReturnType<typeof readPaneTabs>;
        beforeClose: ReturnType<typeof readPaneTabs>;
        hovered: ReturnType<typeof readPaneTabs>;
        presses: {
          index: number;
          point: ReturnType<typeof paneTabPoint>;
          after: Awaited<ReturnType<typeof paneTabPress>>;
        }[];
        closed: Awaited<ReturnType<typeof paneTabPress>>;
      }[];
      fingerTargets: ReturnType<typeof readFingerTargets>;
      belowNative: {
        density: string;
        x: number;
        y: number;
        hit: boolean;
        clicked: boolean;
        hover: boolean;
      }[];
      pointers: {
        density: string;
        floating: boolean;
        mac: boolean;
        headers: boolean;
        nativeWidth: number;
        layout: string;
        scene: Awaited<ReturnType<typeof drawRowWorkspace>>;
        controls: (ReturnType<typeof rowControls>[number] &
          ReturnType<typeof rowPoint> & { hover: boolean } & Awaited<
            ReturnType<typeof rowPress>
          >)[];
      }[];
      pageView: Record<"opened" | "closed" | "again", Awaited<ReturnType<typeof pageViewState>>> &
        Record<"arrived" | "stays" | "late", ReturnType<typeof askState>>;
      // biome-ignore lint/suspicious/noExplicitAny: merged fixture probe shapes.
      chooser: Record<string, any>;
      // biome-ignore lint/suspicious/noExplicitAny: merged fixture probe shapes.
      heldCards: Record<string, any>;
      // biome-ignore lint/suspicious/noExplicitAny: merged fixture probe shapes.
      questionRoom: Record<string, any>;
      sheetHead: {
        items: { label: string; hitsItem: boolean }[];
        after: { sheet: boolean; closedBySheet: boolean; menu: boolean };
      };
    };
    let folder: string;
    let ended: Promise<unknown> | undefined;
    let group: ProcessGroup | undefined;
    let displayGroup: ProcessGroup | undefined;
    afterAll(async () => {
      await group?.kill();
      await ended?.catch(() => {});
      await displayGroup?.kill();
      if (folder) await rm(folder, { recursive: true, force: true });
    });
    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "matter-shared-parts-"));
      const [chooserDir, heldDir, questionDir, sheetDir] = [
        join(folder, "chooser"),
        join(folder, "held"),
        join(folder, "question"),
        join(folder, "sheet"),
      ];
      await Promise.all(
        [chooserDir, heldDir, questionDir, sheetDir].map((dir) => mkdir(dir, { recursive: true })),
      );
      const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
        .map(([name, value]) => `${name}:${value}`)
        .join(";");
      await Promise.all([
        build({
          entryPoints: ["tests/fixtures/shared-parts/page.tsx"],
          outfile: join(folder, "page.js"),
          alias: {
            "@matter/ui/host": resolve("src/ui/host.tsx"),
            "@matter/ui": resolve("src/ui/index.tsx"),
          },
          bundle: true,
          format: "iife",
          platform: "browser",
          jsx: "automatic",
          define: { "process.env.NODE_ENV": '"production"' },
          logLevel: "silent",
        }),
        build({
          entryPoints: ["tests/fixtures/shared-parts/page-view.tsx"],
          outfile: join(folder, "page-view.js"),
          bundle: true,
          format: "iife",
          platform: "browser",
          jsx: "automatic",
          define: { "process.env.NODE_ENV": '"production"' },
          logLevel: "silent",
        }),
        build({
          entryPoints: ["tests/fixtures/chooser-layout/page.tsx"],
          outfile: join(chooserDir, "page.js"),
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
          entryPoints: ["tests/fixtures/held-cards/page.tsx"],
          outfile: join(heldDir, "page.js"),
          bundle: true,
          platform: "browser",
          jsx: "automatic",
          alias: { "@matter/ui": resolve("src/ui/index.tsx") },
          define: { "process.env.NODE_ENV": '"production"' },
          loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
          logLevel: "silent",
        }),
        build({
          entryPoints: ["tests/fixtures/question-room/page.tsx"],
          outfile: join(questionDir, "page.js"),
          bundle: true,
          platform: "browser",
          jsx: "automatic",
          alias: { "@matter/ui": resolve("src/ui/index.tsx") },
          define: { "process.env.NODE_ENV": '"production"' },
          loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
          logLevel: "silent",
        }),
        build({
          entryPoints: ["tests/fixtures/sheet-head/page.tsx"],
          outfile: join(sheetDir, "page.js"),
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
                  await copyFile(args.path, join(sheetDir, file));
                  return {
                    contents: `export default ${JSON.stringify(`./${file}`)};`,
                    loader: "js",
                  };
                });
                builder.onLoad({ filter: /tests[\\/]appearance-fixture\.ts$/ }, () => ({
                  contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
                  loader: "js",
                }));
              },
            },
          ],
        }),
        build({
          entryPoints: ["tests/fixtures/shared-parts/main.ts"],
          outfile: join(folder, "main.cjs"),
          bundle: true,
          platform: "node",
          format: "cjs",
          external: ["electron"],
          logLevel: "silent",
        }),
      ]);
      const css = (
        await Promise.all(
          [
            "tokens",
            "icons",
            "app-shell",
            "form-primitives",
            "floating-window",
            "glass",
            "nucleus",
            "waiting",
            "onboarding",
            "window-workspace",
            "action-menu",
            "compact",
            "devices",
            "quark-page",
            "touch",
          ].map((name) => readFile(`src/renderer/styles/${name}.css`, "utf8")),
        )
      ).join("\n");
      const [stage, settings, conversationCss] = await Promise.all([
        readFile("src/renderer/matter.css", "utf8"),
        readFile("src/renderer/styles/settings.css", "utf8"),
        readFile("src/renderer/styles/conversation.css", "utf8"),
      ]);
      await Promise.all([
        writeFile(
          join(folder, "page-view.html"),
          `<!doctype html><style>
      * { box-sizing: border-box; } body { margin: 0; background: #111; }
      .floating-window.parts-controls { display: block; position: relative; width: 900px; height: 600px; transform: translate(40px, 40px); }
      ${css}\n${conversationCss}</style><script defer src="page-view.js"></script>`,
        ),
        writeFile(
          join(folder, "page.html"),
          `<!doctype html><style>
      :root { --matter-font: sans-serif; --matter-danger: #cc1122; }
      * { box-sizing: border-box; } body { margin: 0; }
      .floating-window.parts-controls { display: block; position: relative; width: 900px; height: 600px; transform: translate(40px, 40px); }
      ${css}\n${settings}\n${stage}
      * { animation: none !important; } :not(.floating-window-header) { transition: none !important; }</style><script defer src="page.js"></script>`,
        ),
        writeFile(
          join(chooserDir, "index.html"),
          `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
        ),
        writeFile(
          join(heldDir, "index.html"),
          `<!doctype html><link rel="stylesheet" href="page.css">
      <style>html,body,#root{min-height:100%;margin:0}body{${theme};background:var(--matter-window);--matter-font:sans-serif}</style>
      <div id="root"></div><script src="page.js"></script>`,
        ),
        writeFile(
          join(questionDir, "index.html"),
          `<!doctype html><link rel="stylesheet" href="page.css">
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
      <div id="root"></div><script src="page.js"></script>`,
        ),
        writeFile(
          join(sheetDir, "index.html"),
          '<!doctype html><link rel="stylesheet" href="page.css"><script defer src="page.js"></script>',
        ),
      ]);
      const sandbox =
        process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
      const electron = createRequire(import.meta.url)("electron");
      const args = [
        // Its windows are up to 1700 wide at fixed sizes: at a person's own
        // scale (300% on a 4K screen is 1280 wide) they wouldn't fit.
        "--force-device-scale-factor=1",
        join(folder, "main.cjs"),
        ...sandbox,
        `--user-data-dir=${join(folder, "electron")}`,
      ];
      // Wide 1920x1200 private Xvfb display (electron-display.ts uses 1280x1024);
      // spawning Xvfb with -displayfd avoids xvfb-run's lock race and 2>&1 stderr merge.
      const env: NodeJS.ProcessEnv = programEnv(process.env, { PARTS_FIXTURE: folder });
      if (process.platform === "linux") {
        const server = spawn(
          "Xvfb",
          ["-displayfd", "3", "-screen", "0", "1920x1200x24", "-noreset", "-nolisten", "tcp"],
          { ...groupLeader, stdio: ["ignore", "ignore", "pipe", "pipe"] },
        );
        displayGroup = groupOf(server);
        let said = "";
        server.stderr?.on("data", (chunk) => {
          said += chunk;
        });
        const display = await new Promise<string>((done, fail) => {
          let number = "";
          (server.stdio[3] as Readable).on("data", (chunk) => {
            number += chunk;
            if (number.includes("\n")) done(number.trim());
          });
          server.once("exit", (code) =>
            fail(new Error(`Xvfb ended (${code}) before it named its display: ${said}`)),
          );
        });
        env.DISPLAY = `:${display}`;
        delete env.XAUTHORITY;
      }
      const launched = spawn(electron, args, {
        ...groupLeader,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      group = groupOf(launched);
      let output = "";
      let errors = "";
      launched.stdout.on("data", (chunk) => {
        output += chunk;
      });
      launched.stderr.on("data", (chunk) => {
        errors += chunk;
      });
      ended = new Promise((done, reject) => {
        launched.once("close", done);
        launched.once("error", reject);
      });
      try {
        const code = await ended;
        const line = output.split("\n").find((each) => each.startsWith("{"));
        if (code !== 0 || !line)
          throw new Error(`Drawing controls failed (${code}): ${errors}\n${output}`.trim());
        drawn = JSON.parse(line);
      } finally {
        if (launched.exitCode === null && launched.signalCode === null) await group.kill();
        await displayGroup?.kill();
        displayGroup = undefined;
      }
    });

    test("a page opened full size by a press covers the whole window from a moved glass window, and put back by Escape or by Enter on its Close is the same frame: its guest loaded once and kept what was done in it", () => {
      const { opened, closed, again } = drawn.pageView;
      expect(opened).toEqual({
        modal: true,
        covers: true,
        same: true,
        loads: 0,
        kept: "done",
        focused: "Close",
      });
      for (const back of [closed, again])
        expect(back).toEqual({
          modal: false,
          covers: false,
          same: true,
          loads: 0,
          kept: "done",
          focused: "Open full size",
        });
    });

    test("a card that asks, arriving while the page is opened and its guest has the person's keys, puts the page back and takes the keys, whichever lands first; one already there leaves a page opened after it open", () => {
      const { arrived, stays, late } = drawn.pageView;
      expect(arrived).toEqual({ typed: "x", focused: true, open: false });
      expect(stays.open).toBe(true);
      expect(late).toEqual({ typed: "y", focused: true, open: false });
    });

    test("under a finger a search field's Clear keeps its small glyph and takes a press 40 px round it", () => {
      const { coarse, glyph, inside, outside } = drawn.fingerTargets;
      expect(coarse).toBe(true);
      expect(glyph).toEqual({ width: 22, height: 22 });
      expect(inside).toEqual([true, true, true, true]);
      expect(outside).toEqual([false, false, false]);
    });

    test("real pointer presses and hover reach every header control, tab, mark and chip at both densities", () => {
      expect(drawn.pointers).toHaveLength(20);
      for (const scene of drawn.pointers) {
        const compact = scene.density === "compact";
        const inRow =
          !scene.floating &&
          (scene.nativeWidth === 1440
            ? compact || !scene.mac
            : scene.nativeWidth === 980 && scene.layout === "grid" && compact);
        expect(
          scene.headers,
          `${scene.density} ${scene.mac} ${scene.nativeWidth} ${scene.layout}`,
        ).toBe(inRow);
        for (const expected of [
          "sidebar",
          "back",
          "Action one",
          "Action two",
          "Action three",
          "about",
          "panel",
          "minimize",
          "focus",
        ])
          expect(scene.controls.filter((control) => control.expected === expected)).toHaveLength(
            scene.scene.panes.length,
          );
        for (const control of scene.controls) {
          const name = `${scene.density} ${scene.floating ? "floating" : scene.mac ? "in row" : "below strip"}: ${control.label}`;
          expect(control.hit, `${name}: hit target (${control.x}, ${control.y})`).toBe(true);
          expect(control.hover, `${name}: hover`).toBe(true);
          expect(control.clicked, `${name}: click`).toBe(true);
          expect(control.effects, `${name}: handler`).toContain(control.expected);
        }
      }
    });

    test("real presses on waiting-line and card arrows change the request, and Later puts it away", () => {
      expect(drawn.chipControls).toHaveLength(4);
      for (const scene of drawn.chipControls) {
        expect(scene.controls.map((c) => c.label)).toEqual([
          "Next request",
          "Previous request",
          "Later",
        ]);
        for (const control of scene.controls) {
          const name = `${scene.density} ${scene.card ? "card" : "line"}: ${control.label}`;
          expect(control.hit, name).toBe(true);
          expect(control.region, `${name}: native hit region`).toBe("no-drag");
          expect(control.pressed?.clicked, name).toBe(true);
          expect(control.pressed?.shown, name).toBe(control.label !== "Later");
          if (control.label !== "Later") {
            expect(control.y, `${name}: inside the row's band`).toBeLessThan(48);
            expect(control.pressed?.position).toBe(
              control.label === "Next request" ? "2 of 2" : "1 of 2",
            );
          }
        }
      }
    });

    test("a real press just below the row under native buttons reaches the page", () => {
      expect(drawn.belowNative).toHaveLength(process.platform === "darwin" ? 0 : 2);
      for (const point of drawn.belowNative) {
        expect(point.y).toBeGreaterThan(48);
        expect(point.hit).toBe(true);
        expect(point.hover).toBe(true);
        expect(point.clicked).toBe(true);
      }
    });

    test("real presses on the narrowest tabs choose their windows and the selected close alone closes one", () => {
      for (const { before, presses, closed } of drawn.paneTabs.filter((s) => s.count === 7)) {
        expect(presses).toHaveLength(6);
        for (const { index, point, after } of presses) {
          expect(before.tabs[index]?.box.width).toBeCloseTo(before.tabs.at(-1)?.box.width ?? 0, 0);
          expect(point.hit).toBe(true);
          expect(after.trusted).toBe(true);
          expect(after.open).toEqual(before.open);
          expect(after.selected).toBe(before.open[index + 2]);
          expect(after.tabs[index]?.selected).toBe(true);
        }
        expect(closed.trusted).toBe(true);
        expect(closed.open).toEqual(before.open.filter((id) => id !== before.selected));
      }
    });

    test("an unselected close appears beside its title only with room and closes that window alone", () => {
      const scenes = drawn.paneTabs.filter((s) => s.count === 2);
      expect(scenes).toHaveLength(2);
      for (const { beforeClose, hovered, closed } of scenes) {
        const tab = beforeClose.tabs[1],
          over = hovered.tabs[1];
        if (!tab || !over) throw Error("No unselected tab");
        expect(tab.selected).toBe(false);
        expect(tab.closeShown).toBe(false);
        expect(over.closeShown).toBe(true);
        expect(over.close.left).toBeGreaterThanOrEqual(over.icon.right);
        expect(over.close.left).toBeGreaterThanOrEqual(over.label.right - 1 / 64);
        expect(over.label).toEqual(tab.label);
        expect(closed.trusted).toBe(true);
        expect(closed.selected).toBe(beforeClose.selected);
        expect(closed.open).toEqual(beforeClose.open.slice(0, -1));
      }
    });

    test("Matter's chooser keeps its size and its controls in place as a folder turns out empty, so a second press on Up goes up", () => {
      const { full, emptied, pressed, answered } = drawn.chooser;
      expect(emptied.folder).toBe(CHOOSER_EMPTY);
      expect(emptied.sheet).toEqual(full.sheet);
      expect(emptied.up).toEqual(full.up);
      expect(emptied.choose).toEqual(full.choose);
      expect(answered).toBeNull();
      expect(pressed?.folder).toBe(CHOOSER_EMPTY.slice(0, CHOOSER_EMPTY.lastIndexOf("/")));
      expect(pressed.path).toMatchObject({ cut: true, end: true });
      expect(full.hidden).toEqual({ words: "Show hidden", holds: true, shown: true });
      expect(full.toggle).toBe("Show hidden");
    });

    test("a sent message's chips sit side by side at its end, none over another, and wrap onto lines that each end at its end when narrow; a real press opens a chip's peek in the window and Escape closes it; Tab reaches a chip; a call's card's way out sits at its step row's end", () => {
      const { rest, peeked, closed, focus } = drawn.heldCards;
      expect(rest.rows).toEqual({
        ltr: { inRow: true, clear: true, atEnd: true },
        rtl: { inRow: true, clear: true, atEnd: true },
      });
      expect(rest.apart).toBe(true);
      // Each chip as [left, top, width, height].
      const sent: [number, number, number, number][] = rest.sent;
      expect(new Set(sent.map(([, top]) => top)).size).toBe(1);
      expect(
        rest.sentEnd - Math.max(...sent.map(([left, , width]) => left + width)),
      ).toBeLessThanOrEqual(1);
      // At 260 px they wrap: more than one line, each chip inside the row and
      // each line ending at the row's end.
      const narrow: [number, number, number, number][] = rest.narrow;
      const [boxLeft, , boxWidth] = rest.narrowBox;
      const lines = Map.groupBy(narrow, ([, top]) => top);
      expect(narrow).toHaveLength(3);
      expect(lines.size).toBeGreaterThan(1);
      for (const [left, , width] of narrow) {
        expect(left).toBeGreaterThanOrEqual(boxLeft - 1);
        expect(left + width).toBeLessThanOrEqual(boxLeft + boxWidth + 1);
      }
      for (const line of lines.values()) {
        expect(
          boxLeft + boxWidth - Math.max(...line.map(([left, , width]) => left + width)),
        ).toBeLessThanOrEqual(1);
      }
      expect(rest.peek).toBeNull();
      expect(peeked.peek).toEqual({ inWindow: true });
      expect(peeked.pressed).toEqual({ beside: [], large: [], opened: [] });
      expect(closed.peek).toBeNull();
      expect(
        focus.onChip,
        `Tab from "Before the items" should reach the first sent chip: ${JSON.stringify(focus)}`,
      ).toBe(true);
    });

    test("a card of several questions takes no more than the conversation's room and scrolls by wheel and keys; an approval keeps its room too", () => {
      const { before, wheeled, focused } = drawn.questionRoom;
      expect(before.three).toMatchObject({
        cardInRoom: true,
        declineInRoom: true,
        sendInRoom: true,
        scrolls: true,
        scrollTop: 0,
      });
      expect(wheeled.three.scrollTop).toBeGreaterThan(0);
      expect(focused.inView).toBe(true);
      expect(before.one).toMatchObject({ cardInRoom: true, declineInRoom: true, scrolls: false });
      expect(before.one.height).toBe(before.oneTall.height);
      expect(before.approval).toEqual({ cardInRoom: true, answersInRoom: true });
    });

    test("the head's More opened over a window's sheet takes its own presses, at a phone's width", () => {
      const { items, after } = drawn.sheetHead;
      expect(items.map((item) => item.label)).toEqual(["About this quark", "Close window"]);
      expect(
        items.every((item) => item.hitsItem),
        JSON.stringify(items),
      ).toBe(true);
      expect(after).toEqual({ sheet: true, closedBySheet: false, menu: false });
    });
  },
);
