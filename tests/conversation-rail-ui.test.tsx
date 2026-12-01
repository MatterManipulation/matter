// @vitest-environment jsdom
// Install the DevTools hook before React loads; keep this side-effect import first.
import "./render-count-fixture.ts";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ConversationRail, type RailMark } from "../src/ui/conversation/ConversationRail.tsx";
import { commits } from "./render-count-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
let went: string[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  went = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const marks: RailMark[] = [
  { key: "a", question: "Why does the build fail?", answer: undefined, shown: false },
  {
    key: "b",
    question: "Bump it",
    answer: "Bumped esbuild to 0.25. The lockfile changed with it.",
    shown: true,
  },
  { key: "c", question: "Run the tests", answer: "All 12 pass.", shown: true },
  { key: "d", question: "Ship it", answer: undefined, shown: false },
  { key: "e", question: "Thanks", answer: "You're welcome.", shown: false },
];

const onGo = (key: string) => went.push(key);
const onWheel = () => {};
const show = (shown: readonly RailMark[], current: number | undefined = 1) =>
  act(async () =>
    root.render(<ConversationRail marks={shown} current={current} onGo={onGo} onWheel={onWheel} />),
  );

/** The button down the ticks, whose name says which message it goes to. */
const ticks = () => {
  const found = container.querySelector<HTMLButtonElement>(
    'nav[aria-label="Messages"] button[aria-label^="Go to message"]',
  );
  if (!found) throw new Error("no rail");
  return found;
};
const button = (name: string) => {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  if (!found) throw new Error(`no ${name}`);
  return found;
};
const card = () => container.querySelector('[role="tooltip"]');

/** The ticks laid out 10px apart from 100px down, as a window lays out five. */
const laidOut = () => {
  ticks().getBoundingClientRect = () => DOMRect.fromRect({ x: 12, y: 100, width: 40, height: 40 });
};
const mouse = (type: string, clientY: number, buttons = 0) =>
  act(async () => ticks().dispatchEvent(new MouseEvent(type, { bubbles: true, clientY, buttons })));

test("hovering a tick shows its message and its answer's first lines, and a press goes there", async () => {
  await show(marks);
  laidOut();
  await mouse("mousemove", 109);
  expect(ticks().getAttribute("aria-label")).toBe("Go to message: Bump it");
  expect(card()?.textContent).toBe("Bump itBumped esbuild to 0.25. The lockfile changed with it.");
  await mouse("mousemove", 121);
  expect(card()?.textContent).toBe("Run the testsAll 12 pass.");
  await mouse("click", 139);
  expect(went).toEqual(["e"]);
});

test("dragging along the ticks shows each message, and letting go goes to the last", async () => {
  await show(marks);
  laidOut();
  await mouse("mousedown", 100, 1);
  await mouse("mousemove", 121, 1);
  expect(card()?.textContent).toBe("Run the testsAll 12 pass.");
  await mouse("mousemove", 130, 1);
  expect(card()?.textContent).toBe("Ship it");
  await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { buttons: 0 })));
  await mouse("click", 130);
  expect(went).toEqual(["d"]);
});

test("the keyboard starts at the message the person is at, and moves and goes from there", async () => {
  await show(marks, 2);
  await act(async () => ticks().focus());
  expect(card()?.textContent).toBe("Run the testsAll 12 pass.");
  const key = (name: string) =>
    act(async () =>
      ticks().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })),
    );
  await key("ArrowUp");
  expect(ticks().getAttribute("aria-label")).toBe("Go to message: Bump it");
  await key("End");
  await key("Enter");
  expect(went).toEqual(["e"]);
});

test("the arrows above and below step from the message the person is at", async () => {
  await show(marks, 2);
  await act(async () => button("Previous message").click());
  await act(async () => button("Next message").click());
  expect(went).toEqual(["b", "d"]);
  await show(marks, 0);
  expect(button("Previous message").disabled).toBe(true);
});

test("under two messages there is no rail", async () => {
  await show(marks.slice(0, 1), 0);
  expect(container.querySelector("nav")).toBeNull();
  await show(marks.slice(0, 2), 0);
  expect(container.querySelector('nav[aria-label="Messages"]')).not.toBeNull();
});

test("streaming draws the rail only when the open card's own first lines change", async () => {
  const first = commits.length;
  await show(marks);
  const draws = (from: number) =>
    commits.slice(from).reduce(
      (sum, commit) => ({
        controller: sum.controller + (commit.names.ConversationRail ?? 0),
        drawing:
          sum.drawing +
          ["Rail", "RailStep", "Tooltip", "Chevron"].reduce(
            (total, name) => total + (commit.names[name] ?? 0),
            0,
          ),
      }),
      { controller: 0, drawing: 0 },
    );
  expect(draws(first).drawing).toBeGreaterThan(0);
  const stream = (answer: string) =>
    marks.map((mark) => (mark.key === "e" ? { ...mark, answer } : mark));
  const unchanged = async (answer: string) => {
    const from = commits.length;
    await show(stream(answer));
    expect(draws(from)).toEqual({ controller: 1, drawing: 0 });
  };

  await unchanged("Reading");
  expect(card()).toBeNull();
  laidOut();
  await mouse("mousemove", 110);
  await unchanged("Reading the");
  expect(card()?.textContent).toBe("Bump itBumped esbuild to 0.25. The lockfile changed with it.");
  await mouse("mousemove", 140);
  expect(card()?.textContent).toBe("ThanksReading the");
  const from = commits.length;
  await show(stream("Reading the file"));
  expect(draws(from).drawing).toBeGreaterThan(0);
  expect(card()?.textContent).toBe("ThanksReading the file");
  await unchanged("Reading the file");
});
