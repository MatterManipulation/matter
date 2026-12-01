// The pill's title drawn for real, at a phone's size, its scale and the text
// size the phone is set to: each name in it shows whole, or not at all.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

/** What a line's box may miss of a whole one as the browser rounds it. */
const ROUNDS = 0.1;

test.skipIf(noScreen)(
  "on a phone the title's place shows whole, and its quark's name whole before it or not at all, whatever the phone's text size",
  async () => {
    const { sized } = await phonePage("phone-title");
    expect(
      sized.map(({ width, ratio }: { width: number; ratio: number }) => [width, ratio]),
    ).toEqual([
      [360, 3],
      [412, 2.625],
    ]);
    for (const { width, titles } of sized)
      for (const { text, place, font, pill, words, first, quark } of titles) {
        const where = `${place}, ${width} wide, text at ${text}%`;
        expect(font, where).toBeCloseTo((14 * text) / 100, 3);
        // The place is whole in the line there is, and that line in the pill.
        expect(first.top, where).toBeGreaterThanOrEqual(words.top - ROUNDS);
        expect(first.bottom, where).toBeLessThanOrEqual(words.bottom + ROUNDS);
        expect(words.top, where).toBeGreaterThanOrEqual(pill.top);
        expect(words.bottom, where).toBeLessThanOrEqual(pill.bottom);
        // The quark's name is on it where both fit, else under what shows.
        if (place === "Home") {
          expect(quark.bottom, where).toBeLessThanOrEqual(words.bottom + ROUNDS);
          expect(quark.right, where).toBeLessThanOrEqual(first.left + ROUNDS);
        } else expect(quark.top, where).toBeGreaterThanOrEqual(words.bottom - ROUNDS);
      }
  },
);
