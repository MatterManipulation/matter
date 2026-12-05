// A window's pill on a narrow page beside the system's buttons, as a narrow
// desktop window draws it: what stands beside its title, and how much of it shows.
import { createRoot } from "react-dom/client";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import "../../../src/renderer/index.css";

const noop = () => {};
const acts: FrameActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: noop,
  navigate: noop,
  about: noop,
  showOn: noop,
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};

const page = document.body.appendChild(document.createElement("div"));
page.className = "app-root";
page.dataset.compact = "";
page.style.cssText = "position:fixed;inset:0;--matter-font-display:sans-serif";
createRoot(page).render(
  <WindowContents.Provider value={() => <p>A note</p>}>
    <ShownWindow
      compact
      keys={{}}
      id="quark:notes"
      title="Notes · Trip to Lisbon"
      tabs={["quark:notes"]}
      titles={{ "quark:notes": { quark: "Notes", place: "Trip to Lisbon" } }}
      active
      inSight
      band={100}
      tiled
      zoomed={false}
      hidden={false}
      flashing={false}
      geometry={{ x: 0, y: 0, width: innerWidth, height: 700 }}
      // The mark at the row's start, and the system's buttons at its end.
      header={{ start: 73, end: 129 }}
      sidebarCollapsed={false}
      sidebarWidth={undefined}
      endPanelCollapsed={false}
      endPanelWidth={undefined}
      back={undefined}
      quark="notes"
      actions={acts}
    />
  </WindowContents.Provider>,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const box = (element: Element | null) => {
  const at = element?.getBoundingClientRect();
  return at && { left: at.left, right: at.right, width: at.width, height: at.height };
};

Object.assign(window, {
  scenes: async () => {
    while (!document.querySelector(".window-pill-place")) await frame();
    for (let at = 0; at < 12; at++) await frame();
    const header = document.querySelector(".floating-window-header");
    const title = document.querySelector('[aria-label="More for Notes · Trip to Lisbon"]');
    const place = document.querySelector(".window-pill-place");
    const words = document.querySelector(".window-pill-words");
    return {
      width: innerWidth,
      line: header && getComputedStyle(header, "::after").content,
      cut: place ? place.scrollWidth - place.clientWidth : null,
      title: box(title),
      words: box(words),
      chevron: box(title?.querySelector("svg:last-of-type") ?? null),
    };
  },
});
