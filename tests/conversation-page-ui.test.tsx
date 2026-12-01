// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { PAGES_PARTITION, type PageTheme } from "../src/sdk/pages.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { PAGE_HEIGHT_FIT } from "../src/ui/conversation/page-fit.ts";
import { tabStops } from "../src/ui/tab-stops.ts";
import {
  conversationHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  document.documentElement.style.setProperty("--matter-text", "#c0caf5");
  document.documentElement.style.setProperty("--matter-accent", "#7aa2f7");
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    attach: async () => ({ ok: false, name: "", message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    schedules: noSchedules,
    ...noBranching,
    act: async () => ({ ok: true }),
    conversation: noConversation,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  // jsdom has no top layer: a dialog shown modally is open and lifted, as the browser shows it.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    lifted.add(this);
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    lifted.delete(this);
  };
});
/** The dialogs shown modally: over all of Matter's page. */
const lifted = new Set<HTMLDialogElement>();
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
});

const ignore = () => {};
const agent = { id: "claude", name: "Claude" };
const asked: AgentEntry = {
  kind: "message",
  id: "m",
  at: 1,
  from: { kind: "person" },
  text: "Chart the sales",
  delivery: { state: "accepted", turn: "t" },
};
const chart = (height: number): AgentEntry => ({
  kind: "page",
  id: "p",
  at: 2,
  turn: "t",
  title: "Sales by month",
  html: "<p>Chart</p>",
  height,
  agent,
});

/** Main's pages as the test plays them: each page served under a URL of its
 * own, the URLs let go, and the heights it reports. */
function pagesHost() {
  const served: { url: string; html: string; theme: PageTheme }[] = [];
  const dropped: string[] = [];
  const listeners = new Set<(url: string, height: number) => void>();
  const wheelers = new Set<(url: string) => void>();
  const escapers = new Set<(url: string) => void>();
  const pages: NonNullable<ConversationHost["pages"]> = {
    show: async (html, theme) => {
      const url = `matter-page://${String(served.length).padStart(32, "0")}/`;
      served.push({ url, html, theme });
      return url;
    },
    drop: (url) => void dropped.push(url),
    heights: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    wheels: (listener) => {
      wheelers.add(listener);
      return () => wheelers.delete(listener);
    },
    escapes: (listener) => {
      escapers.add(listener);
      return () => escapers.delete(listener);
    },
    look: "instrument-sans rounded",
  };
  const laidOut = (url: string, height: number) =>
    act(async () => {
      for (const listener of listeners) listener(url, height);
    });
  const wheeled = (url: string) =>
    act(async () => {
      for (const listener of wheelers) listener(url);
    });
  const escaped = (url: string) =>
    act(async () => {
      for (const listener of escapers) listener(url);
    });
  return { host: conversationHost({ pages }), served, dropped, laidOut, wheeled, escaped };
}

async function show(entries: AgentEntry[], host: ConversationHost | null) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={host}>
        <AgentConversationView
          label="Conversation"
          transcript={{
            entries,
            name: "Claude",
            onOpenLink: ignore,
            onOpenAttachment: ignore,
            owner: { kind: "matter" },
          }}
          composer={{
            conversation: "c",
            draft: EMPTY_DRAFT,
            onDraftChange: ignore,
            onSend: async () => {},
            running: false,
            onStop: async () => {},
            availability: { kind: "ready" },
          }}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}

const figure = () => container.querySelector('figure[aria-label="Sales by month"]');
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
/** The frame a page draws in, and the height its place in the conversation gives it. */
const frameIn = (place: Element | null | undefined) => {
  const frame = place?.querySelector("webview");
  let sized = frame?.parentElement;
  while (sized && !sized.style.height) sized = sized.parentElement;
  return { frame, height: sized?.style.height };
};
/** What the frame's guest fires, as Electron's `<webview>` fires it. */
const guest = (frame: Element | null | undefined, type: string, detail: object) =>
  act(async () => {
    frame?.dispatchEvent(Object.assign(new Event(type), detail));
  });
/** Each frame's zoom, as its `<webview>` was last set to. */
const zooms = new WeakMap<Element, number>();
/** The frame's document loaded: its `<webview>` takes a zoom from then on, as Electron's does. */
const load = (frame: Element | null | undefined) => {
  if (frame) Object.assign(frame, { setZoomFactor: (factor: number) => zooms.set(frame, factor) });
  return guest(frame, "did-finish-load", {});
};
/** The opened page, over all of Matter's page. */
const opened = () => [...lifted].find((dialog) => dialog.open);
const named = (name: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const press = (control: HTMLElement | null) => act(async () => control?.click());
const pressEscape = () =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("a page draws in a frame of the pages' own session, with nothing of Matter's in it, in the theme", async () => {
  const { host, served } = pagesHost();
  await show([asked, chart(240)], host);
  const { frame } = frameIn(figure());
  expect(served).toEqual([
    {
      url: frame?.getAttribute("src"),
      html: "<p>Chart</p>",
      theme: expect.objectContaining({ "--matter-text": "#c0caf5", "--matter-accent": "#7aa2f7" }),
    },
  ]);
  expect(frame?.getAttribute("partition")).toBe(PAGES_PARTITION);
  // No way out of it: no bridge, no Node, no popups, no preferences of its own.
  for (const attribute of ["preload", "nodeintegration", "allowpopups", "webpreferences"])
    expect(frame?.hasAttribute(attribute)).toBe(false);
});

test("a change of the person's font or corners, as main has saved it, serves the page anew, as a theme's does", async () => {
  const { host, served, dropped } = pagesHost();
  await show([asked, chart(240)], host);
  const pages = host.pages as NonNullable<ConversationHost["pages"]>;
  await show([asked, chart(240)], { ...host, pages: { ...pages } });
  // A host drawn again with the same look serves nothing anew.
  expect(served).toHaveLength(1);
  await show([asked, chart(240)], { ...host, pages: { ...pages, look: "ibm-plex-mono rounded" } });
  expect(served).toHaveLength(2);
  await show([asked, chart(240)], { ...host, pages: { ...pages, look: "ibm-plex-mono square" } });
  expect(served).toHaveLength(3);
  expect(dropped).toEqual([served[0]?.url, served[1]?.url]);
});

test("a page is as tall as it was, then as tall as it lays out, whole, with a pixel to spare", async () => {
  const { host, served, laidOut } = pagesHost();
  await show([asked, chart(240)], host);
  expect(frameIn(figure()).height).toBe("241px");
  await laidOut(served[0]?.url ?? "", 380);
  expect(frameIn(figure()).height).toBe("381px");
  // Another page's height is that page's.
  await laidOut("matter-page://ffffffffffffffffffffffffffffffff/", 90);
  expect(frameIn(figure()).height).toBe("381px");
  // A long page stands whole in the reply, with nothing to scroll inside.
  await laidOut(served[0]?.url ?? "", 5_000);
  expect(frameIn(figure()).height).toBe("5001px");
  // Only one whose height follows its frame's stops, at the cap.
  await laidOut(served[0]?.url ?? "", 90_000);
  expect(frameIn(figure()).height).toBe(`${PAGE_HEIGHT_FIT + 1}px`);
});

test("a page whose height flips with its frame's stops being fitted, at the larger height", async () => {
  const { host, served, laidOut } = pagesHost();
  await show([asked, chart(240)], host);
  const url = served[0]?.url ?? "";
  await laidOut(url, 380);
  await laidOut(url, 240);
  expect(frameIn(figure()).height).toBe("381px");
  await laidOut(url, 240);
  await laidOut(url, 500);
  expect(frameIn(figure()).height).toBe("381px");
});

test("the page stands alone in the reply, named by its title, with one control the keyboard reaches once it has loaded", async () => {
  const { host } = pagesHost();
  await show([asked, chart(240)], host);
  const place = figure();
  const { frame } = frameIn(place);
  // No bar and no title over it: the page alone, its name what it is called.
  expect(place?.textContent).toBe("");
  expect(frame?.getAttribute("title")).toBe("Sales by month");
  expect(named("Open full size")).toBeNull();
  await load(frame);
  const open = named("Open full size");
  // Tab's one stop in the reply's page is its control: nothing else of the frame.
  expect(tabStops(place as HTMLElement)).toEqual([open]);
  expect(open?.getAttribute("aria-haspopup")).toBe("dialog");
  // In the reply a frame in a figure, no dialog; opened, a dialog named by the page.
  const frameOf = place?.querySelector("dialog");
  expect(frameOf?.getAttribute("role")).toBe("none");
  expect(frameOf?.hasAttribute("aria-label")).toBe(false);
  await press(open);
  expect(frameOf?.hasAttribute("role")).toBe(false);
  expect(frameOf?.getAttribute("aria-label")).toBe("Sales by month");
});

test("something of Matter's that asks for the person while a page is opened puts the page back, and the person goes to it", async () => {
  const { host } = pagesHost();
  await show([asked, chart(240)], host);
  const { frame } = frameIn(figure());
  await load(frame);
  // A card of Matter's, marked to stand over the windows.
  await press(named("Open full size"));
  const card = Object.assign(document.createElement("section"), {
    innerHTML: '<button type="button">Open</button>',
  });
  card.setAttribute("data-matter-overlay", "");
  await act(async () => document.body.append(card));
  expect(opened()).toBeUndefined();
  expect(frameIn(figure()).frame).toBe(frame);
  expect(document.activeElement).toBe(card.querySelector("button"));
  card.remove();
  // A dialog of Matter's, its scrim drawn in a window, its safe answer marked.
  await press(named("Open full size"));
  const scrim = Object.assign(document.createElement("div"), {
    className: "matter-modal-backdrop",
    innerHTML:
      '<button type="button">Delete</button><button type="button" data-modal-initial-focus>Keep</button>',
  });
  await act(async () => container.append(scrim));
  expect(opened()).toBeUndefined();
  expect(document.activeElement?.textContent).toBe("Keep");
  scrim.remove();
  // Anything else drawn meanwhile leaves it opened.
  await press(named("Open full size"));
  await act(async () => document.body.append(document.createElement("div")));
  expect(opened()).toBeDefined();
});

test("Open full size lifts the same frame over Matter's page, its close focused, and Escape puts it back as the person left it", async () => {
  const { host, served, dropped } = pagesHost();
  await show([asked, chart(240)], host);
  const { frame } = frameIn(figure());
  await load(frame);
  await press(named("Open full size"));
  const dialog = opened();
  expect(dialog?.getAttribute("aria-label")).toBe("Sales by month");
  // The very frame, never one loaded again.
  expect(dialog?.querySelector("webview")).toBe(frame);
  expect(document.querySelectorAll("webview")).toHaveLength(1);
  expect(document.activeElement).toBe(named("Close"));
  expect(dialog?.textContent).toContain("Sales by month");
  await pressEscape();
  expect(opened()).toBeUndefined();
  expect(frameIn(figure()).frame).toBe(frame);
  expect(document.activeElement).toBe(named("Open full size"));
  expect(served).toHaveLength(1);
  expect(dropped).toEqual([]);
});

test("Escape pressed in the opened page puts it back, and in a page in the reply, or another page, does nothing", async () => {
  const { host, served, escaped } = pagesHost();
  await show([asked, chart(240)], host);
  const url = served[0]?.url ?? "";
  await load(frameIn(figure()).frame);
  await escaped(url);
  expect(figure()).not.toBeNull();
  await press(named("Open full size"));
  await escaped("matter-page://ffffffffffffffffffffffffffffffff/");
  expect(opened()).toBeDefined();
  await escaped(url);
  expect(opened()).toBeUndefined();
});

test("the close and a press on the dim around the page both put it back", async () => {
  const { host } = pagesHost();
  await show([asked, chart(240)], host);
  await load(frameIn(figure()).frame);
  await press(named("Open full size"));
  await press(named("Close"));
  expect(opened()).toBeUndefined();
  await press(named("Open full size"));
  await press(named("Close the page"));
  expect(opened()).toBeUndefined();
  expect(document.activeElement).toBe(named("Open full size"));
});

test("opened, the page zooms from 50% to 200% a quarter at a time, the percentage goes back to 100%, and the reply shows it at 100%", async () => {
  const { host } = pagesHost();
  await show([asked, chart(240)], host);
  const { frame } = frameIn(figure());
  await load(frame);
  expect(zooms.get(frame as Element)).toBe(1);
  await press(named("Open full size"));
  const percent = () => opened()?.querySelector(".conversation-page-zoom")?.textContent;
  expect(percent()).toBe("100%");
  for (const step of ["125%", "150%", "175%", "200%"]) {
    await press(named("Zoom in"));
    expect(percent()).toBe(step);
  }
  expect(named("Zoom in")?.disabled).toBe(true);
  expect(zooms.get(frame as Element)).toBe(2);
  await press(named("200%, actual size"));
  expect(percent()).toBe("100%");
  for (const step of ["75%", "50%"]) {
    await press(named("Zoom out"));
    expect(percent()).toBe(step);
  }
  expect(named("Zoom out")?.disabled).toBe(true);
  expect(zooms.get(frame as Element)).toBe(0.5);
  await pressEscape();
  expect(zooms.get(frame as Element)).toBe(1);
  // Opened again, it starts at 100%.
  await press(named("Open full size"));
  expect(percent()).toBe("100%");
});

test("a height the page lays out to while it is opened is the one it takes back in the reply", async () => {
  const { host, served, laidOut } = pagesHost();
  await show([asked, chart(240)], host);
  await load(frameIn(figure()).frame);
  await press(named("Open full size"));
  await laidOut(served[0]?.url ?? "", 420);
  // Its place keeps the reply still meanwhile.
  expect(frameIn(figure()).height).toBe("241px");
  await pressEscape();
  expect(frameIn(figure()).height).toBe("421px");
});

test("with motion welcome, an opened page fades before it goes back to the reply, and only once", async () => {
  vi.useFakeTimers();
  window.matchMedia = (() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  try {
    const { host } = pagesHost();
    await show([asked, chart(240)], host);
    await load(frameIn(figure()).frame);
    await press(named("Open full size"));
    const dialog = opened();
    await pressEscape();
    expect(dialog?.hasAttribute("data-closing")).toBe(true);
    expect(opened()).toBe(dialog);
    await pressEscape();
    await act(async () => vi.advanceTimersByTime(120));
    expect(opened()).toBeUndefined();
    expect(document.activeElement).toBe(named("Open full size"));
  } finally {
    vi.useRealTimers();
    delete (window as { matchMedia?: unknown }).matchMedia;
  }
});

test("a wheel over a page holds the view as new words come, whichever way it went; Scroll to end and scrolling to the end follow again", async () => {
  const { host, served, wheeled } = pagesHost();
  let entries = [asked, chart(240)];
  await show(entries, host);
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No conversation");
  let height = 10_000;
  let top = 9_500;
  const end = () => height - 500;
  Object.defineProperty(log, "clientHeight", { value: 500, configurable: true });
  Object.defineProperty(log, "scrollHeight", { get: () => height, configurable: true });
  Object.defineProperty(log, "scrollTop", {
    get: () => top,
    set: (at: number) => {
      top = Math.min(at, end());
    },
    configurable: true,
  });
  const moved = (at: number) =>
    act(async () => {
      top = at;
      log.dispatchEvent(new Event("scroll"));
    });
  /** New words come, with the conversation 100 px taller: where the view ends up. */
  const words = async () => {
    height += 100;
    entries = [
      ...entries,
      { kind: "reply", id: `r${height}`, at: 3, turn: "t", text: "And more.", agent },
    ];
    await show(entries, host);
    return top;
  };
  const url = served[0]?.url ?? "";
  await moved(end());

  // Another page's wheel says nothing of this view.
  await wheeled("matter-page://another/");
  expect(await words()).toBe(end());

  // Its own holds it, though nothing but the page may have scrolled.
  await wheeled(url);
  const reading = top;
  expect(await words()).toBe(reading);
  expect(button("Scroll to end")).toBeDefined();

  // Scroll to end goes to the end and follows what comes next.
  await act(async () => button("Scroll to end")?.click());
  expect(top).toBe(end());
  expect(button("Scroll to end")).toBeUndefined();
  expect(await words()).toBe(end());
  expect(button("Scroll to end")).toBeUndefined();

  // So does scrolling to the end.
  await wheeled(url);
  await words();
  expect(button("Scroll to end")).toBeDefined();
  await moved(end());
  expect(button("Scroll to end")).toBeUndefined();
  expect(await words()).toBe(end());

  // Opened, the conversation is under the dim, and a wheel there isn't over it.
  await load(frameIn(figure()).frame);
  await press(named("Open full size"));
  await wheeled(url);
  await press(named("Close"));
  expect(await words()).toBe(end());
  expect(button("Scroll to end")).toBeUndefined();
});

test("a wheel over a page holds the view in a conversation with nothing to scroll yet", async () => {
  const { host, served, wheeled } = pagesHost();
  let entries = [asked, chart(240)];
  await show(entries, host);
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No conversation");
  let height = 400;
  let top = 0;
  Object.defineProperty(log, "clientHeight", { value: 500, configurable: true });
  Object.defineProperty(log, "scrollHeight", { get: () => height, configurable: true });
  Object.defineProperty(log, "scrollTop", {
    get: () => top,
    set: (at: number) => {
      top = Math.min(at, Math.max(0, height - 500));
    },
    configurable: true,
  });
  await wheeled(served[0]?.url ?? "");
  height = 900;
  entries = [...entries, { kind: "reply", id: "r1", at: 3, turn: "t", text: "And more.", agent }];
  await show(entries, host);
  expect(top).toBe(0);
  expect(button("Scroll to end")).toBeDefined();
  await act(async () => button("Scroll to end")?.click());
  expect(top).toBe(400);
});

test("a wheel over a page that scrolled nothing else keeps the oldest rows drawn as new ones come", async () => {
  const { host, served, wheeled } = pagesHost();
  const exchange = (index: number): AgentEntry[] => [
    {
      ...asked,
      id: `m${index}`,
      text: `Asked ${index}`,
      delivery: { state: "accepted", turn: `t${index}` },
    },
    { kind: "reply", id: `r${index}`, at: 3, turn: `t${index}`, text: `Line ${index}.`, agent },
    { kind: "turn", id: `t${index}`, at: 3, outcome: "completed" },
  ];
  const exchanges = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => exchange(from + index)).flat();
  const before = [...exchanges(0, 80), chart(240)];
  await show(before, host);
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No conversation");
  Object.defineProperty(log, "clientHeight", { value: 500, configurable: true });
  Object.defineProperty(log, "scrollHeight", { value: 10_000, configurable: true });
  Object.defineProperty(log, "scrollTop", { value: 9_500, writable: true, configurable: true });
  const oldest = () =>
    Math.min(
      ...[...(container.textContent ?? "").matchAll(/Asked (\d+)/g)].map(([, at]) => Number(at)),
    );
  const drawn = oldest();
  await wheeled(served[0]?.url ?? "");
  await show([...before, ...exchanges(80, 100)], host);
  expect(oldest()).toBe(drawn);
});

test("a page that doesn't load, or whose process stops, says so where it stood and draws again on Try again", async () => {
  const { host, served, dropped, laidOut } = pagesHost();
  await show([asked, chart(240)], host);
  const first = served[0]?.url;
  const { frame } = frameIn(figure());
  await laidOut(first ?? "", 310);
  // A navigation the page tried, which its guard stopped, isn't its own failure.
  await guest(frame, "did-fail-load", { isMainFrame: true, validatedURL: "https://example.com/" });
  expect(button("Try again")).toBeUndefined();
  await guest(frame, "did-fail-load", { isMainFrame: true, validatedURL: first });
  expect(frameIn(figure()).frame).toBeNull();
  expect(figure()?.textContent).toContain("This page didn't load.");
  await act(async () => button("Try again")?.click());
  const again = frameIn(figure()).frame;
  expect(again?.getAttribute("src")).toBe(served[1]?.url);
  // Drawn anew at the height it stood at: nothing around it moves.
  expect(frameIn(figure()).height).toBe("311px");
  expect(dropped).toEqual([first]);
  // One that stops while it is opened says so back in the reply.
  await load(again);
  await press(named("Open full size"));
  await guest(again, "render-process-gone", { details: { reason: "crashed" } });
  expect(opened()).toBeUndefined();
  expect(figure()?.textContent).toContain("This page stopped.");
  expect(frameIn(figure()).frame).toBeNull();
  await act(async () => button("Try again")?.click());
  expect(frameIn(figure()).frame?.getAttribute("src")).toBe(served[2]?.url);
});

test("a page's URL goes once the page leaves the conversation", async () => {
  const { host, served, dropped } = pagesHost();
  await show([asked, chart(240)], host);
  await show([asked], host);
  expect(dropped).toEqual([served[0]?.url]);
});

test("without Matter's page to serve it, a page shows only its name", async () => {
  await show([asked, chart(240)], null);
  expect(figure()?.textContent).toBe("Sales by month");
  expect(frameIn(figure()).frame).toBeNull();
  expect(named("Open full size")).toBeNull();
});

test.each([false, true])(
  "away from the computer, a page says where it shows and a path an answer names is no link (away: %s)",
  async (away) => {
    const { host } = pagesHost();
    const answer: AgentEntry = {
      kind: "reply",
      id: "r",
      at: 3,
      turn: "t",
      text: "See `src/a.ts`.",
    };
    await show(
      [asked, chart(240), answer],
      away
        ? conversationHost({
            away: { pages: "Web pages show only in Matter's window on the computer." },
          })
        : host,
    );
    expect(figure()?.textContent).toBe(
      away ? "Web pages show only in Matter's window on the computer." : "",
    );
    expect(frameIn(figure()).frame === null).toBe(away);
    expect(container.querySelector("button.conversation-path") === null).toBe(away);
    expect(container.textContent).toContain("src/a.ts");
  },
);
