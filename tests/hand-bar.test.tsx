// @vitest-environment jsdom
// The bar at the foot of the page in the hand: where the mark is, home and the
// way back from it, the open windows its hold shows, a finger's way along the
// bar, and home itself. And that a narrow window with a mouse has none of it.
import { ModalBackdrop, ModalPanel, WindowDock } from "@matter/ui";
import { WindowRouteContext } from "@matter/ui/host";
import { act, useContext, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentWaiting, QuarkAgentActivity } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started, type WindowArea, withPage } from "../src/renderer/window-area.ts";
import type { AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { AgentStanding } from "../src/sdk/agent-state.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import type { QuarkConversationTarget } from "../src/sdk/conversations.ts";
import type { FinishedCard, ShownConversation } from "../src/sdk/desktop.ts";
import type { PaletteIndex } from "../src/sdk/palette.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { buttonIn, press, pressKey, typeInto } from "./page-controls.ts";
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

function Drawing({ conversation }: { conversation: QuarkConversationTarget }) {
  const drawn = useContext(WindowRouteContext)?.drawn;
  useEffect(() => drawn?.(conversation), [drawn, conversation]);
  return <View />;
}

/** Matter's page `width` wide under a finger, or a mouse, with `quarks` quarks. */
async function start({
  area = started([]),
  quarks = 5,
  agents = [],
  width = 360,
  coarse = true,
  published = [],
  waiting = [],
  requests = [],
  linked = [],
  draws,
  onShow = () => {},
  onWaiting = () => {},
  onAgents = () => {},
  onRequests = () => {},
  onNotice = () => {},
  onFinished = () => {},
  onAct = () => {},
  View: Shown = View,
}: {
  area?: WindowArea;
  quarks?: number;
  agents?: QuarkAgentActivity[];
  width?: number;
  coarse?: boolean;
  published?: PaletteIndex[];
  waiting?: AgentWaiting[];
  /** What Matter itself holds for the person. */
  requests?: ConfirmationRequest[];
  linked?: AgentView["linked"];
  /** The conversation every quark's window draws, as `AgentConversation` says it does. */
  draws?: QuarkConversationTarget;
  /** Given what a clicked notice calls. */
  onShow?: (show: (conversation: ShownConversation) => void) => void;
  /** Given what an agent's ask that arrives later calls. */
  onWaiting?: (hear: (waiting: AgentWaiting[]) => void) => void;
  /** Given what a change in what the agents do calls. */
  onAgents?: (hear: (agents: QuarkAgentActivity[]) => void) => void;
  /** Given what a request that arrives later calls. */
  onRequests?: (hear: (requests: ConfirmationRequest[]) => void) => void;
  /** Given what a clicked notice of an ask calls. */
  onNotice?: (show: (id: string | null) => void) => void;
  /** Given what a turn that ended calls. */
  onFinished?: (tell: (finished: FinishedCard) => void) => void;
  /** Given each answer that goes to an agent. */
  onAct?: (act: AgentPersonAct) => void;
  View?: typeof View;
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
        bridge={desktopBridge({
          platform: "darwin",
          state: async () => stateOf(...all),
          confirmations: {
            snapshot: async () => requests,
            subscribe: (listener) => {
              onRequests(listener);
              return () => {};
            },
            resolve: async () => ({ ok: true }),
          },
          onShowWaiting: (show) => {
            onNotice(show);
            return () => {};
          },
          onFinished: (tell) => {
            onFinished(tell);
            return () => {};
          },
          onShowConversation: (show) => {
            onShow(show);
            return () => {};
          },
          palette: {
            snapshot: async () => published,
            subscribe: () => () => {},
            run: async () => ({ ok: true }),
          },
        })}
        agentBridge={agentBridge({
          view: async () => viewOf({ session: null, linked }),
          act: async (_owner, act) => {
            onAct(act);
            return { ok: true };
          },
          quarkAgents: {
            snapshot: async () => waiting,
            subscribe: (listener) => {
              onWaiting(listener);
              return () => {};
            },
          },
          quarkActivity: {
            snapshot: async () => agents,
            subscribe: (listener) => {
              onAgents(listener);
              return () => {};
            },
          },
        })}
        loadQuark={async () => ({
          default: oneScreen({ View: draws ? () => <Drawing conversation={draws} /> : Shown }),
        })}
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
/** Home's group of lines whose name, as "3 need you", ends in `name`. */
const group = (name: "you" | "working") =>
  container.querySelector(`.hand-home [role="group"][aria-label$="${name}"]`);
const lines = (name: "you" | "working") =>
  [...(group(name)?.querySelectorAll(".hand-home-title") ?? [])].map((each) => each.textContent);
/** The open sheet, over all of Matter. */
const sheet = (name: string) =>
  document.querySelector(`.matter-modal-backdrop [role="dialog"][aria-label="${name}"]`);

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
  await vi.waitFor(() => expect(sheet("Open windows")).toBeNull());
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

test("home's tiles are the quarks alone; past ten, All opens the rest", async () => {
  await start({ quarks: 18 });
  expect(tiles()).toEqual(Array.from({ length: 10 }, (_, at) => `Quark ${at + 1}`));
  await press(buttonIn(container, "All 18 quarks"));
  const all = sheet("All quarks");
  expect(all?.querySelectorAll('[role="menuitem"]')).toHaveLength(18);
  await press(buttonIn(all, "Quark 14"));
  expect(sheet("All quarks")).toBeNull();
  expect(front()).toBe("Quark 14");
  // Used, it has a tile, which says its window is open.
  await press(mark());
  expect(tiles()).toContain("Quark 14");
  expect(buttonIn(container, "Quark 14, open")?.hasAttribute("data-open")).toBe(true);
});

test("with five quarks home has no All", async () => {
  await start();
  expect(tiles()).toEqual(["Quark 1", "Quark 2", "Quark 3", "Quark 4", "Quark 5"]);
  expect(buttonIn(container, "All 5 quarks")).toBeNull();
});

test("All quarks lists them by name", async () => {
  await start({ quarks: 12 });
  await press(buttonIn(container, "All 12 quarks"));
  const names = [...(sheet("All quarks")?.querySelectorAll(".nucleus-tile-name") ?? [])].map(
    (each) => each.textContent ?? "",
  );
  expect(names).toHaveLength(12);
  expect(names).toEqual(names.toSorted((a, b) => a.localeCompare(b)));
});

test("what is Matter's own is behind home's dots, with a window open too", async () => {
  await start({ area: three() });
  await press(mark());
  await press(buttonIn(container, "More for Matter"));
  const own = [...(sheet("Matter")?.querySelectorAll(".hand-own-act") ?? [])];
  expect(own.map((each) => each.textContent)).toEqual(["New quark", "Marketplace", "Settings"]);
  await press(buttonIn(sheet("Matter"), "Settings"));
  expect(sheet("Matter")).toBeNull();
  expect(front()).toBe("Settings");
});

/** Two windows of Quark 1's, the first of them used last, and one of Quark 2's in front. */
const twice = () => started([quarkWindow("q1", 2), quarkWindow("q1"), quarkWindow("q2")]);
const listed = (name: string) =>
  [...(sheet(name)?.querySelectorAll(".hand-window-title") ?? [])].map((each) => each.textContent);

test("a quark with several windows open asks which, the last used first", async () => {
  await start({ area: twice() });
  await press(mark());
  await press(buttonIn(container, "Quark 1, open"));
  expect(home()).not.toBeNull();
  expect(sheet("Quark 1")?.querySelector("h2")?.textContent).toBe("Quark 1");
  expect(listed("Quark 1")).toEqual(["Quark 1", "Quark 1 2"]);
  expect(sheet("Quark 1")?.querySelector(".hand-window-quark")?.textContent).toBe("Last used");
  expect(buttonIn(sheet("Quark 1"), "Close all")).toBeNull();
  await press(buttonIn(sheet("Quark 1"), "Quark 1 2"));
  expect(sheet("Quark 1")).toBeNull();
  expect(home()).toBeNull();
  expect(front()).toBe("Quark 1 2");
});

test("a window closed there leaves the sheet while the quark has another, and home after", async () => {
  await start({ area: twice() });
  await press(mark());
  await press(buttonIn(container, "Quark 1, open"));
  await press(buttonIn(sheet("Quark 1"), "Close Quark 1"));
  expect(listed("Quark 1")).toEqual(["Quark 1 2"]);
  await press(buttonIn(sheet("Quark 1"), "Close Quark 1 2"));
  await vi.waitFor(() => expect(sheet("Quark 1")).toBeNull());
  expect(home()).not.toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  expect(savedArea().open).toEqual(["quark:q2"]);
});

test("a quark with one window goes back to it, and All quarks asks which as home does", async () => {
  await start({ area: twice(), quarks: 12 });
  await press(mark());
  await press(buttonIn(container, "Quark 2, open"));
  expect(home()).toBeNull();
  expect(front()).toBe("Quark 2");
  await press(mark());
  await press(buttonIn(container, "All 12 quarks"));
  await press(buttonIn(sheet("All quarks"), "Quark 1, open"));
  await press(buttonIn(sheet("Quark 1"), "Quark 1 2"));
  expect(sheet("All quarks")).toBeNull();
  expect(front()).toBe("Quark 1 2");
});

test("in a narrow window with a mouse a tile goes to the window used last", async () => {
  await start({ area: twice(), width: 500, coarse: false });
  await press(mark());
  await press(buttonIn(container, "Quark 1, open"));
  expect(sheet("Quark 1")).toBeNull();
  expect(front()).toBe("Quark 1");
});

const fold = (count: number) => buttonIn(container, `${count} working, shows them`);

test("home says how many need the person and lists each; those at work are one line", async () => {
  await start({
    agents: [...some(2, "approval"), ...some(4, "failed"), ...some(15, "working")],
  });
  expect(container.querySelector(".hand-home-sum")?.textContent).toBe("6 need you");
  expect(group("you")?.getAttribute("aria-label")).toBe("6 need you");
  expect(lines("you")).toEqual([
    "approval 2",
    "approval 1",
    "failed 4",
    "failed 3",
    "failed 2",
    "failed 1",
  ]);
  expect(row("you")?.getAttribute("aria-label")).toContain("Pending approval");
  expect(group("working")).toBeNull();
  expect(fold(15)?.textContent).toBe("15 working");
  expect(fold(15)?.querySelectorAll(".hand-home-agent")).toHaveLength(3);
  // Its open windows are behind the mark's hold.
  expect(container.querySelector('[role="group"][aria-label="Open"]')).toBeNull();
});

test("the line of those at work opens them all, and one of them its conversation", async () => {
  await start({ area: three(), agents: some(3, "working") });
  await press(mark());
  await press(fold(3));
  const rows = [...(sheet("Working")?.querySelectorAll<HTMLElement>(".hand-home-row") ?? [])];
  expect(rows.map((each) => each.getAttribute("aria-label"))).toEqual([
    "working 3, Working, Codex, Quark 1",
    "working 2, Working, Codex, Quark 1",
    "working 1, Working, Codex, Quark 1",
  ]);
  await press(rows[1]);
  expect(sheet("Working")).toBeNull();
  expect(home()).toBeNull();
  expect(front()).toBe("Quark 1");
});

test("the mark in front of those at work is one that works now, whose light goes round", async () => {
  // The longest at it first: the third waits on its own work.
  await start({
    agents: [
      activity(1, "working"),
      activity(2, "waiting"),
      ...[3, 4].map((n) => activity(n, "working")),
    ],
  });
  const marks = [...(fold(4)?.querySelectorAll(".hand-home-agent") ?? [])];
  expect(marks.map((each) => each.getAttribute("data-state"))).toEqual([
    "working",
    "waiting",
    "working",
  ]);
});

test("one that starts to need the person leaves those at work for a line of its own", async () => {
  let hear: (agents: QuarkAgentActivity[]) => void = () => {};
  const [first, second] = [activity(1, "working"), activity(2, "working")];
  const third = activity(3, "working");
  await start({ agents: [first, second, third], onAgents: (listener) => (hear = listener) });
  await press(fold(3));
  const asks = { ...third, activity: { state: "input" as const, since: 1 } };
  await act(async () => hear([first, second, asks]));
  expect(lines("you")).toEqual(["working 3"]);
  expect(fold(2)).not.toBeNull();
  // One left is a line of its own at home; the sheet the person is in stays while it works.
  await act(async () => hear([first, asks]));
  expect(lines("working")).toEqual(["working 1"]);
  expect(sheet("Working")?.querySelectorAll(".hand-home-row")).toHaveLength(1);
  await act(async () => hear([asks]));
  await vi.waitFor(() => expect(sheet("Working")).toBeNull());
  // Work that starts later opens nothing by itself.
  await act(async () => hear([first, second]));
  expect(sheet("Working")).toBeNull();
});

test("with nobody waiting for the person home has no head", async () => {
  await start({ agents: some(3, "working") });
  expect(container.querySelector(".hand-home-sum")).toBeNull();
  expect(fold(3)).not.toBeNull();
});

test("with nothing going on home counts nothing", async () => {
  await start();
  expect(container.querySelector(".hand-home-sum")).toBeNull();
});

test("one alone needs the person", async () => {
  await start({ agents: some(1, "input") });
  expect(container.querySelector(".hand-home-sum")?.textContent).toBe("1 needs you");
});

/** A conversation of Quark 1's that asks to push, never shown on this page. */
const PUSH = activity(1, "approval");
const ASKS: AgentWaiting = {
  owner: PUSH.owner,
  quark: PUSH.quark,
  name: PUSH.name,
  approvals: [
    {
      id: "push",
      askedAt: 1,
      title: "git push",
      toolKind: "execute",
      input: "git push",
      options: [
        { id: "allow", name: "Allow", kind: "allow_once" },
        { id: "decline", name: "Decline", kind: "reject_once" },
      ],
    },
  ],
  questions: [],
};
const MATTER = { kind: "matter" } as const;
const row = (name: "you" | "working") =>
  group(name)?.querySelector<HTMLElement>(".hand-home-row") ?? null;
const card = () => document.querySelector(".hand-card:not([data-line])");

test("put away for later, an ask of a conversation with no place known here opens its card, not what is there", async () => {
  await start({ area: started([quarkWindow("q1")]), agents: [PUSH], waiting: [ASKS] });
  expect(card()?.textContent).toContain("git push");
  await press(buttonIn(card(), "Put away"));
  expect(card()).toBeNull();
  await press(mark());
  await press(row("you"));
  expect(card()?.textContent).toContain("git push");
});

const atItem = () => withPage(started([quarkWindow("q1")]), "quark:q1", "item");
const page = () => savedArea().pages["quark:q1"];

test.each(["failed", "working"] as const)(
  "a %s conversation with no place known here opens its quark's list, never what was there last",
  async (state) => {
    await start({ area: atItem(), agents: [activity(1, state)] });
    await press(mark());
    await press(row(state === "failed" ? "you" : "working"));
    expect(front()).toBe("Quark 1");
    await vi.waitFor(() => expect(page()).toBe("list"));
  },
);

test("a conversation this phone never drew opens where its quark says it is", async () => {
  const area = withPage(started([quarkWindow("q1")]), "quark:q1", "list");
  await start({
    area,
    agents: [{ ...activity(1, "working"), opens: { kind: "place", view: "main" } }],
  });
  await press(mark());
  await press(row("working"));
  expect(front()).toBe("Quark 1");
  await vi.waitFor(() => expect(page()).toBe("item"));
});

test("a place its quark no longer has leaves it at the quark's list", async () => {
  await start({
    area: atItem(),
    agents: [{ ...activity(1, "working"), opens: { kind: "place", view: "gone" } }],
  });
  await press(mark());
  await press(row("working"));
  await vi.waitFor(() => expect(page()).toBe("list"));
});

test("what it asks is answered in its conversation, where its quark says that is", async () => {
  const opens = { kind: "place", view: "main" } as const;
  await start({
    area: withPage(started([quarkWindow("q1")]), "quark:q1", "list"),
    agents: [{ ...PUSH, opens }],
    waiting: [{ ...ASKS, opens }],
  });
  await press(buttonIn(card(), "Put away"));
  await press(mark());
  await press(row("you"));
  await vi.waitFor(() => expect(page()).toBe("item"));
});

test("what it asks opens as its card where its quark no longer has that place", async () => {
  const opens = { kind: "place", view: "gone" } as const;
  await start({
    area: started([quarkWindow("q1")]),
    agents: [{ ...PUSH, opens }],
    waiting: [{ ...ASKS, opens }],
  });
  await press(buttonIn(card(), "Put away"));
  await press(mark());
  await press(row("you"));
  expect(card()?.textContent).toContain("git push");
});

test("what one asks that another took the place of opens as its card, though it was drawn there", async () => {
  await start({
    area: atItem(),
    agents: [{ ...PUSH, replaced: true }],
    waiting: [ASKS],
    draws: PUSH.owner,
  });
  await press(buttonIn(card(), "Put away"));
  await press(mark());
  await press(row("you"));
  expect(card()?.textContent).toContain("git push");
});

test("an answer being typed on a card is there still after a look at home", async () => {
  const theme = { id: "q", kind: "agent" as const, askedAt: 1, message: "Which theme?" };
  await start({
    area: atItem(),
    agents: [activity(1, "input")],
    waiting: [
      {
        ...ASKS,
        owner: activity(1, "input").owner,
        approvals: [],
        questions: [
          { ...theme, fields: [{ key: "a", kind: "text", title: "Name", required: true }] },
        ],
      },
    ],
  });
  const answer = () => card()?.querySelector<HTMLInputElement>("input, textarea");
  await typeInto(answer(), "Harbour");
  await press(mark());
  await press(mark());
  expect(answer()?.value).toBe("Harbour");
});

test("at home Back puts away nothing that home hides", async () => {
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  await start({ area: three(), agents: [PUSH], onWaiting: (listener) => (ask = listener) });
  await press(mark());
  await act(async () => ask([ASKS]));
  // Home's own line says it: no card says it too.
  expect(lines("you")).toEqual(["approval 1"]);
  expect(card()).toBeNull();
  await act(async () => void window.matterBack?.());
  await press(mark());
  expect(card()?.textContent).toContain("git push");
});

test("what home lists as waiting holds back no news there", async () => {
  let tell: (finished: FinishedCard) => void = () => {};
  await start({
    area: three(),
    agents: [PUSH],
    waiting: [ASKS],
    onFinished: (given) => (tell = given),
  });
  await press(mark());
  await act(async () => tell({ id: "f", from: "Matter", line: "Done", conversation: MATTER }));
  expect(document.querySelector(".hand-card[data-line]")?.textContent).toContain("Done");
  expect(card()).toBeNull();
});

test("a clicked notice of an ask goes from home to its card", async () => {
  let show: (id: string | null) => void = () => {};
  await start({
    area: three(),
    agents: [PUSH],
    waiting: [ASKS],
    onNotice: (given) => (show = given),
  });
  await press(mark());
  expect(card()).toBeNull();
  await act(async () => show(null));
  expect(home()).toBeNull();
  expect(card()?.textContent).toContain("git push");
});

/** What an agent of another program asks: it is in no conversation here. */
const OUTSIDE: ConfirmationRequest = {
  id: "outside",
  title: "Add a repository?",
  rows: [],
  confirmLabel: "Add",
  askedAt: 2,
  requester: { id: "code", installation: "code", title: "Code" },
  caller: { kind: "outside" },
};
const news = () => document.querySelector(".hand-card[data-line]");

/** Another agent's ask, and a page that draws its own conversation's (`PUSH`)
 * while `asks` says it does. */
const LINT = activity(2, "approval");
const OTHER: AgentWaiting = {
  ...ASKS,
  owner: LINT.owner,
  name: LINT.name,
  approvals: ASKS.approvals.map((push) => ({
    ...push,
    id: "lint",
    askedAt: 0,
    title: "pnpm lint",
    input: "pnpm lint",
  })),
};
function asking(from: boolean) {
  let set: (asks: boolean) => void = () => {};
  const View = () => {
    const [asks, setAsks] = useState(from);
    set = setAsks;
    return (
      <PendingPanel
        onOpenLink={() => {}}
        asks={
          asks
            ? ASKS.approvals.map((approval) => ({
                request: { owner: ASKS.owner, kind: "approval" as const, approval },
              }))
            : []
        }
        calls={new Map()}
      />
    );
  };
  return { View, asks: (now: boolean) => set(now) };
}

test("a conversation that asks on the page is the one ask: another's card comes once it is answered, and takes no second tap", async () => {
  const page = asking(true);
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  let request: (requests: ConfirmationRequest[]) => void = () => {};
  const acts: AgentPersonAct[] = [];
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [OTHER, ASKS],
    onWaiting: (hear) => (ask = hear),
    onRequests: (hear) => (request = hear),
    onAct: (act) => acts.push(act),
    View: page.View,
  });
  expect(document.querySelector('[aria-label="Waiting for your answer"]')).not.toBeNull();
  expect(card()).toBeNull();
  // Home lists the other all the same.
  await press(mark());
  expect(lines("you")).toEqual(["approval 2", "approval 1"]);
  await press(mark());
  expect(card()).toBeNull();
  // What the person themselves started is theirs to answer first.
  const OWN: ConfirmationRequest = {
    ...OUTSIDE,
    id: "own",
    title: "Remove Notes?",
    caller: { kind: "person" },
  };
  await act(async () => request([OWN]));
  expect(document.querySelector(".hand-card-sheet")?.textContent).toContain("Remove Notes?");
  await act(async () => request([]));
  expect(card()).toBeNull();
  // Answered in its place, the next one's ✓ stands where Allow was pressed.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    page.asks(false);
    ask([OTHER]);
  });
  expect(card()?.textContent).toContain("pnpm lint");
  await act(async () => void vi.advanceTimersByTime(500));
  await press(buttonIn(card(), "Allow"));
  expect(acts).toEqual([]);
  await act(async () => void vi.advanceTimersByTime(200));
  await press(buttonIn(card(), "Allow"));
  expect(acts).toEqual([{ op: "answer", approval: "lint", option: "allow" }]);
});

test.each([
  ["a tapped notice", "notice"],
  ["a line on Home whose conversation has no place", "line"],
])("the ask of %s shows over a page that asks too, until it is answered", async (_, by) => {
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  let show: (id: string | null) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [OTHER, ASKS],
    onWaiting: (hear) => (ask = hear),
    onNotice: (given) => (show = given),
    View: asking(true).View,
  });
  expect(card()).toBeNull();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  if (by === "notice") await act(async () => show(null));
  else {
    await press(mark());
    await press(row("you"));
  }
  expect(home()).toBeNull();
  expect(card()?.textContent).toContain("pnpm lint");
  // The pick's own time runs out; what they picked stays.
  await act(async () => void vi.advanceTimersByTime(5_000));
  expect(card()?.textContent).toContain("pnpm lint");
  // Answered, the page's is the one ask again, though another agent's comes.
  const [lint] = OTHER.approvals;
  if (!lint) throw new Error("unreachable");
  await act(async () =>
    ask([ASKS, { ...OTHER, approvals: [{ ...lint, id: "next", askedAt: 9 }] }]),
  );
  expect(card()).toBeNull();
});

test("one picked over a page that asks and put away stays away", async () => {
  let show: (id: string | null) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [OTHER, ASKS],
    onNotice: (given) => (show = given),
    View: asking(true).View,
  });
  await act(async () => show(null));
  await press(buttonIn(card(), "Put away"));
  expect(card()).toBeNull();
});

test("words half typed to another agent's question are there when its card is back, once the page's own ask is answered", async () => {
  const naming: AgentWaiting = {
    ...OTHER,
    approvals: [],
    questions: [
      {
        id: "name",
        kind: "agent",
        askedAt: 0,
        message: "What is it called?",
        fields: [{ key: "a", kind: "text", title: "Name", required: true }],
      },
    ],
  };
  const page = asking(false);
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [naming],
    onWaiting: (hear) => (ask = hear),
    View: page.View,
  });
  const field = () => card()?.querySelector<HTMLInputElement>("input, textarea");
  await typeInto(field(), "Harb");
  await act(async () => {
    page.asks(true);
    ask([naming, ASKS]);
  });
  expect(card()).toBeNull();
  await act(async () => {
    page.asks(false);
    ask([naming]);
  });
  expect(field()?.value).toBe("Harb");
});

/** What an agent of its own thread asks, as the newest of those that wait. */
const later = (id: string, n: number): AgentWaiting => ({
  ...ASKS,
  owner: activity(n, "approval").owner,
  name: `approval ${n}`,
  approvals: ASKS.approvals.map((push) => ({
    ...push,
    id,
    askedAt: n,
    title: `pnpm ${id}`,
    input: `pnpm ${id}`,
  })),
});

test("what is put away waits on Home alone: the card shows what came since, and counts only that", async () => {
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT, activity(3, "approval"), activity(4, "approval")],
    waiting: [OTHER, ASKS],
    onWaiting: (hear) => (ask = hear),
  });
  expect(card()?.getAttribute("data-behind")).toBe("1");
  await press(buttonIn(card(), "Put away"));
  expect(card()).toBeNull();
  await act(async () => ask([OTHER, ASKS, later("build", 3)]));
  expect(card()?.textContent).toContain("pnpm build");
  expect(card()?.hasAttribute("data-behind")).toBe(false);
  await act(async () => ask([OTHER, ASKS, later("build", 3), later("docs", 4)]));
  expect(card()?.textContent).toContain("pnpm build");
  expect(card()?.getAttribute("data-behind")).toBe("1");
  // Answered, those put away stay so.
  await act(async () => ask([OTHER, ASKS]));
  expect(card()).toBeNull();
  await press(mark());
  expect(lines("you")).toHaveLength(4);
  // One he picks comes back alone, and stays away again once put away.
  const lint = [...(group("you")?.querySelectorAll<HTMLElement>(".hand-home-row") ?? [])].find(
    (each) => each.textContent?.includes(LINT.name),
  );
  await press(lint);
  expect(card()?.textContent).toContain("pnpm lint");
  expect(card()?.hasAttribute("data-behind")).toBe(false);
  await press(buttonIn(card(), "Put away"));
  expect(card()).toBeNull();
});

test("a notice of several opens on the oldest that came since, not on one put away", async () => {
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  let show: (id: string | null) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [OTHER],
    onWaiting: (hear) => (ask = hear),
    onNotice: (given) => (show = given),
  });
  await press(buttonIn(card(), "Put away"));
  await act(async () => ask([OTHER, later("build", 3), later("docs", 4)]));
  await act(async () => show(null));
  expect(card()?.textContent).toContain("pnpm build");
  expect(card()?.getAttribute("data-behind")).toBe("1");
});

test("a sheet the person opens keeps the card under it out of reach, and Back closes the sheet alone", async () => {
  await start({ area: three(), agents: [PUSH], waiting: [ASKS] });
  expect(card()?.hasAttribute("inert")).toBe(false);
  await hold(500);
  expect(sheet("Open windows")).not.toBeNull();
  expect(card()?.hasAttribute("inert")).toBe(true);
  await act(async () => void window.matterBack?.());
  await vi.waitFor(() => expect(sheet("Open windows")).toBeNull());
  expect(card()?.textContent).toContain("git push");
  expect(card()?.hasAttribute("inert")).toBe(false);
});

test("a card takes no press for a moment once a sheet has closed", async () => {
  await start({ area: three(), agents: [PUSH], waiting: [ASKS] });
  const settling = () => card()?.hasAttribute("data-settling");
  expect(settling()).toBe(false);
  await hold(500);
  await act(async () => void window.matterBack?.());
  await vi.waitFor(() => expect(sheet("Open windows")).toBeNull());
  expect(settling()).toBe(true);
  await vi.waitFor(() => expect(settling()).toBe(false));
});

test("a card that comes while a sheet is open waits under it: the focus and Escape are the sheet's", async () => {
  let ask: (requests: ConfirmationRequest[]) => void = () => {};
  await start({ area: three(), onRequests: (hear) => (ask = hear) });
  await hold(500);
  const had = document.activeElement;
  expect(sheet("Open windows")?.contains(had)).toBe(true);
  await act(async () => ask([OUTSIDE]));
  expect(card()?.textContent).toContain("Add a repository?");
  expect(card()?.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(had);
  await pressKey("Escape");
  await vi.waitFor(() => expect(sheet("Open windows")).toBeNull());
  expect(card()?.textContent).toContain("Add a repository?");
  expect(card()?.hasAttribute("inert")).toBe(false);
});

test("news that comes while a sheet is open stays until the person could read it", async () => {
  let tell: (finished: FinishedCard) => void = () => {};
  await start({ area: three(), onFinished: (given) => (tell = given) });
  await hold(500);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  await act(async () => tell({ id: "f", from: "Matter", line: "Done", conversation: MATTER }));
  await wait(20_000);
  expect(news()?.textContent).toContain("Done");
  await pressKey("Escape");
  await wait(1_000);
  expect(sheet("Open windows")).toBeNull();
  expect(news()?.textContent).toContain("Done");
  await wait(6_000);
  expect(news()).toBeNull();
});

test("news waits while the page itself asks, and comes with its whole time once that is answered, after another's card", async () => {
  const page = asking(true);
  let tell: (finished: FinishedCard) => void = () => {};
  let ask: (waiting: AgentWaiting[]) => void = () => {};
  await start({
    area: started([quarkWindow("q1")]),
    agents: [PUSH, LINT],
    waiting: [ASKS],
    onFinished: (given) => (tell = given),
    onWaiting: (hear) => (ask = hear),
    View: page.View,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  await act(async () => tell({ id: "f", from: "Matter", line: "Done", conversation: MATTER }));
  expect(news()).toBeNull();
  await wait(20_000);
  expect(news()).toBeNull();
  // Answered as another's ask waits: that one's card goes first.
  await act(async () => {
    page.asks(false);
    ask([OTHER]);
  });
  expect(card()?.textContent).toContain("pnpm lint");
  expect(news()).toBeNull();
  await act(async () => ask([]));
  expect(news()?.textContent).toContain("Done");
  await wait(5_000);
  expect(news()?.textContent).toContain("Done");
  await wait(1_500);
  expect(news()).toBeNull();
});

/** A view with a dialog of its own, which its button puts to work. */
function Asking() {
  const [busy, setBusy] = useState(false);
  return (
    <ModalBackdrop onClose={() => {}} dismissible={!busy}>
      <ModalPanel width="narrow" aria-label="New deck">
        <button type="button" onClick={() => setBusy(true)}>
          Save
        </button>
      </ModalPanel>
    </ModalBackdrop>
  );
}

test("a dialog left in a window under home keeps nothing from home's card", async () => {
  await start({ area: three(), requests: [OUTSIDE], View: Asking });
  await vi.waitFor(() => expect(card()?.hasAttribute("inert")).toBe(true));
  await act(async () => window.matterBack?.());
  await press(mark());
  expect(home()).not.toBeNull();
  expect(card()?.textContent).toContain("Add a repository?");
  expect(card()?.hasAttribute("inert")).toBe(false);
});

test("a dialog that goes to work gives back the card it may wait on", async () => {
  await start({ area: started([quarkWindow("q1")]), requests: [OUTSIDE], View: Asking });
  await vi.waitFor(() => expect(card()?.hasAttribute("inert")).toBe(true));
  await press(buttonIn(sheet("New deck"), "Save"));
  expect(card()?.hasAttribute("inert")).toBe(false);
});

test("a request in no conversation is said once at home: by its card, or, put away, by its line", async () => {
  let tell: (finished: FinishedCard) => void = () => {};
  await start({
    area: three(),
    agents: [PUSH],
    waiting: [ASKS],
    requests: [OUTSIDE],
    onFinished: (given) => (tell = given),
  });
  await press(mark());
  expect(card()?.textContent).toContain("Add a repository?");
  expect(lines("you")).toEqual(["approval 1"]);
  await press(buttonIn(card(), "Put away"));
  expect(card()).toBeNull();
  expect(lines("you")).toEqual(["Code, for an agent outside Matter", "approval 1"]);
  // Nothing holds news back then.
  await act(async () => tell({ id: "f", from: "Matter", line: "Done", conversation: MATTER }));
  expect(news()?.textContent).toContain("Done");
  await press(
    [...(group("you")?.querySelectorAll(".hand-home-row") ?? [])].find((each) =>
      each.textContent?.includes("Add a repository?"),
    ),
  );
  expect(card()?.textContent).toContain("Add a repository?");
});

test("the mark stays in its circle while a card shows", async () => {
  await start({ area: three(), agents: [PUSH], waiting: [ASKS] });
  expect(card()).not.toBeNull();
  expect(card()?.querySelector("[data-mark-seat]")).toBeNull();
  const drawn = container.querySelector(".nucleus canvas")?.closest(".nucleus");
  expect(drawn?.getAttribute("data-place")).toBe("bar");
  expect(mark()?.closest(".nucleus")?.getAttribute("data-place")).toBe("bar");
});

test("a card's name goes to the thread its quark says it is at, never drawn here", async () => {
  const opens = { kind: "place", view: "main" } as const;
  await start({
    area: withPage(started([quarkWindow("q1")]), "quark:q1", "list"),
    agents: [{ ...PUSH, opens }],
    waiting: [{ ...ASKS, opens }],
  });
  await press(buttonIn(card(), `Open ${PUSH.name}`));
  await vi.waitFor(() => expect(page()).toBe("item"));
});

test("a clicked notice of a conversation with no place known here opens the list too", async () => {
  let show: (conversation: ShownConversation) => void = () => {};
  await start({ area: atItem(), onShow: (given) => (show = given) });
  await act(async () => show({ kind: "quark", installation: "q1", key: "elsewhere" }));
  await vi.waitFor(() => expect(page()).toBe("list"));
});

test("a conversation its window draws, at no place of its own, opens in that window", async () => {
  const working = activity(1, "working");
  const area = withPage(started([quarkWindow("q1")]), "quark:q1", "list");
  await start({ area, agents: [working], draws: working.owner });
  await press(mark());
  await press(row("working"));
  await vi.waitFor(() => expect(page()).toBe("item"));
});

const FAR_HELPER: NonNullable<AgentView["linked"]>[number] = {
  helper: {
    kind: "helper",
    parent: { kind: "computer", device: "laptop", tree: "t1" },
    helper: "h1",
  },
  from: "laptop",
  description: "Read the logs",
  engine: "codex",
  asks: [],
  standing: { state: "working", since: 1 },
};

test("a helper of another computer's at work says so and is nothing to press", async () => {
  await start({
    area: three(),
    linked: [FAR_HELPER],
  });
  await press(mark());
  expect(row("working")?.textContent).toContain("from laptop");
  expect(row("working")?.getAttribute("aria-disabled")).toBe("true");
  await press(row("working"));
  expect(home()).not.toBeNull();
});

test("home opens on the first line that can be pressed", async () => {
  await start({ area: three(), linked: [FAR_HELPER] });
  await press(mark());
  expect(row("working")?.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement?.closest(".hand-home")).not.toBeNull();
  expect(document.activeElement?.className).toBe("nucleus-tile");
});

const pressEscape = (on: Element | null | undefined) =>
  act(async () => {
    on?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("Escape closes All quarks and leaves home; home itself goes only to a window", async () => {
  await start({ quarks: 18 });
  await press(buttonIn(container, "All 18 quarks"));
  await pressEscape(buttonIn(sheet("All quarks"), "Quark 14"));
  expect(sheet("All quarks")).toBeNull();
  expect(home()).not.toBeNull();
  await pressEscape(container.querySelector(".hand-home .nucleus-tile"));
  expect(home()).not.toBeNull();
});

test("with a window open, Escape at home goes back to it", async () => {
  await start({ area: three() });
  await press(mark());
  await pressEscape(container.querySelector(".hand-home .nucleus-tile"));
  expect(home()).toBeNull();
});

/** Two decks of Quark 2's, and its own search. */
const DECKS: PaletteIndex = {
  quark: "q2",
  installation: "inst-q2",
  revision: "r",
  generation: 1,
  search: { view: "main", param: "find" },
  entries: ["Two zebras", "Zebra crossing"].map((title, at) => ({
    id: `deck${at}`,
    title,
    kind: "Deck",
    detail: "Skylark in 2027",
    target: { kind: "place", view: "main", params: {} },
  })),
};
const field = () => container.querySelector('input[aria-label="Search or ask Matter"]');
const found = () => [...container.querySelectorAll<HTMLElement>('.palette-list [role="option"]')];
const titleOf = (row: Element | null | undefined) =>
  row?.querySelector(".palette-title")?.textContent;
const key = (name: string) =>
  act(async () => {
    field()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  });
const chosen = () => titleOf(found().find((row) => row.getAttribute("aria-selected") === "true"));

test("what home's search finds says its quark, then its place, under its title, and nothing at its end", async () => {
  await start({ published: [DECKS] });
  expect(found()).toHaveLength(0);
  await typeInto(field(), "zeb");
  const [best] = found();
  expect(titleOf(best)).toBe("Zebra crossing");
  expect(best?.querySelector(".palette-title mark")?.textContent).toBe("Zeb");
  expect(best?.querySelector(".palette-under")?.textContent).toBe("Quark 2 · Skylark in 2027");
  expect(best?.querySelector(".palette-owner, .palette-more, .palette-shortcut")).toBeNull();
  // Best first, as a screen reader goes; the quark's own search and Matter last.
  expect(found().map(titleOf)).toEqual([
    "Zebra crossing",
    "Two zebras",
    "Search Quark 2 for “zeb”",
    "Ask Matter “zeb”",
  ]);
});

test("the best is at the foot of the list, so up goes on to the next one", async () => {
  await start({ published: [DECKS] });
  await typeInto(field(), "zeb");
  expect(chosen()).toBe("Zebra crossing");
  await key("ArrowUp");
  expect(chosen()).toBe("Two zebras");
  await key("ArrowDown");
  expect(chosen()).toBe("Zebra crossing");
});

test.each([
  [
    "a finger scrolling what home's search finds leaves the one Go opens",
    "touch",
    "Zebra crossing",
  ],
  ["a mouse over what home's search finds picks it", "mouse", "Two zebras"],
])("%s", async (_, pointerType, picked) => {
  await start({ published: [DECKS] });
  await typeInto(field(), "zeb");
  await act(async () => {
    found()[1]?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType }));
  });
  expect(chosen()).toBe(picked);
});

test("a result with more than one act has them at its end in the hand", async () => {
  await start();
  await typeInto(field(), "Quark 2");
  const row = found().find((each) => titleOf(each) === "Quark 2");
  await press(row?.querySelector<HTMLElement>(".palette-more"));
  expect(front()).toBeUndefined();
  expect(found().map(titleOf)).toEqual(["Open", "Open its settings"]);
  const back = buttonIn(container, "Back from Quark 2");
  // The field keeps its focus, or the bar would move Back from under the finger.
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  back?.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  await press(back);
  expect(chosen()).toBe("Quark 2");
});

test("a narrow window with a mouse keeps its search's rows and keys", async () => {
  await start({ published: [DECKS], coarse: false });
  await typeInto(field(), "zeb");
  expect(found()[0]?.querySelector(".palette-owner")?.textContent).toBe("Quark 2");
  expect(container.querySelector(".palette-under")).toBeNull();
  expect(found().map(titleOf)).not.toContain("Ask Matter “zeb”");
  await key("ArrowDown");
  expect(chosen()).toBe("Two zebras");
  // A computer's touch screen picks as it always did.
  await act(async () => {
    const touch = { bubbles: true, pointerType: "touch" };
    found()[0]?.dispatchEvent(new PointerEvent("pointermove", touch));
  });
  expect(chosen()).toBe("Zebra crossing");
});
test("home's field searches, its results over the page", async () => {
  await start();
  await typeInto(field(), "Quark 2");
  expect(found().map(titleOf)).toContain("Quark 2");
});

test("in the hand a keyboard's change of the page's height draws no window again", async () => {
  const drawn = vi.fn();
  function Counted() {
    drawn();
    return <View />;
  }
  const was = window.innerHeight;
  const height = (value: number) =>
    act(async () => {
      Object.defineProperty(window, "innerHeight", { configurable: true, value });
      window.dispatchEvent(new Event("resize"));
    });
  onTestFinished(() => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: was });
  });
  await height(800);
  await start({ area: three(), View: Counted });
  const box = () => container.querySelector<HTMLElement>(".floating-window:not([hidden])")?.style;
  expect(box()).toMatchObject({ inset: "0px", height: "" });
  drawn.mockClear();
  const commits = vi.fn();
  const watch = new MutationObserver(commits);
  watch.observe(container, { subtree: true, attributes: true, childList: true });
  await height(480);
  await height(800);
  watch.disconnect();
  expect(drawn).not.toHaveBeenCalled();
  expect(commits).not.toHaveBeenCalled();
});

test("a narrow window with a mouse still has its windows as tall as it is", async () => {
  await start({ area: three(), coarse: false });
  const box = container.querySelector<HTMLElement>(".floating-window:not([hidden])")?.style;
  expect(box?.height).toBe(`${window.innerHeight}px`);
});
