// @vitest-environment jsdom
// Matter's viewer of a picture by finger: two pinch about the point between
// them, one pans, and while the picture is fitted a sideways swipe steps to
// the one before or after.
import { LargeView } from "@matter/ui/host";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // The view is 800 by 600 with its corner at the page's; the picture 400 by
  // 300, so it opens fitted at its own size, in the middle.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("conversation-viewer-stage") ? 800 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("conversation-viewer-stage") ? 600 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.tagName === "IMG" ? 400 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.tagName === "IMG" ? 300 : 0;
  });
  Object.assign(Element.prototype, { setPointerCapture: () => {} });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

/** The viewer open on one picture, fitted; `onStep` hears each step asked. */
async function open(onStep?: (by: -1 | 1) => void) {
  await act(async () =>
    root.render(
      <LargeView
        src="/files/shot.png"
        alt="shot.png"
        {...(onStep ? { onStep } : {})}
        onClose={() => {}}
      />,
    ),
  );
  const image = document.querySelector("img");
  await act(async () => image?.dispatchEvent(new Event("load")));
}

const stage = () => document.querySelector<HTMLElement>(".conversation-viewer-stage");
/** Where the picture is drawn: its corner and its scale. */
const drawn = () => document.querySelector("img")?.style.transform;
/** A finger, numbered `id`, going down, moving or lifting at `x`, `y` on the view. */
const finger = (
  type: "pointerdown" | "pointermove" | "pointerup",
  id: number,
  x: number,
  y: number,
) =>
  act(async () => {
    stage()?.dispatchEvent(
      new PointerEvent(type, {
        pointerId: id,
        pointerType: "touch",
        clientX: x,
        clientY: y,
        bubbles: true,
      }),
    );
  });

test("two fingers pinch about the point between them, one finger pans, and a second landing mid-pan moves nothing", async () => {
  await open();
  expect(drawn()).toBe("translate(200px, 150px) scale(1)");
  // Spread from 200 px apart to 400, their middle moving 100 px right: twice
  // the size, the point between them staying under them.
  await finger("pointerdown", 1, 300, 300);
  await finger("pointerdown", 2, 500, 300);
  expect(drawn()).toBe("translate(200px, 150px) scale(1)");
  await finger("pointermove", 2, 700, 300);
  expect(drawn()).toBe("translate(100px) scale(2)");
  // One lifted, the other pans on from where it is, with no jump.
  await finger("pointerup", 2, 700, 300);
  await finger("pointermove", 1, 350, 320);
  expect(drawn()).toBe("translate(150px, 20px) scale(2)");
  await finger("pointerup", 1, 350, 320);
  // Panning, a second finger lands: nothing moves until the two move.
  await finger("pointerdown", 1, 100, 100);
  await finger("pointermove", 1, 150, 100);
  expect(drawn()).toBe("translate(200px, 20px) scale(2)");
  await finger("pointerdown", 2, 400, 400);
  expect(drawn()).toBe("translate(200px, 20px) scale(2)");
});

test("while the picture is fitted a sideways swipe steps to the one after or before; zoomed in, a swipe pans", async () => {
  const steps: number[] = [];
  await open((by) => steps.push(by));
  await finger("pointerdown", 1, 600, 300);
  await finger("pointermove", 1, 400, 310);
  await finger("pointerup", 1, 400, 310);
  expect(steps).toEqual([1]);
  expect(drawn()).toBe("translate(200px, 150px) scale(1)");
  await finger("pointerdown", 1, 200, 300);
  await finger("pointermove", 1, 400, 290);
  await finger("pointerup", 1, 400, 290);
  expect(steps).toEqual([1, -1]);
  // Pinched larger, the same swipe pans and steps nowhere.
  await finger("pointerdown", 1, 300, 300);
  await finger("pointerdown", 2, 500, 300);
  await finger("pointermove", 2, 700, 300);
  await finger("pointerup", 2, 700, 300);
  await finger("pointerup", 1, 300, 300);
  const zoomed = drawn();
  await finger("pointerdown", 1, 600, 300);
  await finger("pointermove", 1, 400, 300);
  await finger("pointerup", 1, 400, 300);
  expect(steps).toEqual([1, -1]);
  expect(drawn()).not.toBe(zoomed);
});
