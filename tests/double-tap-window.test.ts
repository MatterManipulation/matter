// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { listenForDoubleTap } from "../src/renderer/double-tap.ts";

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.body.replaceChildren();
});

/** Listens on this window as Matter's mark does, counting the double taps. */
function listen() {
  let taps = 0;
  stops.push(listenForDoubleTap(window, "Control", () => taps++));
  return () => taps;
}
/** A row whose own handlers stop what they hear, as a list's often do. */
function row() {
  const element = document.createElement("button");
  for (const type of ["pointerdown", "wheel", "keydown"])
    element.addEventListener(type, (event) => event.stopPropagation());
  document.body.append(element);
  return element;
}
const key = (type: "keydown" | "keyup", at: Element = document.body) =>
  at.dispatchEvent(
    new KeyboardEvent(type, { key: "Control", ctrlKey: type === "keydown", bubbles: true }),
  );
const press = (at: Element) =>
  at.dispatchEvent(new MouseEvent("pointerdown", { ctrlKey: true, bubbles: true }));
const wheel = (at: Element) =>
  at.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 40, bubbles: true }));

test("Ctrl tapped twice alone is a double tap", () => {
  const taps = listen();
  key("keydown");
  key("keyup");
  key("keydown");
  key("keyup");
  expect(taps()).toBe(1);
});

test("two quick Ctrl+clicks on a row are no double tap, though the row stops the press", () => {
  const taps = listen();
  const picked = row();
  for (let click = 0; click < 2; click += 1) {
    key("keydown");
    press(picked);
    key("keyup");
  }
  expect(taps()).toBe(0);
});

test("the wheel turned with Ctrl held is no tap either, nor a press between two taps", () => {
  const taps = listen();
  const list = row();
  for (let turn = 0; turn < 2; turn += 1) {
    key("keydown");
    wheel(list);
    key("keyup");
  }
  expect(taps()).toBe(0);
  key("keydown");
  key("keyup");
  press(list);
  key("keydown");
  key("keyup");
  expect(taps()).toBe(0);
});
