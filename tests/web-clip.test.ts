// @vitest-environment jsdom
import { expect, test } from "vitest";
import { type Clip, clipsOf, insetCut, pageClip } from "../src/renderer/web-clip.ts";

const slot = { x: 10, y: 20, width: 300, height: 200 };
const clip = (box: Clip["box"], axes: "both" | "y" = "both", radius = 0): Clip => ({
  box,
  x: axes === "both",
  y: true,
  radii: [radius, radius, radius, radius],
});

test("a page nothing clips shows whole", () => {
  expect(pageClip(slot, [])).toBe("inset(0px 0px 0px 0px round 0px 0px 0px 0px)");
});

test("a scroller cuts the page on the axis it scrolls, and the window rounds the corners that reach its own", () => {
  // Scrolled 20px up inside a box that clips only downwards, in a window whose
  // padding box is the slot's own and has 8px corners.
  expect(
    pageClip(slot, [clip({ x: 0, y: 40, width: 50, height: 180 }, "y"), clip(slot, "both", 8)]),
  ).toBe("inset(20px 0px 0px 0px round 0px 0px 8px 8px)");
});

test("a corner set in from a rounded one is rounded by less, and not at all past the radius", () => {
  const window = clip({ x: 0, y: 0, width: 320, height: 225 }, "both", 18);
  // The bottom corners are 5px above and 10px in from the window's.
  expect(pageClip(slot, [window])).toBe("inset(0px 0px 0px 0px round 0px 0px 8px 8px)");
  expect(pageClip({ ...slot, height: 100 }, [window])).toBe(
    "inset(0px 0px 0px 0px round 0px 0px 0px 0px)",
  );
});

test("a page wholly outside what clips it shows none of itself", () => {
  expect(pageClip(slot, [clip({ x: 500, y: 20, width: 50, height: 50 })])).toBe(
    "inset(0px 0px 150px 300px round 0px 0px 0px 0px)",
  );
  expect(pageClip(slot, [clip({ x: -100, y: -100, width: 50, height: 50 })])).toBe(
    "inset(0px 300px 200px 0px round 0px 0px 0px 0px)",
  );
});

test("an ancestor's inset clip-path cuts its border box, and any other shape cuts nothing", () => {
  const box = { x: 100, y: 50, width: 400, height: 300 };
  // As a panel lying over a layout's main area cuts it.
  expect(insetCut("inset(0px 0px 0px 180px)", box)).toEqual({
    x: 280,
    y: 50,
    width: 220,
    height: 300,
  });
  expect(insetCut("inset(10px 25%)", box)).toEqual({ x: 200, y: 60, width: 200, height: 280 });
  expect(insetCut("inset(10px round 8px)", box)).toEqual({
    x: 110,
    y: 60,
    width: 380,
    height: 280,
  });
  // Its lengths are of the box before a transform scaled it.
  expect(insetCut("inset(0px 0px 0px 90px)", box, { x: 2, y: 1 })).toEqual({
    x: 280,
    y: 50,
    width: 220,
    height: 300,
  });
  // A length and a per cent together, as Chromium computes them.
  expect(insetCut("inset(0px 0px 0px calc(10% + 20px))", box)).toEqual({
    x: 160,
    y: 50,
    width: 340,
    height: 300,
  });
  expect(insetCut("inset(calc(50% - 30px) 0px 0px)", box)).toEqual({
    x: 100,
    y: 170,
    width: 400,
    height: 180,
  });
  for (const other of ["none", "circle(50%)", "inset(calc(10px * 2))", "url(#shape)"])
    expect(insetCut(other, box), other).toBeUndefined();
});

test("an ancestor's inset clip-path is one of what cuts a page's place", () => {
  const panel = document.createElement("div");
  panel.style.clipPath = "inset(0px 0px 0px 100px)";
  panel.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  const slot = panel.appendChild(document.createElement("div"));
  document.body.append(panel);
  expect(clipsOf(slot).map(({ element, box }) => ({ element, box }))).toEqual([
    { element: panel, box: { x: 100, y: 0, width: 300, height: 300 } },
  ]);
  panel.remove();
});
