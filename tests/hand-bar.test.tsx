// @vitest-environment jsdom
// The bar at the foot of the page in the hand: where the mark is, home and the
// way back from it, the open windows its hold shows, a finger's way along the
// bar, and home itself. And that a narrow window with a mouse has none of it.
import { WindowDock } from "@matter/ui";
import { act } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { QuarkAgentActivity } from "../src/agent/bridge.ts";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started, type WindowArea } from "../src/renderer/window-area.ts";
import type { AgentStanding } from "../src/sdk/agent-state.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { buttonIn, press, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { quarkOf, quarkWindow, stateOf, WITH_WINDOW } from "./window-fixture.ts";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
rootPerTest();

const quark = (n: number) =>
  quarkOf(
    `q${n}`,
    { ...WITH_WINDOW, title: `Quark ${n}`, views: ONE_SCREEN_VIEWS },
    { run: 1, rendererUrl: `app://matter/quarks/q${n}/ui.js` },
  );
const activity = (n: number, state: AgentStanding): QuarkAgentActivity => ({
  owner: { kind: "quark", installation: "q1", key: `${state}${n}`, record: `r${n}` },
  quark: { id: "q1", title: "Quark 1" },
  name: `${state} ${n}`,
  engine: "codex",
  activity: { state, since: Date.now() - n * 60_000 },
});
const some = (count: number, state: AgentStanding) =>
  Array.from({ length: count }, (_, at) => activity(at + 1, state));

function View() {
  return (
    <WindowDock label="List">
      <input aria-label="Find" />
    </WindowDock>
  );
}

/** Matter's page `width` wide under a finger, or a mouse, with `quarks` quarks. */
async function start({
  area = started([]),
  quarks = 5,
  agents = [],
  width = 360,
  coarse = true,
}: {
  area?: WindowArea;
  quarks?: number;
  agents?: QuarkAgentActivity[];
  width?: number;
  coarse?: boolean;
} = {}) {
  const was = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: was });
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
    addEventListener() {},
    removeEventListener() {},
  }));
  saveArea(area);
  const all = Array.from({ length: quarks }, (_, at) => quark(at + 1));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={desktopBridge({ platform: "darwin", state: async () => stateOf(...all) })}
        agentBridge={agentBridge({
          quarkActivity: { snapshot: async () => agents, subscribe: () => () => {} },
        })}
        loadQuark={async () => ({ default: oneScreen({ View }) })}
      />,
    ),
  );
  for (let n = 0; n < 5; n++) await act(async () => {});
}
const three = () => started([quarkWindow("q1"), quarkWindow("q2"), quarkWindow("q3")]);

const place = () => container.querySelector(".nucleus")?.getAttribute("data-place");
const mark = () => container.querySelector<HTMLElement>(".nucleus-mark");
const home = () => container.querySelector('[role="menu"][data-home]');
const front = () =>
  container.querySelector('.floating-window[aria-current="true"]')?.getAttribute("aria-label");
const tiles = () =>
  [...container.querySelectorAll(".hand-home .nucleus-tile-name")].map((each) => each.textContent);
const lines = (heading: string) =>
  [...container.querySelectorAll(`[role="group"][aria-label="${heading}"] .hand-home-title`)].map(
    (each) => each.textContent,
  );
/** The open sheet, over all of Matter. */
const sheet = (name: string) => document.querySelector(`[role="dialog"][aria-label="${name}"]`);

/** A finger's touch at `x`, as the page hears it. */
function touch(type: "touchstart" | "touchmove" | "touchend", on: Element, x: number, y = 760) {
  const at = { clientX: x, clientY: y };
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches: type === "touchend" ? [] : [at],
    changedTouches: [at],
  });
  return act(async () => {
    on.dispatchEvent(event);
  });
}
async function swipe(on: Element | null, from: number, to: number, down = 0) {
  if (!on) throw new Error("Nothing to swipe on");
  await touch("touchstart", on, from);
  await touch("touchend", on, to, 760 + down);
}
async function hold(ms: number) {
  const on = mark();
  if (!on) throw new Error("No mark");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await touch("touchstart", on, 38);
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await touch("touchend", on, 38);
  vi.useRealTimers();
}

test("in the hand the mark is in the bar, in a window and at home, and there is one", async () => {
  await start({ area: three() });
  expect(place()).toBe("bar");
  await press(mark());
  expect(home()).not.toBeNull();
  expect(place()).toBe("bar");
  expect(container.querySelectorAll(".nucleus canvas")).toHaveLength(1);
  // The head has the whole row: nothing of the mark's is kept free in it.
  const header = container.querySelector<HTMLElement>(".floating-window-header");
  expect(header?.style.getPropertyValue("--header-row-start")).toBe("0px");
});

test("a narrow window with a mouse keeps the mark in its row, and home as it was", async () => {
  await start({ area: three(), width: 500, coarse: false });
  expect(place()).toBe("row");
  await press(mark());
  expect(container.querySelector('[role="group"][aria-label="Open"]')).not.toBeNull();
  expect(container.querySelector(".hand-home")).toBeNull();
  await swipe(container.querySelector(".nucleus"), 300, 100);
  expect(savedArea().active).toBe("quark:q3");
});

test("pressed, the mark goes home; at home it goes back to the window in front", async () => {
  await start({ area: three() });
  expect(front()).toBe("Quark 3");
  await press(mark());
  expect(home()).not.toBeNull();
  await press(mark());
  expect(home()).toBeNull();
  expect(front()).toBe("Quark 3");
});

test("with no window open, home stays", async () => {
  await start();
  expect(home()).not.toBeNull();
  await press(mark());
  expect(home()).not.toBeNull();
});

test("held, the mark shows the open windows: a press goes to one, its end closes it", async () => {
  await start({ area: three() });
  await hold(500);
  const open = sheet("Open windows");
  expect(buttonIn(open, "Quark 3")?.getAttribute("aria-current")).toBe("true");
  // The hold's own release pressed nothing.
  expect(home()).toBeNull();
  await press(buttonIn(open, "Close Quark 2"));
  expect(buttonIn(sheet("Open windows"), "Quark 2")).toBeNull();
  await press(buttonIn(sheet("Open windows"), "Quark 1"));
  expect(sheet("Open windows")).toBeNull();
  expect(front()).toBe("Quark 1");
});

test("Close all closes every window, which leaves home", async () => {
  await start({ area: three() });
  await hold(500);
  await press(buttonIn(sheet("Open windows"), "Close all"));
  window.dispatchEvent(new Event("pagehide"));
  expect(savedArea().open).toEqual([]);
  expect(home()).not.toBeNull();
});

test("a press shorter than a hold, and a finger that moves on, open no windows", async () => {
  await start({ area: three() });
  await hold(300);
  expect(sheet("Open windows")).toBeNull();
  const on = mark();
  if (!on) throw new Error("No mark");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await touch("touchstart", on, 38);
  await touch("touchmove", on, 80);
  await act(async () => {
    vi.advanceTimersByTime(600);
  });
  expect(sheet("Open windows")).toBeNull();
});

test("a finger's way along the bar goes to the next window and the one before", async () => {
  await start({ area: three() });
  await press(mark());
  await press(mark());
  await swipe(container.querySelector(".nucleus"), 40, 140);
  expect(front()).toBe("Quark 2");
  const dock = () =>
    [...container.querySelectorAll('[data-window-id="quark:q2"] .matter-dock')].at(-1) ?? null;
  await swipe(dock(), 200, 280);
  expect(front()).toBe("Quark 1");
  // Nothing before the first.
  await swipe(container.querySelector(".nucleus"), 40, 140);
  expect(front()).toBe("Quark 1");
  await swipe(container.querySelector(".nucleus"), 140, 40);
  expect(front()).toBe("Quark 2");
});

test("a short way, one more down than across, and one off the bar switch nothing", async () => {
  await start({ area: three() });
  const nucleus = container.querySelector(".nucleus");
  await swipe(nucleus, 40, 88);
  await swipe(nucleus, 40, 140, 90);
  await swipe(container.querySelector(".floating-window-body"), 40, 200);
  expect(front()).toBe("Quark 3");
});

test("while the person types in the bar, a way along it is the field's", async () => {
  await start({ area: three() });
  const field = container.querySelector<HTMLInputElement>(
    '[data-window-id="quark:q3"] input[aria-label="Find"]',
  );
  await act(async () => field?.focus());
  await swipe(field, 200, 60);
  expect(front()).toBe("Quark 3");
});

test("home has two rows of tiles: all of them where they fit, else All, which opens the rest", async () => {
  await start({ quarks: 18 });
  expect(tiles()).toEqual([
    ...["Quark 1", "Quark 2", "Quark 3", "Quark 4", "Quark 5", "Quark 6"],
    "Settings",
    "All 18",
  ]);
  await press(buttonIn(container, "All 18"));
  const all = sheet("All quarks");
  expect(all?.querySelectorAll(".nucleus-tile")).toHaveLength(19);
  expect(buttonIn(all, "Marketplace")).not.toBeNull();
  expect(buttonIn(all, "Ask Matter to make a quark")).not.toBeNull();
  await press(buttonIn(all, "Quark 12"));
  expect(sheet("All quarks")).toBeNull();
  expect(front()).toBe("Quark 12");
  // Used, it has a tile, which says its window is open.
  await press(mark());
  expect(tiles()).toContain("Quark 12");
  expect(buttonIn(container, "Quark 12, open")?.hasAttribute("data-open")).toBe(true);
});

test("with five quarks home has no All", async () => {
  await start();
  expect(tiles()).toEqual(["Quark 1", "Quark 2", "Quark 3", "Quark 4", "Quark 5", "Settings"]);
});

test("home says what needs the person, failed ones after, then what works, three of each", async () => {
  await start({
    agents: [...some(2, "approval"), ...some(4, "failed"), ...some(5, "working")],
  });
  expect(lines("Needs you")).toEqual(["approval 2", "approval 1", "failed 4"]);
  expect(lines("Working")).toEqual(["working 5", "working 4", "working 3"]);
  const group = container.querySelector('[role="group"][aria-label="Needs you"]');
  await press(buttonIn(group, "3 more"));
  expect(lines("Needs you")).toHaveLength(6);
  expect(lines("Working")).toHaveLength(3);
  expect(buttonIn(container, "2 more")).not.toBeNull();
  // Its open windows are behind the mark's hold.
  expect(container.querySelector('[role="group"][aria-label="Open"]')).toBeNull();
});

test("home's field searches, its results over the page", async () => {
  await start();
  const field = container.querySelector('input[aria-label="Search or ask Matter"]');
  await typeInto(field, "Quark 2");
  expect(container.querySelector('.palette-dock [role="listbox"]')?.textContent).toContain(
    "Quark 2",
  );
});
