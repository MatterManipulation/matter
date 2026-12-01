// The waiting line's size reads "compact" by a media query, which CSS can't
// take from `isCompact`: the two say the same of every page, at their edges.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { isCompact } from "../src/renderer/window-layout.ts";

test("the waiting line is a phone's size exactly where the page is compact", () => {
  const rule = readFileSync("src/renderer/styles/waiting-size.css", "utf8");
  const [, width, height] =
    /@media \(max-width: ([\d.]+)px\), \(pointer: coarse\) and \(max-height: ([\d.]+)px\)/.exec(
      rule,
    ) ?? [];
  const narrow = Number(width);
  const short = Number(height);
  /** What the media query says of a page. */
  const matches = (page: { width: number; height: number }, coarse: boolean) =>
    page.width <= narrow || (coarse && page.height <= short);
  for (const page of [
    { width: Math.floor(narrow), height: 900 },
    { width: Math.ceil(narrow), height: 900 },
    { width: 1280, height: Math.floor(short) },
    { width: 1280, height: Math.ceil(short) },
  ])
    for (const coarse of [false, true])
      expect([page, coarse, matches(page, coarse)]).toEqual([
        page,
        coarse,
        isCompact(page, coarse),
      ]);
});
