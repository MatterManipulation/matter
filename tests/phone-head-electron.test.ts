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
  },
);
