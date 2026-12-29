// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { PAGES_PARTITION, type PageTheme } from "../src/sdk/pages.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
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
    wheels: () => () => {},
    escapes: () => () => {},
    look: "instrument-sans rounded",
  };
  const laidOut = (url: string, height: number) =>
    act(async () => {
      for (const listener of listeners) listener(url, height);
    });
  return { host: conversationHost({ pages }), served, dropped, laidOut };
}

async function show(entries: AgentEntry[], host: ConversationHost) {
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
/** The frame's document loaded: its `<webview>` takes a zoom from then on, as Electron's does. */
const load = (frame: Element | null | undefined) => {
  if (frame) Object.assign(frame, { setZoomFactor: () => {} });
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

test("a page starts as its box comes near the view, and stays when it leaves", async () => {
  const watching = new Set<IntersectionObserverCallback>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly tell: IntersectionObserverCallback) {}
      observe() {
        watching.add(this.tell);
      }
      disconnect() {
        watching.delete(this.tell);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const near = (isIntersecting: boolean) =>
    act(async () => {
      for (const tell of watching)
        tell([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
  const { host, served, dropped } = pagesHost();
  await show([asked, chart(240)], host);
  await near(false);
  expect(served).toEqual([]);
  expect(figure()?.querySelector('[role="status"]')).toBeNull();
  await near(true);
  const { frame } = frameIn(figure());
  expect(frame?.getAttribute("src")).toBe(served[0]?.url);
  await near(false);
  expect(frameIn(figure()).frame).toBe(frame);
  expect(dropped).toEqual([]);
});
