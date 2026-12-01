// A pane of several windows, each drawn whole as the page draws them, the one
// in front shown: what its tabs' boxes are with each of them in front.
import { SidebarLayout, WindowActions } from "@matter/ui";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
  type WindowActions as Acts,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import type { WindowId } from "../../../src/renderer/window-area.ts";
import { type WindowTitle, windowTitle } from "../../../src/renderer/window-places.ts";
import "../../../src/renderer/index.css";

const noop = () => {};
const STUDIO = { name: "Studio", icon: "server" } as const;
const MAC = { name: "MacBook Pro M4", icon: "laptop" } as const;
const icon = (id: "marketplace" | "conversation") =>
  ({ kind: "matter", window: id }) as const satisfies WindowTitle["icon"];

/** Windows whose heads differ: Infrastructure's holds nothing beside its
 * title, Projects' a sidebar, three actions and a right panel, Pages' Back
 * too. */
const WINDOWS = {
  "quark:infrastructure": windowTitle("Infrastructure", "Galactica"),
  "quark:projects": windowTitle("Projects", "Terminal"),
  "quark:pages": windowTitle("Pages", "Review the riverside field guide and the Meadow loop"),
} satisfies Record<string, WindowTitle>;

/** What a test changes in a window that is open. */
interface Changes {
  place: string;
  /** Pages' view has Back. */
  back: boolean;
  /** Projects holds no actions and no panels, as another of its views. */
  bare: boolean;
  /** The window being recorded. */
  recording: WindowId | null;
}
const AT_REST: Changes = { place: "Terminal", back: true, bare: false, recording: null };

function Contents({ id, bare }: { id: WindowId; bare: boolean }) {
  if (bare && id === "quark:projects") return <p>{id}</p>;
  if (!id.startsWith("quark:projects") && !id.startsWith("quark:pages")) return <p>{id}</p>;
  return (
    <>
      <WindowActions
        actions={[
          { label: "New", icon: "add", onSelect: noop },
          { label: "Edit", icon: "edit", onSelect: noop },
          { label: "Share", icon: "share", onSelect: noop },
        ]}
      />
      <SidebarLayout sidebar={<p>Find</p>} endPanel={<p>Details</p>} endPanelLabel="Details">
        <p>{id}</p>
      </SidebarLayout>
    </>
  );
}

let root: Root | undefined;
let host: HTMLElement | undefined;
let alter: (changes: Partial<Changes>) => void = noop;

function Pane({ width, computers, more }: { width: number; computers: boolean; more: number }) {
  const [changes, setChanges] = useState(AT_REST);
  alter = (next) => setChanges((current) => ({ ...current, ...next }));
  const { place, back, bare, recording } = changes;
  const extra = Array.from({ length: more }, (_, at) => `quark:infrastructure#${at + 2}` as const);
  const [tabs, setTabs] = useState<WindowId[]>([
    "quark:infrastructure",
    "quark:projects",
    "conversation",
    "quark:pages",
    ...extra,
  ]);
  const [front, setFront] = useState<WindowId>("quark:infrastructure");
  const titles: Record<string, WindowTitle> = {
    ...Object.fromEntries(
      [
        ...Object.entries(WINDOWS),
        ...extra.map((id) => [id, windowTitle("Atlas", "Home")] as const),
      ].map(([id, title], at) => [
        id,
        {
          ...title,
          ...(id === "quark:projects" ? { place } : {}),
          icon: icon("marketplace"),
          ...(computers ? { computer: at % 2 ? MAC : STUDIO } : {}),
        },
      ]),
    ),
    conversation: {
      quark: "Matter",
      icon: icon("conversation"),
      ...(computers ? { computer: MAC } : {}),
    },
  };
  const acts: Acts = {
    change: noop,
    raise: setFront,
    focusEntered: noop,
    minimize: noop,
    toggleFocus: noop,
    close: (id) => {
      const left = tabs.filter((tab) => tab !== id);
      setTabs(left);
      if (id === front && left[0]) setFront(left[0]);
    },
    navigate: noop,
    about: noop,
    showOn: noop,
    swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
    showAsks: () => noop,
  };
  return (
    <WindowContents.Provider value={(id) => <Contents id={id} bare={bare} />}>
      {tabs.map((id) => (
        <ShownWindow
          key={id}
          compact={false}
          keys={{}}
          id={id}
          title={id}
          titles={titles}
          tabs={tabs}
          active={id === front}
          inSight={id === front}
          band={100}
          tiled
          zoomed={false}
          hidden={id !== front}
          flashing={false}
          geometry={{ x: 20, y: 60, width, height: 500 }}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          recording={recording === id ? noop : undefined}
          back={
            back && id === "quark:pages" ? { label: "Back to Library", view: "library" } : undefined
          }
          mayGoBack={id === "quark:pages"}
          quark={id === "conversation" ? undefined : id}
          computers={
            computers && id === "conversation"
              ? {
                  on: "mac",
                  here: "studio",
                  choices: [
                    { id: "mac", name: MAC.name },
                    { id: "studio", name: STUDIO.name },
                  ],
                }
              : undefined
          }
          actions={acts}
        />
      ))}
    </WindowContents.Provider>
  );
}

const frame = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

async function drawTabs(width: number, computers: boolean, more: number) {
  root?.unmount();
  host?.remove();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Pane width={width} computers={computers} more={more} />));
  await frame();
}

const strip = () => {
  const shown = [...document.querySelectorAll<HTMLElement>('[role="tablist"]')].find(
    (each) => each.getClientRects().length > 0,
  );
  if (!shown) throw Error("No strip is shown");
  return shown;
};

/** The strip in front as it is drawn: every tab's box, its words' room and its close's. */
async function readTabs() {
  await frame();
  const shown = strip();
  const { left, right } = shown.getBoundingClientRect();
  return {
    left,
    right,
    scroll: shown.scrollLeft,
    scrollable: shown.scrollWidth - shown.clientWidth,
    tabs: [...shown.children].map((tab) => {
      const box = tab.getBoundingClientRect();
      const button = tab.querySelector('[role="tab"]');
      const close = tab.querySelector(".window-group-tab-close");
      const closeStyle = close && getComputedStyle(close);
      return {
        text: button?.textContent ?? "",
        selected: button?.getAttribute("aria-selected") === "true",
        left: box.left,
        width: box.width,
        words: button?.querySelector(".window-group-tab-label")?.getBoundingClientRect().left ?? 0,
        // The name of its computer, where a button says it.
        computer: (({ left, width }) => ({ left, width }))(
          tab.querySelector(".window-title-computer-name")?.getBoundingClientRect() ?? {
            left: 0,
            width: 0,
          },
        ),
        label: button?.querySelector(".window-group-tab-label")?.getBoundingClientRect().width ?? 0,
        close: close?.getBoundingClientRect().width ?? 0,
        closeShown: closeStyle?.visibility === "visible" && closeStyle.display !== "none",
        x: (button?.getBoundingClientRect().left ?? 0) + 14,
        y: box.top + box.height / 2,
      };
    }),
  };
}
export type TabsRead = Awaited<ReturnType<typeof readTabs>>;

/** The front window's own controls past the strip never lie over it. */
function controlsClear() {
  const shown = strip();
  const { left, right } = shown.getBoundingClientRect();
  const buttons = shown.parentElement?.querySelectorAll<HTMLElement>(":scope > button") ?? [];
  return [...buttons]
    .map((button) => button.getBoundingClientRect().left)
    .every((start) => start < left || start >= right - 0.5);
}

/** Whether a press at the middle of Recording's Stop reaches it. */
function stopPoint() {
  const stop = document.querySelector(
    ".floating-window:not([hidden]) [aria-label^='Stop recording']",
  );
  if (!stop) return false;
  const { left, top, width, height } = stop.getBoundingClientRect();
  return stop.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/** Whether tab `at`'s words and close take a press, nothing lying over them. */
function tabClear(at: number) {
  const tab = strip().children[at];
  const parts = [".window-group-tab-label", ".window-group-tab-close"];
  return parts.every((part) => {
    const element = tab?.querySelector(part);
    if (!element) return false;
    const { left, right, top, height } = element.getBoundingClientRect();
    return [left + 1, right - 1].every((x) =>
      tab?.contains(document.elementFromPoint(x, top + height / 2)),
    );
  });
}

/** Scrolls the strip as little as shows tab `at`, clear of its edges. */
async function scrollToTab(at: number) {
  const shown = strip();
  const box = shown.children[at]?.getBoundingClientRect();
  const { left, right } = shown.getBoundingClientRect();
  if (!box) throw Error("No tab");
  const EDGE = 17;
  if (box.right > right - EDGE) shown.scrollLeft += box.right - right + EDGE;
  if (box.left < left + EDGE) shown.scrollLeft += box.left - left - EDGE;
  await frame();
}

Object.assign(window, {
  drawTabs,
  scrollToTab,
  readTabs,
  controlsClear,
  changeWindow: (changes: Partial<Changes>) => flushSync(() => alter(changes)),
  stopPoint,
  tabClear,
  focusTab: (at: number) =>
    strip().children[at]?.querySelector<HTMLElement>('[role="tab"]')?.focus(),
  closeTab: (at: number) =>
    flushSync(() =>
      strip().children[at]?.querySelector<HTMLElement>(".window-group-tab-close")?.click(),
    ),
});
