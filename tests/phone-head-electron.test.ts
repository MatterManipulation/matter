// A window's head on a narrow page beside the system's buttons, drawn for
// real: only a browser's styles say what stands there and what shows.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

test.skipIf(noScreen)(
  "on a narrow page the pill stands alone beside the system's buttons, its title whole where it fits, with a chevron saying it opens a menu",
  async () => {
    const scene = await phonePage("phone-head");
    expect(scene.width).toBe(360);
    // No hairline parts the pill from the system's buttons.
    expect(scene.line).toBe("none");
    // The place shows whole.
    expect(scene.cut).toBe(0);
    // A small chevron, after the words and inside the title's press.
    expect(scene.chevron).toMatchObject({ width: 12, height: 12 });
    expect(scene.chevron.left).toBeGreaterThanOrEqual(scene.words.right);
    expect(scene.chevron.right).toBeLessThanOrEqual(scene.title.right);

    // With the sheet open, the toaster and non-asking notification card are
    // not drawn, and every sheet action takes a real centre press.
    expect(scene.sheet.toasterHiddenUnderSheet).toBe(true);
    expect(scene.sheet.noticeHiddenUnderSheet).toBe(true);
    expect(scene.sheet.hiddenWhileOpen).toEqual([false, false]);
    expect(scene.sheet.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of scene.sheet.rows) {
      expect(row.hitRow, row.label).toBe(true);
      expect(row.acted, row.label).toBe(true);
    }

    // When the sheet closes, Remove toasts raised before and while it was open
    // are drawn again, visible, expanded without overlap, and dismissed by OK.
    expect(scene.afterClose).toHaveLength(2);
    expect(scene.afterClose[0].visible).toBe(true);
    expect(scene.afterClose[1].visible).toBe(true);
    expect(scene.afterClose[0].expanded).toBe("true");
    expect(scene.afterClose[1].expanded).toBe("true");
    expect(scene.afterClose[0].titleOpacity).toBe("1");
    expect(scene.afterClose[1].titleOpacity).toBe("1");
    expect(scene.afterClose[0].hasOk).toBe(true);
    expect(scene.afterClose[1].hasOk).toBe(true);
    expect(scene.afterClose[1].box.top).toBeGreaterThanOrEqual(scene.afterClose[0].box.bottom);
    expect(scene.remainingAfterOk, JSON.stringify(scene.okPresses)).toBe(0);
  },
);
