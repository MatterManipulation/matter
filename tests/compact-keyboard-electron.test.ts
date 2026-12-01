// A tablet's keyboard takes its height: the page stays as it is drawn, and so
// does the field that has the focus. A real browser, since only its resizes say so.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

test.skipIf(noScreen)(
  "a keyboard over a tablet's page turns nothing compact under the field the person types in",
  async () => {
    const { coarse, sized } = await phonePage("compact-keyboard");
    expect(coarse).toBe(true);
    const [tablet, keyboard, gone, phone, typing] = sized;
    expect(tablet).toMatchObject({ compact: false, held: true });
    // The keyboard up: the same element has the focus, in the room there is.
    expect(keyboard).toMatchObject({ compact: false, held: true });
    expect(keyboard.bottom).toBeLessThanOrEqual(420);
    expect(gone).toMatchObject({ compact: false, held: true });
    // A phone on its side is compact throughout.
    expect(phone).toMatchObject({ compact: true, held: true });
    expect(typing).toMatchObject({ compact: true, held: true });
  },
);
