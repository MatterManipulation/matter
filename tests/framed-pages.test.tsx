// @vitest-environment jsdom

import { act } from "react";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { framedPages } from "../src/renderer/framed-pages.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { FRAME_SILENT_MS, FrameWheel, PageView } from "../src/ui/conversation/PageView.tsx";
import { conversationHost } from "./bridge-fixture.ts";
import { container, root, rootPerTest } from "./page-root.ts";

rootPerTest();
beforeEach(() => {
  document.documentElement.style.setProperty("--matter-text", "#c0caf5");
});

const DOCUMENTS = "https://mcp-apps.localhost/computers/studio";
const LOOK = { font: "instrument-sans", shape: "square" } as const;
const chart: Extract<AgentEntry, { kind: "page" }> = {
  kind: "page",
  id: "p",
  at: 2,
  turn: "t",
  title: "Sales by month",
  html: "<p>Chart</p>",
  height: 240,
  agent: { id: "claude", name: "Claude" },
};

/** A paired device's side of the pages agents show, the computer's answers played by the test. */
function device() {
  const shown: { html: string; theme: Record<string, string> }[] = [];
  const closed: string[] = [];
  const apps = {
    show: async (page: { html: string; theme: Record<string, string> }) => {
      shown.push(page);
      return { ok: true as const, value: String(shown.length).padStart(32, "0") };
    },
    close: async (token: string) => void closed.push(token),
  } as unknown as AgentBridge["apps"];
  const host = conversationHost({ pages: framedPages(apps, DOCUMENTS, LOOK) });
  const wheeled = vi.fn();
  const draw = (away = false) =>
    act(async () =>
      root.render(
        <ComputerAwayContext value={away}>
          <ConversationHostContext.Provider value={host}>
            <FrameWheel.Provider value={wheeled}>
              <PageView page={chart} />
            </FrameWheel.Provider>
          </ConversationHostContext.Provider>
        </ComputerAwayContext>,
      ),
    );
  return { shown, closed, draw, wheeled };
}

const frame = () => container.querySelector("iframe");
const height = () => container.querySelector<HTMLElement>(".conversation-page-place")?.style.height;
const open = () => container.querySelector('button[aria-label="Open full size"]');
/** What a frame's page posts to Matter's. */
const posts = (source: Window | null | undefined, matterPage: unknown) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { matterPage }, source: source ?? null }),
    );
  });

test("on a device a page draws in a sandboxed frame with no origin of Matter's, as tall as it says", async () => {
  const { shown, draw } = device();
  await draw();
  expect(shown).toEqual([
    {
      html: "<p>Chart</p>",
      theme: expect.objectContaining({ "--matter-text": "#c0caf5" }),
      look: LOOK,
    },
  ]);
  expect(container.querySelector("webview")).toBeNull();
  expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame()?.getAttribute("src")).toBe(`${DOCUMENTS}/${"1".padStart(32, "0")}`);
  expect(open()).toBeNull();
  await posts(frame()?.contentWindow, { kind: "height", height: 612 });
  expect(height()).toBe("613px");
  expect(open()).not.toBeNull();
});

test("only the page's own frame speaks for it, and only in words Matter knows", async () => {
  const { draw, wheeled } = device();
  await draw();
  await posts(window, { kind: "height", height: 900 });
  for (const word of [
    { kind: "height", height: "9" },
    { kind: "height", height: -4 },
    "height",
    null,
  ])
    await posts(frame()?.contentWindow, word);
  expect(height()).toBe("241px");
  await posts(frame()?.contentWindow, { kind: "wheel" });
  expect(wheeled).toHaveBeenCalledTimes(1);
});

test("a frame that loads and says nothing didn't load the page, and Try again serves it anew", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { closed, draw } = device();
  await draw();
  await act(async () => frame()?.dispatchEvent(new Event("load")));
  expect(frame()).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(FRAME_SILENT_MS));
  expect(container.textContent).toContain("This page didn't load.");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((each) => each.textContent === "Try again")
      ?.click(),
  );
  expect(frame()?.getAttribute("src")).toBe(`${DOCUMENTS}/${"2".padStart(32, "0")}`);
  expect(closed).toEqual(["1".padStart(32, "0")]);
  // One that spoke stays, however long after.
  await posts(frame()?.contentWindow, { kind: "height", height: 300 });
  await act(async () => frame()?.dispatchEvent(new Event("load")));
  await act(async () => vi.advanceTimersByTime(FRAME_SILENT_MS));
  expect(frame()).not.toBeNull();
});

test("a page waits for its computer while it is away, shows as it is back, and stays when it leaves again", async () => {
  const { shown, draw } = device();
  await draw(true);
  expect(shown).toEqual([]);
  expect(container.textContent).toContain("is back");
  await draw(false);
  const drawn = frame();
  expect(shown).toHaveLength(1);
  await posts(drawn?.contentWindow, { kind: "height", height: 300 });
  await draw(true);
  expect(frame()).toBe(drawn);
  expect(open()).not.toBeNull();
  await draw(false);
  expect(shown).toHaveLength(1);
});

test("a page whose computer goes away before its frame loads shows by itself once that is back", async () => {
  const { shown, closed, draw } = device();
  await draw();
  await draw(true);
  expect(frame()).toBeNull();
  expect(container.textContent).toContain("is back");
  await draw(false);
  expect(shown).toHaveLength(2);
  expect(closed).toEqual(["1".padStart(32, "0")]);
  expect(frame()?.getAttribute("src")).toBe(`${DOCUMENTS}/${"2".padStart(32, "0")}`);
});
