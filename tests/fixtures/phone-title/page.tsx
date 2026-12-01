// A window's pill under a title too long for both its names, and one that has
// the room, at the sizes a phone's text may have: what of each name shows.
import { useState } from "react";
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
const PLACES = [
  "Adding the quark and Matter repositories to every one of my computers",
  "Home",
] as const;

let show: (place: string) => void = noop;
function Page() {
  const [place, setPlace] = useState<string>(PLACES[0]);
  show = setPlace;
  return (
    <WindowContents.Provider value={() => <p>A thread</p>}>
      <ShownWindow
        compact
        keys={{}}
        id="quark:code"
        title={`Code · ${place}`}
        tabs={["quark:code"]}
        titles={{ "quark:code": { quark: "Code", place } }}
        active
        inSight
        band={100}
        tiled
        zoomed={false}
        hidden={false}
        flashing={false}
        geometry={{ x: 0, y: 0, width: innerWidth, height: 700 }}
        sidebarCollapsed={false}
        sidebarWidth={undefined}
        endPanelCollapsed={false}
        endPanelWidth={undefined}
        back={undefined}
        quark="code"
        actions={acts}
      />
    </WindowContents.Provider>
  );
}
const page = document.body.appendChild(document.createElement("div"));
page.className = "app-root";
page.dataset.compact = "";
page.style.cssText = "position:fixed;inset:0;--matter-font-display:sans-serif";
createRoot(page).render(<Page />);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const settle = async () => {
  for (let at = 0; at < 12; at++) await frame();
};
const box = (selector: string) => {
  const at = document.querySelector(selector)?.getBoundingClientRect();
  return at && { top: at.top, bottom: at.bottom, left: at.left, right: at.right };
};

Object.assign(window, {
  scenes: async () => {
    while (!box(".window-pill-words")) await frame();
    return {};
  },
  // An S23 at its own scale, and a phone 412 wide.
  wants: [
    [360, 780, null, 3],
    [412, 915, null, 2.625],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    const titles: object[] = [];
    // The phone's own text size, which scales each line and no length in em.
    for (const text of [80, 100, 130]) {
      document.documentElement.style.setProperty("-webkit-text-size-adjust", `${text}%`);
      for (const place of PLACES) {
        show(place);
        await settle();
        const font = document.querySelector(".window-pill-place");
        titles.push({
          text,
          place,
          font: font && Number.parseFloat(getComputedStyle(font).fontSize),
          pill: box(".window-pill"),
          words: box(".window-pill-words"),
          first: box(".window-pill-place"),
          quark: box(".window-pill-quark"),
        });
      }
    }
    return { width, ratio: devicePixelRatio, titles };
  },
});
