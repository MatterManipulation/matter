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

    // While the title pill's sheet is open, a toast stays visible above it
    // (non-asking notification cards stay hidden), touching the toast keeps
    // the sheet open, and the sheet's first row stays clear and usable.
    const detail = JSON.stringify(scene.sheet);
    expect(scene.sheet.toastVisible, detail).toBe(true);
    expect(scene.sheet.toastOnTop, detail).toBe(true);
    expect(scene.sheet.notificationHidden).toBe(true);
    expect(scene.sheet.sheetStaysOpenAfterToastPress, detail).toBe(true);
    expect(scene.sheet.toastBox.bottom, detail).toBeLessThanOrEqual(scene.sheet.firstRowBox.top);
    expect(scene.sheet.firstRowHit, detail).toBe(true);
    expect(scene.sheet.rowActed, detail).toBe(true);

    // Two toasts on a compact page stack expanded with both titles visible and non-overlapping.
    expect(scene.stacked).toHaveLength(2);
    expect(scene.stacked[0].expanded).toBe("true");
    expect(scene.stacked[1].expanded).toBe("true");
    expect(scene.stacked[0].titleOpacity).toBe("1");
    expect(scene.stacked[1].titleOpacity).toBe("1");
    expect(scene.stacked[1].box.top).toBeGreaterThanOrEqual(scene.stacked[0].box.bottom);
  },
);
