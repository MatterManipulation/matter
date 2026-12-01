// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { onFrames, onTick, TICK_MS } from "../src/renderer/clock.ts";

let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A display refreshing `hz` times a second: a frame asked for comes at its
 * next refresh. Answers how many frames it has given. */
function display(hz: number) {
  const period = 1000 / hz;
  let given = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const now = performance.now();
    const refresh = (Math.floor(now / period) + 1) * period;
    // Whole milliseconds, as the fake timers keep them, never before the refresh.
    return window.setTimeout(
      () => {
        given += 1;
        callback(refresh);
      },
      Math.ceil(refresh - now),
    );
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  return () => given;
}

test("everything that moves shares one interval, which runs only while someone listens", () => {
  const a = vi.fn();
  const b = vi.fn();
  const stopA = onTick(a);
  const stopB = onTick(b);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(TICK_MS * 3);
  expect(a).toHaveBeenCalledTimes(3);
  expect(b).toHaveBeenCalledTimes(3);
  stopA();
  stopB();
  expect(vi.getTimerCount()).toBe(0);
});

test("a hidden window stops the clock, and showing it again resumes at once", () => {
  const listener = vi.fn();
  const stop = onTick(listener);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(TICK_MS * 4);
  expect(listener).not.toHaveBeenCalled();
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(listener).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(TICK_MS);
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
});

test.each([60, 100, 144, 165, 240])(
  "a clock of frames paints at most 30 times a second on every frame a %i Hz display gives it",
  (hz) => {
    const given = display(hz);
    const painted = vi.fn();
    const stop = onFrames(30, painted);
    vi.advanceTimersByTime(3000);
    const paints = painted.mock.calls.length;
    expect(paints).toBeGreaterThanOrEqual(3 * 25);
    expect(paints).toBeLessThanOrEqual(3 * 30);
    expect(given()).toBe(paints);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each([60, 120])(
  "a clock of frames at 30 paints evenly on a %i Hz display, every same number of refreshes",
  (hz) => {
    display(hz);
    const at: number[] = [];
    const stop = onFrames(30, () => at.push(performance.now()));
    vi.advanceTimersByTime(2000);
    stop();
    const gaps = at.slice(1).map((time, index) => time - (at[index] ?? time));
    // a refresh is due on a whole millisecond or the next, as the fake timers keep them
    for (const gap of gaps.slice(1)) expect(Math.abs(gap - 1000 / 30)).toBeLessThanOrEqual(1);
  },
);

test("a clock of frames asks for nothing while the window is hidden, and paints once it shows", () => {
  display(60);
  const painted = vi.fn();
  const stop = onFrames(30, painted);
  vi.advanceTimersByTime(100);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vi.getTimerCount()).toBe(0);
  const paints = painted.mock.calls.length;
  vi.advanceTimersByTime(1000);
  expect(painted).toHaveBeenCalledTimes(paints);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  // the next refresh, in whole milliseconds
  vi.advanceTimersByTime(Math.ceil(1000 / 60));
  expect(painted).toHaveBeenCalledTimes(paints + 1);
  stop();
});
