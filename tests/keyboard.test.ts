// @vitest-environment jsdom
// A phone's keyboard under the page: the bar and a conversation's box go with
// it as the shell says where it is, and a tap beside the field closes it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closesKeyboardByTap, followKeyboard, leaveField } from "../src/renderer/keyboard.ts";

const FULL = 800;
const KEYBOARD = 300;
let stop: (() => void)[] = [];
const height = (value: number) => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value });
  window.dispatchEvent(new Event("resize"));
};
const one = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
/** Each part's motion, as jsdom has none: the places it goes through, until it is cancelled. */
const motions = new Map<Element, { translate: string[]; ms: unknown; startTime?: number }>();
const moved = () =>
  [".matter-dock-foot", ".conversation-dock", ".nucleus"].map((each) => motions.get(one(each)));

beforeEach(() => {
  document.body.innerHTML = `
    <main tabindex="-1"><p>Words</p><button><i>Act</i></button><canvas></canvas><div contenteditable><b>edited</b></div><input id="far" /></main>
    <div class="matter-dock-foot"><section class="matter-dock"><b>beside</b><input id="near" /></section></div>
    <div class="conversation-dock"><textarea></textarea></div>
    <div class="nucleus" data-place="bar"></div>`;
  height(FULL);
  motions.clear();
  Element.prototype.animate = function (keyframes, options) {
    const { translate } = keyframes as { translate: string[] };
    const motion = { translate, ms: (options as KeyframeAnimationOptions).duration };
    motions.set(this, motion);
    return Object.assign(motion, { cancel: () => motions.delete(this) }) as unknown as Animation;
  };
  stop = [followKeyboard(), closesKeyboardByTap()];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const each of stop) each();
});

const up = (keyboard: number, taken = 0) => {
  const foot = `var(--safe-bottom) + ${taken}px`;
  return `0 calc(${foot} - max(${foot}, ${keyboard}px))`;
};
const NONE = [undefined, undefined, undefined];

test("what stands at the foot rises by the keyboard's own curve, from the system's own bar up", () => {
  vi.spyOn(Date, "now").mockReturnValue(5000);
  vi.spyOn(performance, "now").mockReturnValue(700);
  window.matterKeyboard?.([0, 200, KEYBOARD], FULL, 285, 5000 - 16);
  for (const each of moved())
    expect(each).toMatchObject({
      translate: [up(0), up(200), up(KEYBOARD)],
      ms: 285,
      startTime: 700 - 16,
    });
});

test("told one height, it is there", () => {
  window.matterKeyboard?.([120], FULL);
  expect(moved()[0]).toMatchObject({ translate: [up(120)], ms: 0 });
});

test("the page takes its new size with nothing left to move, in the same frame", () => {
  window.matterKeyboard?.([0, KEYBOARD], FULL, 285, Date.now());
  height(FULL - KEYBOARD);
  expect(moved()).toEqual(NONE);
});

test("as the keyboard goes the page has its height back, and the bar comes down with it", () => {
  height(FULL - KEYBOARD);
  window.matterKeyboard?.([KEYBOARD, 0], FULL, 285, Date.now());
  expect(moved()).toEqual(NONE);
  height(FULL);
  expect(moved()[0]?.translate).toEqual([up(KEYBOARD), up(0)]);
  window.matterKeyboard?.([0], FULL);
  expect(moved()).toEqual(NONE);
});

test("a page that has grown since, with no keyboard, moves nothing", () => {
  window.matterKeyboard?.([0], FULL);
  height(FULL + 400);
  expect(moved()).toEqual(NONE);
});

test("the shell hears whether the field with the focus goes with the keyboard", () => {
  const follows = (field: string) => {
    one(field).focus();
    return window.matterKeyboard?.([0], FULL);
  };
  expect(["#near", "#far", "textarea"].map(follows)).toEqual([true, false, true]);
});

test("stopped, it lets go of everything", () => {
  window.matterKeyboard?.([KEYBOARD], FULL);
  for (const each of stop.splice(0)) each();
  expect(moved()).toEqual(NONE);
  expect(window.matterKeyboard).toBeUndefined();
});

const tap = (selector: string) =>
  one(selector).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));

test("a tap on the page beside a field closes the keyboard", () => {
  one("textarea").focus();
  tap("p");
  expect(document.activeElement).toBe(document.body);
});

test.each(["button i", "canvas", "[contenteditable] b", "#far", ".matter-dock b"])(
  "a tap on %s leaves the field its focus",
  (at) => {
    one("#near").focus();
    tap(at);
    expect(document.activeElement).toBe(one("#near"));
  },
);

test("a tap whose part keeps the focus itself, as a terminal's does, leaves it", () => {
  one("textarea").focus();
  one("p").addEventListener("mousedown", (event) => event.preventDefault());
  tap("p");
  expect(document.activeElement).toBe(one("textarea"));
});

test.each(["#near", "#far", "textarea"])("the keyboard put away, %s lets the focus go", (field) => {
  one(field).focus();
  leaveField();
  expect(document.activeElement).toBe(document.body);
});

test("a button keeps its focus as the keyboard goes", () => {
  one("button").focus();
  leaveField();
  expect(document.activeElement).toBe(one("button"));
});
