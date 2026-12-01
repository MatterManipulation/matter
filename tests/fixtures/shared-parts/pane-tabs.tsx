// The real frame and pane geometry, with no backend or quark process.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { headerInsets } from "../../../src/renderer/title-row.ts";
import { useTitleRow } from "../../../src/renderer/use-title-row.ts";
import { WindowFrame } from "../../../src/renderer/WindowFrame.tsx";
import {
  closed,
  raised,
  started,
  type WindowArea,
  type WindowId,
} from "../../../src/renderer/window-area.ts";
import type { WindowLayout } from "../../../src/renderer/window-layout.ts";
import { titleText } from "../../../src/renderer/window-places.ts";
import { windowView } from "../../../src/renderer/window-view.ts";
import { MARK_SIZE } from "../../../src/sdk/appearance.ts";
import { quarkWindow } from "../../window-fixture.ts";
import { surface } from "./drawn.ts";

const noop = () => {};
const longTitle =
  "Review the riverside field guide, the Meadow loop and every remaining change before sharing the finished edition";
let host: HTMLElement | undefined;
let root: Root | undefined;
let current: WindowArea;
let received: Promise<boolean>;

export function clearPaneTabs() {
  root?.unmount();
  host?.remove();
}

export async function drawPaneTabs(layout: WindowLayout, count: number) {
  clearPaneTabs();
  const windows = Array.from({ length: count + 2 }, (_, i) => quarkWindow(`pane-${i}`));
  const initial = started(windows);
  const titleOf = (id: WindowId) => ({
    quark: "Atlas",
    place: id === initial.active ? longTitle : id,
    icon: { kind: "matter", window: "marketplace" } as const,
  });
  function Pane() {
    const row = useTitleRow({
      width: innerWidth,
      bridge: {
        platform: "darwin",
        inApp: true,
        windowState: { fullScreen: false },
        onWindowState: () => noop,
      },
      inRow: true,
      size: MARK_SIZE.max,
      compact: false,
    });
    const viewOf = (area: WindowArea) =>
      windowView({
        area,
        open: area.open,
        minimized: [],
        layout,
        viewport: { width: innerWidth, height: innerHeight },
        compact: false,
        row: row.bare,
        workspaceShows: true,
        sizeOf: () => [600, 400],
        describe: (id) => ({ title: id, quark: "atlas", view: null, params: null }),
      });
    const [area, change] = useState(() => {
      const tabs = viewOf(initial).frames.find((frame) => frame.id === initial.active)?.tile?.tabs;
      if (!tabs) throw Error("No initial pane");
      // Three columns uses two panes at the native minimum. Keep exactly
      // the requested number of tabs in the last pane in either case.
      const area = started(windows.slice(tabs.length - count));
      if (count !== 2) return area;
      const first = viewOf(area).frames.find((frame) => frame.id === area.active)?.tile?.tabs[0];
      if (!first) throw Error("No first tab");
      return raised(area, first);
    });
    current = area;
    const view = viewOf(area);
    const frame = view.frames.find((f) => f.onScreen && f.id === area.active);
    if (!frame?.tile) throw Error("No tabbed pane");
    const id = frame.id;
    return (
      <WindowFrame
        compact={false}
        id={id}
        title={titleText(titleOf(id))}
        titleOf={titleOf}
        keys={{}}
        tabs={frame.tile.tabs}
        active
        inSight
        band={100}
        tiled
        zoomed={false}
        hidden={false}
        flashing={false}
        geometry={frame.rect}
        header={headerInsets(frame.rect, row.withFit(view.titleRow).ends)}
        sidebarCollapsed={false}
        sidebarWidth={undefined}
        endPanelCollapsed={false}
        endPanelWidth={undefined}
        onGeometry={noop}
        onFocus={noop}
        onFocusEnter={noop}
        onFocusTab={(next) => change((area) => raised(area, next))}
        onCloseTab={(next) => change((area) => closed(area, next, { shown: area.open }))}
        onClose={noop}
        onMinimize={noop}
        onZoom={noop}
        onSidebar={noop}
        onSidebarWidth={noop}
        onEndPanel={noop}
        onEndPanelWidth={noop}
        swap={{ start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop }}
        showAsks={() => noop}
      >
        <p>{titleText(titleOf(id))}</p>
      </WindowFrame>
    );
  }
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Pane />));
  await surface(() => host?.querySelector('[role="tablist"]') ?? null);
  return readPaneTabs();
}

const box = (element: Element) => {
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
const stripOf = () => {
  const strip = host?.querySelector<HTMLElement>('[role="tablist"]');
  if (!strip) throw Error("No tab strip");
  return strip;
};
export function readPaneTabs() {
  const strip = stripOf();
  return {
    strip: box(strip),
    scroll: strip.scrollLeft,
    scrollWidth: strip.scrollWidth,
    clientWidth: strip.clientWidth,
    selected: current.active,
    open: current.open,
    inRow: !!strip.closest("header[data-title-row]"),
    tabs: [...strip.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map((tab) => {
      const parent = tab.parentElement;
      const icon = tab.querySelector("svg");
      const close = parent?.querySelector<HTMLElement>('button[aria-label^="Close "]');
      const label = tab.querySelector<HTMLElement>("span.window-group-tab-label");
      if (!parent || !icon || !close || !label) throw Error("Incomplete tab");
      const style = getComputedStyle(close);
      return {
        box: box(parent),
        icon: box(icon),
        close: box(close),
        label: box(label),
        selected: tab.getAttribute("aria-selected") === "true",
        closeShown:
          style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0,
        text: tab.textContent,
        cut: label.scrollWidth > label.clientWidth,
      };
    }),
  };
}

export function paneTabPoint(index: number, close: boolean) {
  const tab = stripOf().querySelectorAll<HTMLButtonElement>('[role="tab"]')[index];
  const target = close
    ? tab?.parentElement?.querySelector('button[aria-label^="Close "]')
    : tab?.querySelector("svg");
  if (!target) throw Error("No tab target");
  const rect = box(target);
  const strip = box(stripOf());
  const x = rect.left + rect.width / 2,
    y = rect.top + rect.height / 2;
  received = new Promise((done) =>
    document.addEventListener("click", (event) => done(event.isTrusted), { once: true }),
  );
  return {
    x,
    y,
    inStrip: x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom,
    hit: (close ? target : tab)?.contains(document.elementFromPoint(x, y)),
    width: rect.width,
  };
}
export async function paneTabPress() {
  const trusted = await received;
  // React's delegated click finishes before the next renderer request.
  return {
    trusted,
    selected: current.active,
    open: current.open,
    tabs: [...(host?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => ({
      selected: tab.getAttribute("aria-selected") === "true",
    })),
  };
}

Object.assign(window, { drawPaneTabs, readPaneTabs, paneTabPoint, paneTabPress, clearPaneTabs });
