// @vitest-environment jsdom
import { act, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { warpLean } from "../src/renderer/mark-place.ts";
import { type MarkSpot, useWarp } from "../src/renderer/use-warp.ts";
import { root, rootPerTest } from "./page-root.ts";

/** One motion the page was asked for: which element, how far across it is at its start and end, and
 * how tall it starts; `at` puts it partway. */
interface Motion {
  of: string;
  starts: number;
  ends: number;
  tall: number;
  at(time: number): void;
  finish(): void;
}
let motions: Motion[] = [];
const across = (frame: Keyframe | undefined) =>
  Number(/translateX\((-?[\d.]+)px\)/.exec(String(frame?.transform))?.[1]);

const tall = (frame: Keyframe | undefined) =>
  Number(/scale\([^,]+, ([\d.e-]+)\)/.exec(String(frame?.transform))?.[1]);

rootPerTest();
beforeEach(() => {
  motions = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  Element.prototype.animate = function (this: Element, frames) {
    const steps = frames as Keyframe[];
    const motion = {
      onfinish: null as (() => void) | null,
      playState: "running",
      currentTime: 0,
      cancel: () => {},
      finish: () => {},
    };
    motions.push({
      of: this.id,
      starts: across(steps[0]),
      ends: across(steps.at(-1)),
      tall: tall(steps[0]),
      at: (time) => {
        motion.currentTime = time;
      },
      finish: () => {
        motion.playState = "finished";
        motion.onfinish?.();
      },
    });
    return motion as unknown as Animation;
  };
});
afterEach(() => {
  delete (Element.prototype as { animate?: unknown }).animate;
  vi.unstubAllGlobals();
});

const PLACES = {
  home: { x: 112, width: 48 },
  card: { x: 391, width: 54 },
  bar: { x: 640, width: 176 },
};
function Mark({ to, near = false }: { to: MarkSpot; near?: boolean }) {
  const figure = useRef<HTMLElement>(null);
  const flash = useRef<HTMLElement>(null);
  const { at } = useWarp(figure, flash, to, (from, next) =>
    near ? null : warpLean(PLACES[from], PLACES[next]),
  );
  return (
    <>
      <span ref={figure} id="figure" data-at={at} />
      <span ref={flash} id="flash" />
    </>
  );
}
const draw = (to: MarkSpot, near?: boolean) =>
  act(async () => root.render(<Mark to={to} near={near} />));
const at = () => document.getElementById("figure")?.dataset.at;
const figure = () => motions.filter(({ of }) => of === "figure");
const endFold = () => act(async () => figure().at(-1)?.finish());

test("the mark leans half its width towards where it goes, never more than a quarter of the way", () => {
  expect(warpLean(PLACES.home, PLACES.card)).toEqual({ out: 24, into: 27 });
  expect(warpLean(PLACES.card, PLACES.home)).toEqual({ out: -27, into: -24 });
  expect(warpLean({ x: 40, width: 48 }, { x: 100, width: 54 })).toEqual({ out: 15, into: 15 });
});

test("it folds leaning towards its next place, and opens there short of it, settling on it", async () => {
  await draw("home");
  await draw("card");
  expect(figure()).toMatchObject([{ starts: 0, ends: 24 }]);
  expect(at()).toBe("home");
  await endFold();
  expect(at()).toBe("card");
  expect(figure()[1]).toMatchObject({ starts: -27, ends: 0 });
  figure()[1]?.finish();
  await draw("home");
  expect(figure()[2]).toMatchObject({ starts: 0, ends: -27 });
  await endFold();
  expect(figure()[3]).toMatchObject({ starts: 24, ends: 0 });
  // Its light goes with it.
  expect(
    motions.filter(({ of }) => of === "flash").map(({ starts, ends }) => [starts, ends]),
  ).toEqual(figure().map(({ starts, ends }) => [starts, ends]));
});

test("turned back on the way, it opens from where it had leaned to", async () => {
  await draw("home");
  await draw("card");
  await draw("home");
  await endFold();
  expect(at()).toBe("home");
  expect(figure()[1]).toMatchObject({ starts: 24, ends: 0 });
});

test("turned back while it opens, it folds from as far open as it is, and from where it is", async () => {
  await draw("home");
  await draw("card");
  await endFold();
  const opening = figure()[1];
  expect(opening).toMatchObject({ starts: -27, tall: 0 });
  // Halfway: an eighth of its lean left, and seven eighths open.
  opening?.at(150);
  await draw("home");
  expect(figure()[2]?.starts).toBeCloseTo(-27 / 8, 3);
  expect(figure()[2]?.tall).toBeCloseTo((7 / 8) ** 3, 3);
  await endFold();
  // Whole again, the next fold starts whole.
  figure()[3]?.finish();
  await draw("card");
  expect(figure()[4]).toMatchObject({ starts: 0, tall: 1 });
});

test("told of a third place on the way, it opens there from the side it comes from", async () => {
  await draw("home");
  await draw("card");
  await draw("bar");
  await endFold();
  expect(at()).toBe("bar");
  expect(figure()[1]).toMatchObject({ starts: -88, ends: 0 });
});

test("where the two places are one to the eye, or motion is reduced, it is simply there", async () => {
  await draw("home");
  await draw("card", true);
  expect(at()).toBe("card");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await draw("home");
  expect(at()).toBe("home");
  expect(motions).toEqual([]);
});
