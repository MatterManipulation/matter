// @vitest-environment jsdom
// A phone's keyboard under the page: the bar and a conversation's box go with
// it as the shell says where it is, and a tap beside the field closes it.
import { onKeyboardGone } from "@matter/ui/host";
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
afterEach(async () => {
  vi.restoreAllMocks();
  // What was put off to after a step has gone by.
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  for (const each of stop) each();
});

const at = (keyboard: number) =>
  `0 calc(var(--safe-bottom) - max(var(--system-bottom), ${keyboard}px))`;
const NONE = [undefined, undefined, undefined];
const room = () => document.documentElement.style.getPropertyValue("--safe-bottom");

test("what stands at the foot rises by the keyboard's own curve, from the system's own bar up", () => {
  vi.spyOn(Date, "now").mockReturnValue(5000);
  vi.spyOn(performance, "now").mockReturnValue(700);
  one("#near").focus();
  window.matterKeyboard?.([0, 200, KEYBOARD], FULL, 285, 5000 - 16);
  for (const each of moved())
    expect(each).toMatchObject({
      translate: [at(0), at(200), at(KEYBOARD)],
      ms: 285,
      startTime: 700 - 16,
    });
  expect(room()).toBe("");
});

test("once the keyboard rests its room is the page's own inset, with nothing left to move", () => {
  one("#near").focus();
  window.matterKeyboard?.([0, KEYBOARD], FULL, 285, Date.now());
  window.matterKeyboard?.([KEYBOARD], FULL);
  expect(moved()).toEqual(NONE);
  expect(room()).toBe(`${KEYBOARD}px`);
});

test("as the keyboard goes the room stays until it is gone, whatever has the focus by then", () => {
  one("#near").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  leaveField();
  window.matterKeyboard?.([KEYBOARD], FULL);
  window.matterKeyboard?.([KEYBOARD, 0], FULL, 285, Date.now());
  expect(moved()[0]?.translate).toEqual([at(KEYBOARD), at(0)]);
  expect(room()).toBe(`${KEYBOARD}px`);
  window.matterKeyboard?.([0], FULL);
  expect(moved()).toEqual(NONE);
  expect(room()).toBe("");
});

test("where the shell takes the room off the page's height, the page makes none and moves nothing", () => {
  one("#near").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  height(FULL - KEYBOARD);
  expect(room()).toBe("");
  window.matterKeyboard?.([KEYBOARD, KEYBOARD - 40], FULL, 285, Date.now());
  expect(moved()).toEqual(NONE);
});

test("a page that has grown since, with no keyboard, moves nothing", () => {
  window.matterKeyboard?.([0], FULL);
  height(FULL + 400);
  expect(moved()).toEqual(NONE);
  expect(room()).toBe("");
});

test("the shell hears whether the page makes the keyboard's room: for a field at its foot", () => {
  const follows = (field: string, page = FULL) => {
    one(field).focus();
    return window.matterKeyboard?.([KEYBOARD], page);
  };
  expect(["#near", "#far", "textarea"].map((field) => follows(field))).toEqual([true, false, true]);
  // A phone on its side: what is left draws its short form, by its height.
  expect(follows("#near", KEYBOARD + 200)).toBe(false);
});

test("what goes with the keyboard hears it once, after its first step", async () => {
  const gone = vi.fn();
  const stopHearing = onKeyboardGone(gone);
  one("#near").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  window.matterKeyboard?.([KEYBOARD - 40], FULL);
  // On its side a phone's keyboard is lower.
  window.matterKeyboard?.([120], KEYBOARD);
  window.matterKeyboard?.([KEYBOARD], FULL);
  window.matterKeyboard?.([KEYBOARD, 0], FULL, 285, Date.now());
  expect(gone).not.toHaveBeenCalled();
  window.matterKeyboard?.([0], FULL);
  await vi.waitFor(() => expect(gone).toHaveBeenCalled());
  expect(gone).toHaveBeenCalledOnce();
  stopHearing();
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
