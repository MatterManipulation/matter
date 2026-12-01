// @vitest-environment jsdom
import { type Sidebar, SidebarLayout, useSidebar } from "@matter/ui";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { EMPTY_AREA } from "../src/renderer/window-area.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The window's width, as its layout measures it, and a way to change it. */
let width = 590;
const measured = new Set<() => void>();
const resize = (next: number) =>
  act(async () => {
    width = next;
    for (const heard of measured) heard();
  });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  width = 590;
  asked = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly elements = new Set<Element>();
      private readonly tell = () => {
        for (const target of this.elements) {
          const size = { inlineSize: width, blockSize: 640 };
          this.heard(
            [{ target, borderBoxSize: [size], contentRect: { width } } as never],
            this as never,
          );
        }
      };
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(element: Element) {
        this.elements.add(element);
        measured.add(this.tell);
        this.tell();
      }
      unobserve() {}
      disconnect() {
        measured.delete(this.tell);
      }
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** What the window's frame asked of the window area: a write of the person's choice. */
let asked: string[];
const actions: WindowActions = {
  change: () => void asked.push("change"),
  raise: () => {},
  focusEntered: () => {},
  minimize: () => {},
  toggleFocus: () => {},
  close: () => {},
  navigate: () => {},
  about: () => {},
  showOn: () => {},
  swap: { start() {}, move() {}, finish() {}, cancel() {}, keyDown() {} },
  showAsks: () => () => {},
};

/** A thread's window as Code draws it: its threads, the chat, and its files beside. */
let sides: Sidebar;
function FileAction() {
  const sidebar = useSidebar();
  sides = sidebar;
  return (
    <button type="button" onClick={sidebar.showEndPanel}>
      Open file
    </button>
  );
}

function ThreadWindow({
  collapsed,
  withPanel,
  compact,
}: {
  collapsed: boolean;
  withPanel: boolean;
  compact: boolean;
}) {
  const [putAway, setPutAway] = useState(collapsed);
  return (
    <WindowContents.Provider
      value={() => (
        <SidebarLayout
          sidebar={<nav aria-label="Threads">Threads</nav>}
          endPanel={withPanel ? <button type="button">Hidden files</button> : undefined}
          endPanelLabel="Files"
        >
          <button type="button">Message</button>
          <FileAction />
        </SidebarLayout>
      )}
    >
      <ShownWindow
        compact={compact}
        keys={{}}
        id="quark:code"
        title="Code"
        tabs={["quark:code"]}
        titles={{ "quark:code": { quark: "Code" } }}
        active
        inSight
        band={100}
        tiled={false}
        zoomed={false}
        hidden={false}
        flashing={false}
        geometry={{ x: 0, y: 0, width, height: 640 }}
        sidebarCollapsed={false}
        sidebarWidth={undefined}
        endPanelCollapsed={putAway}
        endPanelWidth={undefined}
        back={undefined}
        quark={undefined}
        actions={{
          ...actions,
          change: (next) => {
            const area = next({ ...EMPTY_AREA, endPanelCollapsed: putAway ? ["quark:code"] : [] });
            setPutAway(area.endPanelCollapsed.includes("quark:code"));
            asked.push("change");
          },
        }}
      />
    </WindowContents.Provider>
  );
}

const draw = (collapsed = false, withPanel = true, compact = false) =>
  act(async () =>
    root.render(<ThreadWindow collapsed={collapsed} withPanel={withPanel} compact={compact} />),
  );
const toggle = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const panel = () => container.querySelector<HTMLElement>('section[aria-label="Files"]');
const main = () => container.querySelector<HTMLElement>(".matter-sidebar-main");
const layout = () => container.querySelector<HTMLElement>(".matter-sidebar-layout");
const press = (label: string) => act(async () => toggle(label)?.click());
const showEndPanel = () => act(async () => sides.showEndPanel());

test.each([1200, 590])(
  "useSidebar shows a put-away panel at %i px, as its header does",
  async (room) => {
    width = room;
    await draw(true);
    expect(panel()?.hidden).toBe(true);
    await showEndPanel();
    expect(panel()?.hidden).toBe(false);
    expect(sides.endPanelCollapsed).toBe(false);
    expect(toggle("Hide right panel")).not.toBeNull();
    expect(asked).toEqual(room === 1200 ? ["change"] : []);
    await press("Hide right panel");
    expect(panel()?.hidden).toBe(true);
    await press("Show right panel");
    expect(panel()?.hidden).toBe(false);
  },
);

test.each([1200, 590])(
  "showing a panel already shown at %i px leaves its state and focus alone",
  async (room) => {
    width = room;
    await draw();
    if (room === 590) await press("Show right panel");
    const file = panel()?.querySelector("button");
    await act(async () => file?.focus());
    await showEndPanel();
    expect(panel()?.hidden).toBe(false);
    expect(sides.endPanelCollapsed).toBe(false);
    expect(document.activeElement).toBe(file);
    expect(asked).toEqual([]);
  },
);

test.each([1200, 590])(
  "showEndPanel keeps the header action's focus behavior at %i px",
  async (room) => {
    width = room;
    await draw(true);
    const message = [...container.querySelectorAll("button")].find(
      (each) => each.textContent === "Message",
    );
    await act(async () => message?.focus());
    await press("Show right panel");
    const focused = document.activeElement;
    expect(focused).toBe(room === 590 ? panel() : message);
    await press("Hide right panel");
    await act(async () => message?.focus());
    await showEndPanel();
    expect(panel()?.hidden).toBe(false);
    expect(document.activeElement).toBe(focused);
    if (room === 590) {
      await act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(panel()?.hidden).toBe(true);
      expect(document.activeElement).toBe(toggle("Show right panel"));
    }
  },
);

test("showEndPanel without an end panel leaves the window alone", async () => {
  await draw(true, false);
  const focused = document.activeElement;
  await showEndPanel();
  expect(panel()).toBeNull();
  expect(sides.endPanelCollapsed).toBe(true);
  expect(toggle("Show right panel")).toBeNull();
  expect(document.activeElement).toBe(focused);
  expect(asked).toEqual([]);
});

test("where the main area and the panel can't both fit, the main area shows and the panel waits behind its toggle", async () => {
  asked = [];
  await draw();
  expect(panel()?.hidden).toBe(true);
  expect(main()?.hasAttribute("inert")).toBe(false);
  expect(toggle("Show right panel")).not.toBeNull();
  // The sidebar has the room the panel isn't taking.
  expect(toggle("Hide sidebar")).not.toBeNull();
  expect(asked).toEqual([]);
});

test("the toggle opens the panel over the main area, giving it the focus, and shuts it; Escape and a click beside it put it away", async () => {
  asked = [];
  await draw();
  await press("Show right panel");
  expect(panel()?.hidden).toBe(false);
  expect(layout()?.hasAttribute("data-end-overlay")).toBe(true);
  expect(main()?.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(panel());
  // It cuts the main area where it lies, so a web page there stays under it.
  const end = layout()?.style.getPropertyValue("--matter-end-panel-width");
  expect(main()?.style.clipPath).toBe(`inset(0px ${end} 0px 0px)`);
  await press("Hide right panel");
  expect(panel()?.hidden).toBe(true);
  expect(main()?.hasAttribute("inert")).toBe(false);
  // Escape in it puts it away, the focus back on the toggle that opens it.
  await press("Show right panel");
  await act(async () => {
    panel()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(panel()?.hidden).toBe(true);
  expect(document.activeElement).toBe(toggle("Show right panel"));
  // A click beside it, on the main area it covers, too.
  await press("Show right panel");
  await act(async () => main()?.click());
  expect(panel()?.hidden).toBe(true);
  expect(asked).toEqual([]);
});

test("wide, narrow and wide again keep the person's choice, and a narrow window starts shut again", async () => {
  asked = [];
  width = 1200;
  await draw();
  expect(panel()?.hidden).toBe(false);
  expect(layout()?.hasAttribute("data-end-overlay")).toBe(false);
  await resize(590);
  expect(panel()?.hidden).toBe(true);
  await press("Show right panel");
  await resize(1200);
  expect(panel()?.hidden).toBe(false);
  expect(toggle("Hide right panel")).not.toBeNull();
  await resize(590);
  expect(panel()?.hidden).toBe(true);
  expect(asked).toEqual([]);
});

test("as a compact page turns, the panel the person closed stays closed and the one they opened stays open, and the list is none of it", async () => {
  const UPRIGHT = 360;
  const SIDE = 800;
  const shown = () => panel()?.hidden === false;
  const turn = async (to: number) => {
    await resize(to);
    return shown();
  };
  const pressEscape = () =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  width = UPRIGHT;
  await draw(false, true, true);
  // Neither opened nor closed yet: as it starts, each way up.
  expect([shown(), await turn(SIDE), await turn(UPRIGHT)]).toEqual([false, true, false]);
  expect(asked).toEqual([]);
  await showEndPanel();
  expect([shown(), await turn(SIDE), await turn(UPRIGHT)]).toEqual([true, true, true]);
  // Closed upright, as Back closes it.
  await pressEscape();
  expect([shown(), await turn(SIDE), await turn(UPRIGHT)]).toEqual([false, false, false]);
  // Opened again upright, over a choice to keep it closed.
  await showEndPanel();
  expect([shown(), await turn(SIDE), await turn(UPRIGHT)]).toEqual([true, true, true]);
  await pressEscape();
  // Opened and closed on its side.
  await turn(SIDE);
  await showEndPanel();
  expect([shown(), await turn(UPRIGHT), await turn(SIDE)]).toEqual([true, true, true]);
  await act(async () => document.querySelector<HTMLElement>(".window-pill-title")?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((each) => each.textContent?.includes("Hide right panel"))
      ?.click(),
  );
  expect([shown(), await turn(UPRIGHT), await turn(SIDE)]).toEqual([false, false, false]);
  // A list put away by a pick is no choice: on its side it is beside the page as before.
  await turn(UPRIGHT);
  const wrote = asked.length;
  await press("Show sidebar");
  await pressEscape();
  expect(asked).toHaveLength(wrote);
  await turn(SIDE);
  expect(toggle("Hide sidebar")).not.toBeNull();
});

test("a panel open beside the page that becomes a shut drawer gives the focus to the page", async () => {
  width = 1200;
  await draw();
  await act(async () => panel()?.querySelector("button")?.focus());
  await resize(590);
  expect(panel()?.hidden).toBe(true);
  expect(document.activeElement?.textContent).toBe("Message");
});

test("with the sidebar's drawer and the panel's both open, neither covers the other or its toggle", async () => {
  width = 360;
  await draw();
  await press("Show sidebar");
  await press("Show right panel");
  const style = layout()?.style;
  const sidebar = Number.parseFloat(style?.getPropertyValue("--matter-sidebar-width") ?? "");
  const end = Number.parseFloat(style?.getPropertyValue("--matter-end-panel-width") ?? "");
  expect(panel()?.hidden).toBe(false);
  expect(container.querySelector("nav")?.closest("[inert]")).toBeNull();
  expect(sidebar + end).toBeLessThanOrEqual(360);
  // The header holds both toggles, outside what either drawer lies over.
  expect(toggle("Hide sidebar")?.closest(".matter-sidebar-layout")).toBeNull();
  expect(toggle("Hide right panel")?.closest(".matter-sidebar-layout")).toBeNull();
});
