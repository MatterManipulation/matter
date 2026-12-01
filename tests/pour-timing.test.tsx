// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { usePours } from "../src/renderer/Pour.tsx";
import { leaning, moteAt, motesFor, motesHome, WINDOW_ARRIVAL } from "../src/renderer/pour.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RECT = { x: 200, y: 300, width: 640, height: 420 };
const GALAXY = { x: 720, y: 40 };
const FRAME = 1 / 60;

test("matter is seen leaving the galaxy on the pour's first frame", () => {
  const moved = motesFor(RECT, GALAXY, 1).map((mote) => {
    const at = moteAt(mote, FRAME);
    return at ? Math.hypot(at.x - mote.from.x, at.y - mote.from.y) : 0;
  });
  expect(Math.max(...moved)).toBeGreaterThan(8);
});

test("the window is whole as the last mote lands, and faint while they fly", () => {
  const motes = motesFor(RECT, GALAXY, 2);
  const whole = WINDOW_ARRIVAL.ms / 1000;
  for (const mote of motes)
    expect(moteAt(mote, whole)).toMatchObject({ x: mote.to.x, y: mote.to.y });
  // Some are still flying a frame before it is whole.
  expect(
    motes.some((mote) => {
      const at = moteAt(mote, whole - FRAME);
      return at && (at.x !== mote.to.x || at.y !== mote.to.y);
    }),
  ).toBe(true);
  const opacities = WINDOW_ARRIVAL.keyframes.map((frame) => frame.opacity);
  expect(opacities[0]).toBe(0);
  expect(opacities[1]).toBeLessThan(0.5);
  expect(opacities.at(-1)).toBe(1);
});

test("a window closing goes home: each mote leaves from where the window was and ends in the galaxy", () => {
  const motes = motesHome(RECT, GALAXY, 3);
  const onWindow = (at: { x: number; y: number }) =>
    at.x >= RECT.x - 1 &&
    at.x <= RECT.x + RECT.width + 1 &&
    at.y >= RECT.y - 1 &&
    at.y <= RECT.y + RECT.height + 1;
  expect(motes.length).toBeGreaterThan(0);
  for (const mote of motes) {
    expect(onWindow(mote.from)).toBe(true);
    expect(mote.to).toEqual(GALAXY);
  }
});

test("a mote near the pointer leans away from it, and one out of its reach doesn't move", () => {
  const pointer = { x: 100, y: 100 };
  const near = leaning({ x: 110, y: 100 }, pointer);
  expect(near.x).toBeGreaterThan(110);
  expect(near.y).toBe(100);
  expect(leaning({ x: 400, y: 100 }, pointer)).toEqual({ x: 400, y: 100 });
  expect(leaning({ x: 110, y: 100 }, null)).toEqual({ x: 110, y: 100 });
});

/** Where the page's animations of a window begin, on the faked clock. */
let arrivals: { at: number; duration: number }[] = [];
/** Ends the window's forming, as its animation finishing does. */
let finishForming = () => {};
let root: Root;
let host: HTMLElement;
let pours: ReturnType<typeof usePours>;

function Pours({ mark = { x: 700, y: 30 } }: { mark?: { x: number; y: number } }) {
  pours = usePours(mark);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  arrivals = [];
  HTMLElement.prototype.animate = (_keyframes, options) => {
    arrivals.push({
      at: performance.now(),
      duration: Number(typeof options === "object" ? options.duration : options),
    });
    const finished = new Promise<void>((resolve) => {
      finishForming = resolve;
    });
    return { finished, addEventListener() {} } as unknown as Animation;
  };
  host = document.createElement("div");
  host.innerHTML = '<div data-window-id="quark:a"><div class="floating-window"></div></div>';
  document.body.append(host);
  root = createRoot(host.appendChild(document.createElement("div")));
  act(() => root.render(<Pours />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(window, "matchMedia");
});

test("an agent's window forms on the pour's clock, from the instant it begins, and the pour settles as it has formed", async () => {
  vi.advanceTimersByTime(1_234);
  let formed = false;
  act(() => {
    void pours.pour("quark:a").then(() => {
      formed = true;
    });
    root.render(<Pours />);
  });
  const [pouring] = pours.pours;
  expect(pours.pours).toHaveLength(1);
  expect(arrivals).toEqual([{ at: (pouring?.start ?? 0) * 1000, duration: WINDOW_ARRIVAL.ms }]);
  expect((pouring?.start ?? 0) * 1000).toBe(1_234);
  await Promise.resolve();
  expect(formed).toBe(false);
  finishForming();
  await vi.waitFor(() => expect(formed).toBe(true));
});

test("closing pours return to the mark's current place, away from the window's corner", () => {
  const frame = host.querySelector<HTMLElement>(".floating-window");
  if (!frame) throw new Error("No window");
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({
    ...RECT,
    top: RECT.y,
    left: RECT.x,
    right: RECT.x + RECT.width,
    bottom: RECT.y + RECT.height,
    toJSON() {},
  });
  for (const mark of [
    { x: 700, y: 30 },
    { x: 48, y: 30 },
  ]) {
    act(() => root.render(<Pours mark={mark} />));
    act(() => pours.pourHome("quark:a"));
    const home = pours.pours.at(-1);
    expect(home?.motes.length).toBeGreaterThan(0);
    for (const mote of home?.motes ?? []) expect(mote.to).toEqual(mark);
  }
});

test("under reduced motion nothing pours, and the window is formed at once", async () => {
  window.matchMedia = ((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  act(() => root.render(<Pours key="still" />));
  let formed: Promise<void> | undefined;
  act(() => {
    formed = pours.pour("quark:a");
    root.render(<Pours key="still" />);
  });
  expect(formed).toBeInstanceOf(Promise);
  await formed;
  expect(pours.pours).toEqual([]);
  expect(arrivals).toEqual([]);
});

test("nothing pours and no window forms while Matter's window is hidden", async () => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  let formed: Promise<void> | undefined;
  act(() => {
    formed = pours.pour("quark:a");
    root.render(<Pours />);
  });
  expect(formed).toBeInstanceOf(Promise);
  await formed;
  expect(pours.pours).toEqual([]);
  expect(arrivals).toEqual([]);
});
