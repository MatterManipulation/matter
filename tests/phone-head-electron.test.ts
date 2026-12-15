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

    // (a) Sheet open with the three-line Remove warning toast: toast hangs
    // wholly below the sheet, stays visible, non-asking notice stays hidden,
    // touching the toast leaves the sheet open, and every sheet action takes a press.
    const a = scene.warningWithSheet;
    expect(a.noticeHidden).toBe(true);
    expect(a.sheetStaysOpenAfterToastPress).toBe(true);
    expect(a.toasts).toHaveLength(1);
    expect(a.toasts[0].visible).toBe(true);
    expect(a.toasts[0].onTop).toBe(true);
    expect(a.toasts[0].box.top).toBeGreaterThanOrEqual(a.sheetBox.bottom + 7);
    expect(a.toasts[0].box.bottom).toBeLessThanOrEqual(scene.viewportHeight);
    expect(a.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of a.rows) {
      expect(row.hitRow, row.label).toBe(true);
      expect(row.acted, row.label).toBe(true);
    }

    // (b) Sheet open with two toasts: both stack expanded wholly below the sheet,
    // wholly visible and non-overlapping, and every sheet action takes a press.
    const b = scene.twoWithSheet;
    expect(b.toasts).toHaveLength(2);
    expect(b.toasts[0].expanded).toBe("true");
    expect(b.toasts[1].expanded).toBe("true");
    expect(b.toasts[0].titleOpacity).toBe("1");
    expect(b.toasts[1].titleOpacity).toBe("1");
    expect(b.toasts[0].visible).toBe(true);
    expect(b.toasts[1].visible).toBe(true);
    expect(b.toasts[0].onTop).toBe(true);
    expect(b.toasts[1].onTop).toBe(true);
    expect(b.toasts[0].box.top).toBeGreaterThanOrEqual(b.sheetBox.bottom + 7);
    expect(b.toasts[1].box.top).toBeGreaterThanOrEqual(b.toasts[0].box.bottom);
    expect(b.toasts[1].box.bottom).toBeLessThanOrEqual(scene.viewportHeight);
    expect(b.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of b.rows) {
      expect(row.hitRow, row.label).toBe(true);
      expect(row.acted, row.label).toBe(true);
    }

    // (c) Asking notification card with a toast: toast clears the card and
    // a real press at Allow's centre reaches Allow.
    expect(scene.consent.toasts).toHaveLength(1);
    expect(scene.consent.toasts[0].visible).toBe(true);
    expect(scene.consent.toasts[0].box.top).toBeGreaterThanOrEqual(
      scene.consent.cardBox.bottom + 7,
    );
    expect(scene.consent.allowHit).toBe(true);
    expect(scene.consent.allowActed).toBe(true);

    // (d) Closing the asking card returns the toast to NOTICE_TOP (56 px).
    expect(scene.returnedTop).toBeCloseTo(56, 0);
  },
);
