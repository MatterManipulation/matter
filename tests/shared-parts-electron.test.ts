import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";
import { TITLE_ROW_HEIGHT } from "../src/renderer/title-row.ts";
import type { chipPoint, chipPressed } from "./fixtures/shared-parts/chip-controls.tsx";
import type { readCompactHead, readComputerTabs } from "./fixtures/shared-parts/compact-head.tsx";
import type {
  readFingerTargets,
  readSmallReaches,
  readTargetsTogether,
} from "./fixtures/shared-parts/finger-targets.tsx";
import type { draw } from "./fixtures/shared-parts/page.tsx";
import type { askState, pageViewState } from "./fixtures/shared-parts/page-view.tsx";
import type {
  paneTabPoint,
  paneTabPress,
  readPaneTabs,
} from "./fixtures/shared-parts/pane-tabs.tsx";
import type { drawTitleRow } from "./fixtures/shared-parts/title-row.tsx";
import type { readRowWords, WordsCase } from "./fixtures/shared-parts/title-row-words.tsx";
import type {
  drawRowWorkspace,
  rowControls,
  rowFocus,
  rowPoint,
  rowPress,
} from "./fixtures/shared-parts/title-row-workspace.tsx";

describe.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "shared controls drawn in Chromium",
  () => {
    let drawn: Awaited<ReturnType<typeof draw>> & {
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
      words: (ReturnType<typeof readRowWords> & { density: string; mode: WordsCase })[];
      compactHead: Awaited<ReturnType<typeof readCompactHead>>;
      mousePill: Awaited<ReturnType<typeof readCompactHead>>;
      pills: (Awaited<ReturnType<typeof readCompactHead>> & {
        on: string;
        plain: boolean;
        short: boolean;
      })[];
      fingerTargets: ReturnType<typeof readFingerTargets>;
      smallReaches: ReturnType<typeof readSmallReaches>;
      targetsTogether: ReturnType<typeof readTargetsTogether>;
      computerTabs: ReturnType<typeof readComputerTabs>;
      longComputerTabs: ReturnType<typeof readComputerTabs>;
      longComputerHead: ReturnType<typeof readComputerTabs>;
      loneHeads: ({ quark: string } & ReturnType<typeof readComputerTabs>)[];
      crowdedTabs: ({ count: number; width: number } & ReturnType<typeof readComputerTabs>)[];
      halfPaneTabs: ({ count: number } & ReturnType<typeof readComputerTabs>)[];
      alikeTabs: ({ count: number } & ReturnType<typeof readComputerTabs>)[];
      belowNative: {
        density: string;
        x: number;
        y: number;
        hit: boolean;
        clicked: boolean;
        hover: boolean;
      }[];
      titleRow: Awaited<ReturnType<typeof drawTitleRow>>;
      pointers: {
        density: string;
        floating: boolean;
        mac: boolean;
        headers: boolean;
        nativeWidth: number;
        layout: string;
        scene: Awaited<ReturnType<typeof drawRowWorkspace>>;
        focus: Awaited<ReturnType<typeof rowFocus>>;
        controls: (ReturnType<typeof rowControls>[number] &
          ReturnType<typeof rowPoint> & { hover: boolean } & Awaited<
            ReturnType<typeof rowPress>
          >)[];
      }[];
      workspaces: Awaited<ReturnType<typeof drawRowWorkspace>>[];
      pageView: Record<"opened" | "closed" | "again", Awaited<ReturnType<typeof pageViewState>>> &
        Record<"arrived" | "stays" | "late", ReturnType<typeof askState>>;
    };
    let folder: string;
    let ended: Promise<unknown> | undefined;
    let group: ProcessGroup | undefined;
    afterAll(async () => {
      await group?.kill();
      await ended?.catch(() => {});
      if (folder) await rm(folder, { recursive: true, force: true });
    });
    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "matter-shared-parts-"));
      await build({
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
      });
      // A page an agent showed, in a page of its own.
      await build({
        entryPoints: ["tests/fixtures/shared-parts/page-view.tsx"],
        outfile: join(folder, "page-view.js"),
        bundle: true,
        format: "iife",
        platform: "browser",
        jsx: "automatic",
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
      });
      await build({
        entryPoints: ["tests/fixtures/shared-parts/main.ts"],
        outfile: join(folder, "main.cjs"),
        bundle: true,
        platform: "node",
        external: ["electron"],
        logLevel: "silent",
      });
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
      const stage = await readFile("src/renderer/matter.css", "utf8");
      const settings = await readFile("src/renderer/styles/settings.css", "utf8");
      await writeFile(
        join(folder, "page-view.html"),
        `<!doctype html><style>
      * { box-sizing: border-box; } body { margin: 0; background: #111; }
      .floating-window.parts-controls { display: block; position: relative; width: 900px; height: 600px; transform: translate(40px, 40px); }
      ${css}\n${await readFile("src/renderer/styles/conversation.css", "utf8")}</style><script defer src="page-view.js"></script>`,
      );
      await writeFile(
        join(folder, "page.html"),
        `<!doctype html><style>
      :root { --matter-font: sans-serif; --matter-danger: #cc1122; }
      * { box-sizing: border-box; } body { margin: 0; }
      .floating-window.parts-controls { display: block; position: relative; width: 900px; height: 600px; transform: translate(40px, 40px); }
      ${css}\n${settings}\n${stage}
      * { animation: none !important; } :not(.floating-window-header) { transition: none !important; }</style><script defer src="page.js"></script>`,
      );
      const sandbox =
        process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
      const electron = createRequire(import.meta.url)("electron");
      const args = [
        // Its windows are up to 1440 wide at fixed sizes: at a person's own
        // scale (300% on a 4K screen is 1280 wide) they wouldn't fit.
        "--force-device-scale-factor=1",
        join(folder, "main.cjs"),
        ...sandbox,
        `--user-data-dir=${join(folder, "electron")}`,
      ];
      // Other Electron fixtures share DISPLAY and can clear this window's native hover.
      // Its own display keeps real pointer input independent of their windows.
      const isolated = process.platform === "linux";
      const launched = spawn(
        isolated ? "xvfb-run" : electron,
        isolated
          ? [
              "-a",
              "-f",
              join(folder, "Xauthority"),
              "-s",
              "-screen 0 1920x1200x24 -noreset",
              electron,
              ...args,
            ]
          : args,
        {
          ...groupLeader,
          env: { ...process.env, PARTS_FIXTURE: folder },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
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
        if (code !== 0 || !line) throw new Error(`Drawing controls failed (${code}): ${errors}`);
        drawn = JSON.parse(line);
      } finally {
        if (launched.exitCode === null && launched.signalCode === null) await group.kill();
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
      // A quark's own card (useAsking), the frame's own focus landing after the page gave it the keys.
      expect(late).toEqual({ typed: "y", focused: true, open: false });
    });

    test("a long title stays whole with room and is cut only by its layout when narrow", () => {
      expect(drawn.words).toHaveLength(16);
      for (const scene of drawn.words.filter((s) => s.mode === "title" || s.mode === "narrow")) {
        expect(scene.title.text).toBe(
          "Atlas · developer.mozilla.org · CSS container queries and containment for responsive layouts | MDN",
        );
        const cuts = scene.parts.filter((p) => p.overflow === "hidden" && p.scroll > p.client + 1);
        expect(cuts).toHaveLength(scene.mode === "title" ? 0 : 1);
        if (scene.mode === "narrow") expect(cuts[0]?.ellipsis).toBe("ellipsis");
      }
    });
    test("under a finger a search field's Clear keeps its small glyph and takes a press 40 px round it", () => {
      const { coarse, glyph, inside, outside } = drawn.fingerTargets;
      expect(coarse).toBe(true);
      expect(glyph).toEqual({ width: 22, height: 22 });
      expect(inside).toEqual([true, true, true, true]);
      expect(outside).toEqual([false, false, false]);
    });
    test("under a finger every small control Settings draws takes a press 40 px across and high, its look unchanged: a switch and a copy beside an address in their real rows, a heading that leads to its quark, a link in a sentence, a field", () => {
      for (const [label, { width, height }] of Object.entries(drawn.smallReaches))
        expect([label, width >= 39, height >= 39]).toEqual([label, true, true]);
    });
    test("under a finger the controls Settings sets side by side each take 40 px and no two targets overlap: a quark's Tools On/Off, and a failure notice's links as they wrap", () => {
      const { sizes, overlaps } = drawn.targetsTogether;
      expect(sizes.map(({ name }) => name)).toEqual([
        "On",
        "Start again",
        "Ask Matter to fix it",
        "Its log",
      ]);
      for (const { name, width, height } of sizes)
        expect([name, width >= 39.5, height >= 39.5]).toEqual([name, true, true]);
      expect(overlaps).toEqual([]);
    });
    test("under a finger at 360 the pill holds the place it shows on one line, Back and the computer's icon, and its sheet the rest, each a finger's target", () => {
      const { width, coarse, compact, window, header, body, sign, pill, controls, words } =
        drawn.compactHead;
      const { computer, sheet } = drawn.compactHead;
      expect([width, coarse, compact]).toEqual([360, true, true]);
      // Edge to edge from the top, though one window was put away and another small.
      expect(window).toMatchObject({ left: 0, top: 0, right: 360 });
      expect(header.top).toBe(0);
      expect(header.height).toBe(TITLE_ROW_HEIGHT);
      expect(body.top).toBe(TITLE_ROW_HEIGHT);
      expect(controls.map(({ name }) => name)).toEqual([
        "Back",
        expect.stringMatching(/^More for Atlas/),
      ]);
      for (const control of controls) {
        expect(control.height).toBeGreaterThanOrEqual(40);
        expect(control.right - control.left).toBeGreaterThanOrEqual(40);
        expect(control.left).toBeGreaterThanOrEqual(pill.left);
        expect(control.right).toBeLessThanOrEqual(pill.right);
      }
      expect(pill.left).toBeGreaterThanOrEqual(sign?.right ?? Number.POSITIVE_INFINITY);
      expect(words.text).toBe(
        "Atlas · A thread with a long name that cannot fit beside the head's controls",
      );
      // The quark's name gives way whole, its icon standing for it.
      expect([words.quark, words.place, words.icon]).toEqual([false, true, true]);
      expect(computer?.label).toBe("Mac");
      expect(sheet.items.map(({ label }) => label)).toEqual([
        "Action one",
        "Action two",
        "Action three",
        "Show sidebar",
        "Show right panel",
        "About this quark",
        "Close window",
      ]);
      for (const item of sheet.items)
        expect([item.label, item.hit, item.height >= 44]).toEqual([item.label, true, true]);
      expect(sheet.text).toContain("A thread with a long name that cannot fit");
      expect(sheet.text).toContain("Atlas · Mac");
      expect(sheet.top).toBeGreaterThanOrEqual(pill.bottom);
      expect([sheet.left >= 0, sheet.right <= 360]).toEqual([true, true]);
    });
    test("at every phone's width and on its side the pill is one line clear of the mark and an ask's sign, as wide as its words need, a long title taking what there is", () => {
      for (const head of drawn.pills) {
        const at = [head.width, head.plain, head.short];
        const { pill, words, mark, sign, computer } = head;
        expect([at, words.lines]).toEqual([at, 1]);
        expect([at, pill.height]).toEqual([at, 40]);
        expect([at, pill.left > Math.max(mark, sign?.right ?? 0)]).toEqual([at, true]);
        expect([at, pill.right <= head.width - 8]).toEqual([at, true]);
        // Its quark's name whole or gone, and a place never cut to keep it.
        expect([at, words.place, words.icon]).toEqual([at, true, true]);
        expect([at, words.quark]).toEqual([at, head.short]);
        if (head.short) expect([at, words.whole]).toEqual([at, true]);
        if (head.short) {
          // On the page's middle where it fits there clear of the mark, else
          // just past the mark, with nothing of it empty.
          const centred = Math.abs((pill.left + pill.right) / 2 - head.width / 2) <= 1;
          const pastMark = pill.left - Math.max(mark, sign?.right ?? 0) <= 11;
          expect([at, centred || pastMark]).toEqual([at, true]);
        } else if (head.width < 800) {
          expect([at, pill.right]).toEqual([at, head.width - 8]);
          expect([at, words.shown >= 60]).toEqual([at, true]);
        }
        expect([at, computer?.label]).toEqual([at, head.on || undefined]);
        if (computer) expect([at, computer.right <= pill.right]).toEqual([at, true]);
      }
    });
    test("under a mouse a long title leaves a strip of the row to move Matter's window by", () => {
      const { width, coarse, compact, pill, words, drag } = drawn.mousePill;
      expect([width, coarse, compact, words.whole]).toEqual([420, false, true, false]);
      expect(width - pill.right).toBeGreaterThanOrEqual(64);
      expect(drag).toEqual({ strip: "drag", pill: "no-drag" });
      // A finger moves no window: there the title has that room.
      expect(drawn.pills.find(({ plain, short }) => plain && !short)?.pill.right).toBe(312);
    });
    test("in a 466 px pane the window's head keeps its quark whole and its place's first letters, a long computer's name giving way; as tabs, by the same rule", () => {
      // Two windows as tabs beside nine controls: the one in front, as any
      // tab, keeps its quark whole; its place goes, then its computer's name.
      expect(drawn.computerTabs.head).toMatchObject({
        quark: { whole: true },
        computer: { whole: false },
      });
      expect(drawn.computerTabs.head.place?.shown).toBeLessThanOrEqual(2);
      // One window, a long place on a computer with a long name, and no icon
      // in its head: what the window is stays whole, what it shows keeps its
      // first letters, and where it is gives way.
      const { quark, place, computer } = drawn.longComputerHead.head;
      expect(quark?.whole).toBe(true);
      expect(place?.shown).toBeGreaterThanOrEqual(20);
      expect(computer?.whole).toBe(false);
      expect(computer?.shown).toBeGreaterThanOrEqual(48);
    });
    test("a window's head alone reserves its quark's own name and its place's first letters, no more: a short title leaves no room beside a cut computer's name, and a wide quark's name stays whole", () => {
      const [short, wide] = drawn.loneHeads;
      // A short title: the long computer's name takes the room there is.
      expect(short?.head.quark?.whole).toBe(true);
      expect(short?.head.place?.whole).toBe(true);
      expect(short?.head.computer?.whole).toBe(false);
      expect(short?.head.gap).toBeLessThanOrEqual(8);
      // A quark's name wider than 8em: whole, the computer's name giving way.
      expect(wide?.head.quark?.whole).toBe(true);
      expect(wide?.head.place?.shown).toBeGreaterThanOrEqual(20);
      expect(wide?.head.computer?.whole).toBe(false);
    });
    test("in a 466 px pane crowded to its tabs' icons, the tab in front is as wide as any other; with room, six tabs keep its name whole", () => {
      const [crowded, six] = drawn.crowdedTabs;
      // A wide pane: everything fits, so nothing gives way.
      expect([six?.count, six?.head.words?.whole, six?.head.computer?.whole]).toEqual([
        6,
        true,
        true,
      ]);
      const front = crowded?.tabs.find(({ selected }) => selected);
      const behind = crowded?.tabs.filter(({ selected }) => !selected) ?? [];
      expect(behind.length).toBeGreaterThan(5);
      for (const tab of behind) expect(tab.width).toBeCloseTo(front?.width ?? -1, 0);
      expect(crowded?.head.computer?.whole).toBe(false);
    });
    test("in a 590 px pane of two, three or five tabs with a long computer's name, every tab keeps its quark whole: its place gives way first, then its computer's name, which ends in an ellipsis", () => {
      expect(drawn.halfPaneTabs.map(({ count }) => count)).toEqual([2, 3, 5]);
      for (const { count, tabs, head } of drawn.halfPaneTabs) {
        for (const tab of tabs) {
          // What the window is stays whole.
          expect([count, tab.text, tab.quark?.whole]).toEqual([count, tab.text, true]);
          // Where it is gives way only once what it shows has, and then at a word's end.
          if (tab.on && !tab.on.whole) {
            expect([count, tab.text, tab.on.ellipsis]).toEqual([count, tab.text, true]);
            // The tab in front keeps its place's first letters (below).
            if (tab.place && !tab.selected)
              expect([count, tab.text, tab.place.shown]).toEqual([count, tab.text, 0]);
          }
        }
        // The tab in front: its project whole, its place giving way to its first
        // letters before its computer does.
        expect([count, head.quark?.whole]).toEqual([count, true]);
        if (head.computer && !head.computer.whole)
          expect([count, (head.place?.shown ?? 0) <= 40]).toEqual([count, true]);
      }
    });
    test("in a 466 px pane, two windows of one quark on two computers keep their quark whole beside nine controls, where they are giving way at a word's end", () => {
      const { tabs } = drawn.computerTabs;
      expect(tabs.map(({ text }) => text)).toEqual([
        "Terminal · Home · Mac",
        "Terminal · Home · Studio",
      ]);
      // Each tab keeps words, not its icon alone: its quark whole.
      for (const tab of tabs) expect([tab.width > 40, tab.quark?.whole]).toEqual([true, true]);
      // The other's place goes first, then its computer, which ends in an ellipsis.
      const [, other] = tabs;
      expect(other?.on).toMatchObject({ whole: false, ellipsis: true });
      expect(other?.place?.shown).toBeLessThanOrEqual(2);
    });
    test("tabs of one quark at one place keep their computer's icon at every width and count, the words giving way before it", () => {
      expect(drawn.alikeTabs.map(({ count }) => count)).toEqual([2, 3, 6, 11]);
      for (const { count, tabs } of drawn.alikeTabs)
        for (const [at, tab] of tabs.entries())
          expect([count, at, tab.icon]).toEqual([count, at, true]);
      // In the 466 px strip the second tab's words are past its end: its icons aren't.
      expect(drawn.alikeTabs[0]?.tabs[1]?.inSight).toBe(true);
      // Crowded, words did give way, so the icon outlasted them.
      const crowded = drawn.alikeTabs.at(-1)?.tabs.filter(({ selected }) => !selected) ?? [];
      expect(crowded.some((tab) => tab.on && !tab.on.whole)).toBe(true);
      const [pair] = drawn.alikeTabs;
      expect(pair?.tabs.every((tab) => tab.quark?.whole)).toBe(true);
    });
    test("every separator in a window name has equal room, wide or cut", () => {
      const scenes = drawn.words.filter((s) => s.mode === "title" || s.mode === "narrow");
      expect(scenes).toHaveLength(4);
      for (const scene of scenes) {
        expect(scene.title.text).toBe(
          "Atlas · developer.mozilla.org · CSS container queries and containment for responsive layouts | MDN",
        );
        expect(scene.separators).toHaveLength(2);
        const [first, second] = scene.separators;
        expect(second?.before).toBeCloseTo(first?.before ?? 0, 1);
        expect(second?.after).toBeCloseTo(first?.after ?? 0, 1);
      }
    });
    test("the waiting chip shares spare room with the title and keeps words down to its floor", () => {
      for (const scene of drawn.words.filter((s) => s.mode === "chip" || s.mode === "floor")) {
        expect(scene.chip).not.toBeNull();
        if (!scene.chip) throw Error("No chip");
        expect(scene.headerStart).toBeGreaterThanOrEqual(scene.chip.right);
        expect(scene.chip.text.client).toBeGreaterThanOrEqual(32);
        for (const button of scene.chip.buttons) {
          expect(button.left).toBeGreaterThanOrEqual(scene.chip.left - 1);
          expect(button.right).toBeLessThanOrEqual(scene.chip.right + 1);
        }
        expect(scene.chip.text.text).toContain("Matter's agent");
        expect(scene.chip.text.text).toContain(
          "Review /tmp/riverside-field-guide before sharing it",
        );
        const cuts = [scene.chip.text, ...scene.chip.parts].filter(
          (p) => p.overflow === "hidden" && p.scroll > p.client + 1,
        );
        if (scene.mode === "chip") {
          expect(scene.chip.width).toBeGreaterThan(360);
          expect(cuts).toHaveLength(0);
          expect(
            scene.parts.filter((p) => p.overflow === "hidden" && p.scroll > p.client + 1),
          ).toHaveLength(0);
        } else {
          expect(scene.chip.width).toBeCloseTo(224, 0);
          expect(cuts).toHaveLength(1);
          expect(cuts[0]?.ellipsis).toBe("ellipsis");
        }
      }
    });
    test("short chips take only their words and a long caller keeps its whole name with room", () => {
      for (const scene of drawn.words.filter(
        (s) => s.mode === "install" || s.mode === "long-who",
      )) {
        if (!scene.chip) throw Error("No chip");
        expect(scene.headerStart).toBeGreaterThanOrEqual(scene.chip.right);
        expect(scene.chip.text.scroll).toBeLessThanOrEqual(scene.chip.text.client + 1);
        for (const part of scene.chip.parts)
          if (part.overflow === "hidden") expect(part.scroll).toBeLessThanOrEqual(part.client + 1);
        if (scene.mode === "install") {
          expect(scene.chip.width).toBeLessThan(144);
          expect(
            scene.parts.filter((p) => p.overflow === "hidden" && p.scroll > p.client + 1),
          ).toHaveLength(0);
        } else
          expect(scene.chip.text.text).toContain(
            "Riverside field guide: the Meadow loop and the final review",
          );
      }
    });
    test("a card below the mark reserves no row space and never moves the header", () => {
      for (const density of ["comfortable", "compact"]) {
        const closed = drawn.words.find((s) => s.density === density && s.mode === "none"),
          opened = drawn.words.find((s) => s.density === density && s.mode === "card");
        if (!closed || !opened) throw Error("No card comparison");
        expect(opened.card).toBe(true);
        expect(closed.card).toBe(false);
        expect(opened.beside.width).toBe(0);
        expect(opened.rowStart).toBeCloseTo(opened.beside.left, 1);
        expect(opened.headerStart).toBeCloseTo(closed.headerStart, 3);
      }
    });
    test("a header below the title row, tiled in a lower row or floating, keeps its own room at both sides", () => {
      const below = drawn.workspaces.flatMap(({ panes }) =>
        panes.flatMap(({ header }) => (header && !header.inRow ? [header] : [])),
      );
      // A grid's lower row and floating windows are among them.
      expect(below.length).toBeGreaterThan(4);
      for (const header of below) expect([header.start, header.end]).toEqual([14, 8]);
    });
    test("every frame control stays inside its pane and clear of native controls", () => {
      for (const { width, mac, waiting, panes, fit, chip, opened } of drawn.workspaces) {
        // Beside the widest mark a Mac's Three columns keeps its headers
        // below the row up to 1556 px (`tests/title-row.test.ts`).
        expect(fit.headers).toBe(false);
        expect(chip.box.width).toBeLessThanOrEqual(fit.chip.maxWidth);
        expect(chip.wordsShown).toBe(fit.chip.words);
        expect(chip.title.length).toBeGreaterThan(0);
        expect(opened).toBe(true);
        if (waiting) expect(chip.signShown).toBe(true);
        for (const pane of panes)
          for (const button of pane.buttons) {
            expect(button.box.left, button.label ?? "").toBeGreaterThanOrEqual(pane.box.left);
            expect(button.box.right, button.label ?? "").toBeLessThanOrEqual(pane.box.right);
            if (button.box.top < 48) {
              expect(button.box.left).toBeGreaterThanOrEqual(mac ? 76 : 0);
              expect(button.box.right).toBeLessThanOrEqual(mac ? width : width - 114);
            }
          }
      }
    });
    test("real pointer presses and hover reach every header control, tab, mark and chip at both densities", () => {
      expect(drawn.pointers).toHaveLength(20);
      for (const scene of drawn.pointers) {
        // Beside the widest mark, Three columns at 1440 keeps its headers in
        // the row past Linux's buttons, and past a Mac's lights only where
        // compact density draws the page smaller; at 980 only compact's Four
        // panes does.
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
    test("native buttons have a separate gap, hairline and square corner only beside an in-row header", () => {
      for (const { mac, headers, scene } of drawn.pointers) {
        for (const pane of scene.panes) {
          if (!mac && headers) {
            expect(pane.corner).toBe("0px");
            expect(pane.line).not.toBeNull();
            if (!pane.line) throw new Error("No native separator");
            expect(pane.line.width * (scene.density === "compact" ? 0.9 : 1)).toBeCloseTo(1, 3);
            expect(pane.line.height).toBeGreaterThan(0);
            expect(pane.line.colour).toBe(pane.line.border);
            const nativeStart = scene.width - 114 / (scene.density === "compact" ? 0.9 : 1);
            for (const button of pane.buttons)
              expect(button.box.right).toBeLessThanOrEqual(nativeStart - 16);
            expect(pane.line.right).toBeLessThan(nativeStart);
            expect(pane.line.left).toBeGreaterThan(
              Math.max(...pane.buttons.map((button) => button.box.right)),
            );
          } else {
            expect(pane.line).toBeNull();
            expect(pane.corner).not.toBe("0px");
          }
        }
      }
    });
    test("tabs keep words while the strip can hold them", () => {
      for (const { nativeWidth, mac, floating, scene } of drawn.pointers)
        if (nativeWidth === 1440 && mac && !floating)
          for (const pane of scene.panes)
            for (const tab of pane.tabs) expect(tab.words?.width).toBeGreaterThan(0);
    });
    test("seven pane tabs stay inside the strip with one long title selected", () => {
      const scenes = drawn.paneTabs.filter((s) => s.count === 7);
      expect(scenes).toHaveLength(2);
      for (const { before } of scenes) {
        expect(before.tabs).toHaveLength(7);
        expect(before.scrollWidth).toBeLessThanOrEqual(before.clientWidth);
        expect(before.scroll).toBe(0);
        for (const tab of before.tabs) {
          expect(tab.box.left).toBeGreaterThanOrEqual(before.strip.left - 1 / 64);
          expect(tab.box.right).toBeLessThanOrEqual(before.strip.right + 1 / 64);
        }
        const widths = before.tabs.filter((tab) => !tab.selected).map((tab) => tab.box.width);
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
        expect(before.tabs.find((tab) => tab.selected)?.cut).toBe(true);
      }
    });
    test("real presses on the narrowest tabs choose their windows and the selected close alone closes one", () => {
      for (const { before, presses, closed } of drawn.paneTabs.filter((s) => s.count === 7)) {
        expect(presses).toHaveLength(6);
        for (const { index, point, after } of presses) {
          // Every tab is one width, the one in front among them.
          expect(before.tabs[index]?.box.width).toBeCloseTo(before.tabs.at(-1)?.box.width ?? 0, 0);
          expect(before.tabs[index]?.box.width).toBeGreaterThanOrEqual(58);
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
    test("Three columns keeps every tab in its pane at 980 and inside title-row insets at 1440", () => {
      const scenes = drawn.paneTabs.filter((s) => s.count === 3);
      expect(scenes).toHaveLength(4);
      for (const { before, width, density } of scenes) {
        // Beside the widest mark, at 1440 where compact density draws the page smaller.
        if (width === 1440 && density === "compact") expect(before.inRow).toBe(true);
        expect(before.tabs).toHaveLength(3);
        expect(before.scrollWidth).toBeLessThanOrEqual(before.clientWidth);
        for (const tab of before.tabs) {
          expect(tab.box.left).toBeGreaterThanOrEqual(before.strip.left - 1 / 64);
          expect(tab.box.right).toBeLessThanOrEqual(before.strip.right + 1 / 64);
          expect(tab.icon.right).toBeLessThanOrEqual(tab.box.right);
        }
      }
    });
    test("a pane scrolls only after every tab reaches its minimum and keeps the selected tab in view", () => {
      const scenes = drawn.paneTabs.filter((s) => s.count === 12);
      expect(scenes).toHaveLength(2);
      for (const { before } of scenes) {
        expect(before.scrollWidth).toBeGreaterThan(before.clientWidth);
        expect(before.scroll).toBeGreaterThan(0);
        for (const tab of before.tabs) {
          // Icon and close, whichever is in front.
          expect(tab.box.width).toBeCloseTo(58, 1);
          if (tab.selected) {
            // In view, to within half a pixel: under compact density's zoom
            // its width is no whole number of device pixels.
            expect(tab.box.left).toBeGreaterThanOrEqual(before.strip.left - 0.5);
            expect(tab.box.right).toBeLessThanOrEqual(before.strip.right + 0.5);
            expect(tab.close.left).toBeGreaterThanOrEqual(tab.icon.right);
          }
        }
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
        expect(tab.box.width).toBeGreaterThanOrEqual(80);
        expect(over.closeShown).toBe(true);
        expect(over.close.left).toBeGreaterThanOrEqual(over.icon.right);
        expect(over.close.left).toBeGreaterThanOrEqual(over.label.right - 1 / 64);
        expect(over.label).toEqual(tab.label);
        expect(closed.trusted).toBe(true);
        expect(closed.selected).toBe(beforeClose.selected);
        expect(closed.open).toEqual(beforeClose.open.slice(0, -1));
      }
    });
    test("a selected tab's close stays past its own icon in narrow panes", () => {
      for (const { scene } of drawn.pointers)
        for (const pane of scene.panes)
          for (const tab of pane.tabs)
            if (tab.selected && tab.icon && tab.close)
              expect(tab.close.left).toBeGreaterThanOrEqual(tab.icon.right);
    });
    test("the mark's focus outline stays in its row and first Floating placements keep the stage margin", () => {
      for (const { focus, floating, scene } of drawn.pointers) {
        expect(focus.top).toBeGreaterThanOrEqual(12 - 1 / 64);
        expect(focus.bottom).toBeLessThanOrEqual(48);
        if (floating)
          for (const pane of scene.panes) {
            expect(pane.box.left).toBeGreaterThanOrEqual(12 - 1 / 64);
            expect(pane.box.right).toBeLessThanOrEqual(scene.width - 12 + 1 / 64);
            expect(pane.box.bottom).toBeLessThanOrEqual(scene.height - 12 + 1 / 64);
          }
      }
    });
    test("the mark's menu and cards fit narrow and wide windows past either platform's buttons", () => {
      for (const { menu, waiting, notification, install, width } of drawn.titleRow)
        for (const surface of [menu, waiting, notification, install]) {
          expect(surface.left).toBeGreaterThanOrEqual(12);
          expect(surface.right).toBeLessThanOrEqual(width - 12);
          expect(surface.top).toBeGreaterThanOrEqual(48);
        }
    });
    test("a reporting install stays within the width the title row measures for it", () => {
      for (const { line, beside } of drawn.titleRow) {
        expect(line.left).toBeGreaterThanOrEqual(beside.left);
        expect(line.right).toBeLessThanOrEqual(beside.right);
      }
    });
    test("each menu field has the height of the button beside it", () => {
      for (const { field, button } of drawn.sizes) expect(field).toBe(button);
      expect(drawn.settings.field).toBe(drawn.settings.button);
      expect(drawn.sizes[0]?.field).toBeGreaterThan(drawn.sizes[1]?.field ?? 0);
      expect(drawn.sizes[1]?.field).toBeGreaterThan(drawn.sizes[2]?.field ?? 0);
    });
    test("the menu fits its longest option where there is room, and stays within a narrow window", () => {
      expect(drawn.single.menu.width).toBeGreaterThanOrEqual(drawn.single.trigger.width);
      expect(drawn.wide.width).toBeGreaterThan(drawn.trigger.width);
      expect(drawn.textBox.left).toBeGreaterThanOrEqual(drawn.wide.left);
      expect(drawn.textBox.right).toBeLessThanOrEqual(drawn.wide.right);
      expect(drawn.narrow.menu.left).toBeGreaterThanOrEqual(drawn.narrow.frame.left + 8);
      expect(drawn.narrow.menu.right).toBeLessThanOrEqual(drawn.narrow.frame.right - 8);
    });
    test("Failed is a filled danger dot and the row's close button remains distinct", () => {
      expect(drawn.danger.background).toBe("rgb(204, 17, 34)");
      expect(drawn.danger.width).toBe(drawn.danger.height);
      expect(drawn.danger.radius).toBe("50%");
      expect(["none", "normal", '""']).toContain(drawn.danger.glyph);
      expect(drawn.danger.close).toBe("×");
    });
  },
);
