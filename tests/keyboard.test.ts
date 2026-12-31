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
    <button class="conversation-latest">Scroll to end</button>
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
/** What was put off to after a step has gone by. */
const putOff = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
afterEach(async () => {
  vi.restoreAllMocks();
  await putOff();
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

test("Scroll to end goes with the box under it, in the middle as it stands", () => {
  one("textarea").focus();
  window.matterKeyboard?.([0, KEYBOARD], FULL, 285);
  expect(motions.get(one(".conversation-latest"))?.translate).toEqual(
    [0, KEYBOARD].map((height) => at(height).replace(/^0/, "-50%")),
  );
});

test("the caret is out of sight while its field moves with the keyboard", () => {
  const field = one("textarea");
  field.focus();
  window.matterKeyboard?.([0, KEYBOARD], FULL, 285);
  expect(field.style.caretColor).toBe("transparent");
  // It moves no more, whatever has the focus by then.
  one("button").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  expect(field.style.caretColor).toBe("");
});

test("what a window or a page out of sight has at its foot stays where it is", () => {
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div hidden><div class="matter-dock-foot"></div></div><div inert><div class="conversation-dock"></div></div>`,
  );
  one("#near").focus();
  window.matterKeyboard?.([0, KEYBOARD], FULL, 285, Date.now());
  expect(motions.size).toBe(4);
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
  const shortened = () => document.documentElement.hasAttribute("data-keyboard-took");
  expect(shortened()).toBe(false);
  height(FULL - KEYBOARD);
  expect(room()).toBe("");
  // A foot with nothing in it gives its room (dock.css).
  expect(shortened()).toBe(true);
  window.matterKeyboard?.([KEYBOARD, KEYBOARD - 40], FULL, 285, Date.now());
  expect(moved()).toEqual(NONE);
  height(FULL);
  expect(shortened()).toBe(false);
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

test("told one height at a time as it moves, it is at each, down to the last", () => {
  one("#near").focus();
  window.matterKeyboard?.([120], FULL, 1);
  // Both ends: one alone would set out from the page's foot at every step.
  expect(moved()[0]?.translate).toEqual([at(120), at(120)]);
  window.matterKeyboard?.([KEYBOARD], FULL);
  // Gone as it moves, before it is said to rest: its room is still there.
  window.matterKeyboard?.([0], FULL, 1);
  expect(room()).toBe(`${KEYBOARD}px`);
  expect(moved()[0]?.translate).toEqual([at(0), at(0)]);
  window.matterKeyboard?.([0], FULL);
  expect([room(), ...moved()]).toEqual(["", ...NONE]);
});

test("what goes with the keyboard hears it once, after its first step", async () => {
  const gone = vi.fn();
  const stopHearing = onKeyboardGone(gone);
  one("#near").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  window.matterKeyboard?.([KEYBOARD - 40], FULL);
  // On its side a phone's keyboard is lower.
  window.matterKeyboard?.([120], KEYBOARD);
  window.matterKeyboard?.([0], KEYBOARD + 1);
  // Back upright it may be said too tall before it is said right.
  window.matterKeyboard?.([2 * KEYBOARD], FULL);
  window.matterKeyboard?.([KEYBOARD], FULL);
  await putOff();
  expect(gone).not.toHaveBeenCalled();
  window.matterKeyboard?.([KEYBOARD, 0], FULL, 285, Date.now());
  expect(gone).not.toHaveBeenCalled();
  window.matterKeyboard?.([0], FULL);
  await vi.waitFor(() => expect(gone).toHaveBeenCalled());
  expect(gone).toHaveBeenCalledOnce();
  stopHearing();
});

test("dragged down by a finger it goes only once it is let go to go", async () => {
  const gone = vi.fn();
  stop.push(onKeyboardGone(gone));
  one("#near").focus();
  window.matterKeyboard?.([KEYBOARD], FULL);
  for (const height of [250, 150, 60]) {
    window.matterKeyboard?.([height], FULL, 1, undefined, KEYBOARD);
    expect(moved()[0]?.translate).toEqual([at(height), at(height)]);
  }
  await putOff();
  expect(gone).not.toHaveBeenCalled();
  // Let go high, it comes back up.
  window.matterKeyboard?.([200], FULL, 1, undefined, KEYBOARD);
  window.matterKeyboard?.([KEYBOARD], FULL);
  await putOff();
  expect(gone).not.toHaveBeenCalled();
  // Let go low, it goes.
  window.matterKeyboard?.([60], FULL, 1, undefined, KEYBOARD);
  window.matterKeyboard?.([40], FULL, 1, undefined, 0);
  await putOff();
  expect(gone).toHaveBeenCalledOnce();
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

/** A finger down on `selector` and up again, `moved` pixels on, as a phone tells it before any mouse's press. */
const finger = (selector: string, moved = 0) => {
  const to = (type: string, clientY: number) =>
    one(selector).dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: "touch",
        isPrimary: true,
        clientY,
      }),
    );
  to("pointerdown", 100);
  to("pointerup", 100 + moved);
};

test("a tap an iPhone follows with no mouse's press closes the keyboard all the same", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    one("textarea").focus();
    finger("p");
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(document.body);

    // Its press comes, and the part keeps the focus: the finger's tap says nothing more.
    one("textarea").focus();
    one("p").addEventListener("mousedown", (event) => event.preventDefault());
    finger("p");
    tap("p");
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("textarea"));

    // Kept to itself, as a terminal keeps the one that lets go of its words.
    one("p").addEventListener("mousedown", (event) => event.stopPropagation(), { once: true });
    finger("p");
    tap("p");
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("textarea"));

    // On a button, or dragged, it is no tap beside the field.
    finger("button i");
    vi.advanceTimersByTime(1000);
    finger("p", 40);
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("textarea"));
  } finally {
    vi.useRealTimers();
  }
});

test("a tap that starts the typing itself, as on a slide's words, keeps the keyboard", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // The part keeps the finger's press to itself: no mouse's press follows.
    const own = new AbortController();
    const { signal } = own;
    const types = () => one("#far").focus();
    one("p").addEventListener("pointerdown", (event) => event.preventDefault(), { signal });
    one("p").addEventListener("pointerup", types, { signal });
    one("#far").focus();
    finger("p");
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("#far"));
    own.abort();

    // Or the end of its touch, as a terminal does.
    const end = new Event("touchend", { bubbles: true, cancelable: true });
    one("p").addEventListener("touchend", (event) => event.preventDefault(), { once: true });
    finger("p");
    one("p").dispatchEvent(end);
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("#far"));

    // Or the tap made the field, as a text on a board: its mouse's press may come after.
    leaveField();
    one("p").addEventListener("pointerup", types, { once: true });
    finger("p");
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(one("#far"));
    leaveField();
    one("p").addEventListener("pointerup", types, { once: true });
    finger("p");
    tap("p");
    expect(document.activeElement).toBe(one("#far"));
    finger("p");
    tap("p");
    expect(document.activeElement).toBe(document.body);
  } finally {
    vi.useRealTimers();
  }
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
