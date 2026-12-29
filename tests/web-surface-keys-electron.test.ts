import { describe, expect, test } from "vitest";
import { drawable } from "./electron-page.ts";
import { surface } from "./web-surface.ts";

describe.skipIf(!drawable)(
  "a web surface in Electron: keys, pictures, dialogs and profiles",
  () => {
    test("a page a command pressed in takes none of the person's keys until their own input is its latest", async () => {
      const run = await surface("held");
      expect(run.dropped).toEqual({ page: "", matter: "", moved: false });
      expect(run.theirs).toEqual({ page: "m", matter: "" });
    });

    test("Matter takes a picture of a page whose window is hidden, whole or in part, and composites a page without a background over a colour", async () => {
      const run = await surface("capture");
      expect(run.hidden).toBe(true);
      // The page's 800×600 box, in its device pixels, and a part of it.
      expect(run.whole.width / run.whole.height).toBeCloseTo(800 / 600, 2);
      expect(run.area.width / run.area.height).toBeCloseTo(2, 2);
      expect(run.area.width).toBe((run.whole.width * 100) / 800);
      // A page that draws no background is transparent, unless the quark gives a colour.
      expect(run.wholeCorner[3]).toBe(0);
      expect(run.overCorner).toEqual([0x20, 0x40, 0x60, 255]);
    });

    test("a holder's preview pictures a page whose own window is away, and a pane it drops gives the keys back to the control that had them", async () => {
      const run = await surface("holder", "engine");
      expect(run.covered.picture.width).toBeGreaterThan(0);
      expect(run.covered.ownerSays).not.toContain("Shown");
      for (const dropped of [run.dropped, run.droppedAway, run.pressed])
        expect(dropped).toEqual({ inPage: true, active: "other", matter: "other:q", page: "" });
      // The control the keys came from went with the pane, or can't take them
      // now: its window's title has them.
      for (const titled of [run.barGone, run.unable])
        expect(titled).toEqual({
          inPage: true,
          active: "BUTTON",
          matter: "BUTTON:q",
          page: "",
          window: "marketplace",
        });
    });

    test("a page's dialogs are its quark's to answer, never a box of Electron's over Matter's window", async () => {
      const run = await surface("dialogs");
      expect(run.boxes).toEqual([]);
      // One the quark doesn't hear yet is dismissed, as a browser that showed none.
      expect(run.unheard).toBe(false);
      expect(run.confirmed).not.toHaveProperty("code");
      expect(run.answered).toBe(true);
    });

    test("a sign-in window the page opened outlives its opener going elsewhere or out of view, and closes with the surface", async () => {
      const run = await surface("popup-outlives");
      expect(run.outlivedNavigation).toBe(true);
      // Its opener's page going, as when the person switches tabs, leaves it open too.
      expect(run.outlivedDetach).toBe(true);
      expect(run.closedWithSurface).toBe(true);
    });

    test("main hands its quark the person's shortcuts it declared and their right-clicks, and nothing else", async () => {
      const run = await surface("forwards");
      expect(
        run.shortcuts.map(({ key, meta, ctrl, alt, shift }: Record<string, unknown>) => ({
          key,
          meta,
          ctrl,
          alt,
          shift,
        })),
      ).toEqual([
        { key: "l", meta: true, ctrl: false, alt: false, shift: false },
        { key: "F5", meta: false, ctrl: false, alt: false, shift: false },
      ]);
      // Each is the person's input: an input event comes first.
      for (const shortcut of run.shortcuts) expect(shortcut.inputFirst).toBeDefined();
      // The page heard the plain key and the command's Cmd+L, not the person's shortcuts.
      expect(run.pageHeard).toEqual(["a", "l"]);
      // Where the right-click was in the surface's own box, at the page's 150%.
      expect(run.onLink).toMatchObject({
        at: { x: 30, y: 30 },
        linkURL: "http://example.com/x",
        linkText: "Link",
      });
      expect(run.afterCommand).toBe(1);
      expect(run.inField).toMatchObject({
        selectionText: "helo wrld",
        isEditable: true,
        editFlags: { canSelectAll: true },
        linkURL: "",
      });
    });

    test("a person's wheel after an agent's click doesn't open the page to their keys", async () => {
      const run = await surface("wheel");
      // Their key went nowhere; the command's, after it, is the field's alone.
      expect(run.page).toBe("x");
    });

    test("a profile cleared while a page is made in it still clears that page, and closed profiles don't count against the limit", async () => {
      const run = await surface("profiles");
      expect(run.firstClosed).toBe(true);
      expect(run.secondMade).toBe(true);
      expect(run.secondClosed).toBe(true);
      expect(run.refused).toEqual([]);
    });

    test("a popup window's dialogs are dismissed, never a box of Electron's over Matter", async () => {
      const run = await surface("popup-dialogs");
      expect(run.boxes).toEqual([]);
      expect(run.answered).toEqual([false, null]);
    });

    test("nothing opens in a profile no page holds while it clears, nor after its clearing failed", async () => {
      const run = await surface("idle-clear");
      expect(run.duringClear).toBe(false);
      expect(run.cleared).toEqual({ value: undefined });
      expect(run.afterClear).toHaveProperty("value");
      expect(run.failed).toEqual({ code: "WEB_CLEAR_FAILED" });
      expect(run.whileFailed).toEqual({ code: "WEB_CLEAR_FAILED" });
      expect(run.again).toEqual({ value: undefined });
      expect(run.afterAgain).toHaveProperty("value");
    });

    test("pages asked for all at once stop at the most a quark may have open", async () => {
      const run = await surface("cap");
      expect(run.open).toBe(run.limit);
      expect(run.refused).toEqual(["WEB_TOO_MANY"]);
    });

    test("a guest DevTools can't reach says so, and the page can be drawn again", async () => {
      const run = await surface("unattached");
      expect(run.failed).toMatchObject({ attached: false, crashed: "unreachable" });
      expect(run.attached).toBe(true);
    });

    test("a surface whose creation was stopped while its profile cleared is never made", async () => {
      const run = await surface("orphan");
      expect(run.created).toEqual({ code: "ABORTED" });
      // Only the scenario's own surface, which the clearing closed, ever had a state.
      expect(run.handles).toBe(1);
    });

    test("a download is staged in its quark's data folder, for the quark to place", async () => {
      const run = await surface("download");
      // The name is the page's to suggest and the quark's to choose: Matter stages it under its own.
      expect(run.download).toMatchObject({ name: "report.txt", state: "completed" });
      expect(run.download.path.split(/[\\/]/).at(-1)).toBe("download");
      expect(run.staged).toBe(true);
      expect(run.content).toBe("staged bytes");
    });
  },
);
