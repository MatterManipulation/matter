// Matter's page with Board's window, its view two lists: one whose top is the
// window's head, one under a line of its own.
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import { computer, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

const rows = Array.from({ length: 40 }, (_, at) => `Row ${at}`).map((row) => (
  <p key={row}>{row}</p>
));
function Home() {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", height: "100%", minHeight: 0 }}>
      <div id="top" style={{ overflow: "auto" }}>
        {rows}
      </div>
      <div style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
        <p>Heading</p>
        <div id="lower" style={{ overflow: "auto", flex: 1, minHeight: 0 }}>
          {rows}
        </div>
      </div>
    </div>
  );
}
const board = (): QuarkUiModule => ({
  default: defineUi({ views, components: { home: Home, item: Home } }),
});

const mac = computer(HERE, "mac", []);
localStorage.clear();
saveArea(started([quarkWindow("board", 1, HERE)]));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp bridge={mac.matter} agentBridge={mac.agent} loadQuark={async () => board()} />,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const settle = async () => {
  for (let at = 0; at < 24; at++) await frame();
};
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const style = (selector: string) => getComputedStyle(find(selector) ?? document.body);
/** How much of what is behind it `color` hides. */
const alpha = (color: string) => {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return Number.NaN;
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  return (canvas.getImageData(0, 0, 1, 1).data[3] ?? 0) / 255;
};
const mark = () =>
  document.querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]');
const masks = () => ({ top: style("#top").maskImage, lower: style("#lower").maskImage });
const home = () => {
  const rows = find(".nucleus-home-rows");
  return {
    workspace: style(".matter-workspace").opacity,
    alpha: alpha(style(".nucleus-panel").backgroundColor),
    blur: style(".nucleus-panel").backdropFilter,
    /** How far up its rows reach: to the mark's row and no higher. */
    menuTop: find(".nucleus-menu")?.getBoundingClientRect().top,
    ...homeFoot(),
    rowsTop: rows?.getBoundingClientRect().top,
    firstRow: rows?.querySelector("button, p, div")?.getBoundingClientRect().top,
  };
};

/** Home's dock, its cards and what its search lists. */
function homeFoot() {
  const at = (selector: string) => {
    const box = find(selector)?.getBoundingClientRect();
    return (
      box && {
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        right: box.right,
        height: box.height,
      }
    );
  };
  const rows = find(".nucleus-home-rows");
  const windows = [...document.querySelectorAll<HTMLElement>(".nucleus-window-row")].map(
    (each) => ({
      background: alpha(getComputedStyle(each).backgroundColor),
      height: each.getBoundingClientRect().height,
      radius: Number.parseFloat(getComputedStyle(each).borderTopLeftRadius),
    }),
  );
  return {
    page: { width: innerWidth, height: innerHeight },
    worked: {
      height: at("#worked")?.height,
      radius: Number.parseFloat(style("#worked").borderTopLeftRadius),
      background: alpha(style("#worked").backgroundColor),
    },
    mask: rows && getComputedStyle(rows).maskImage,
    dock: at(".nucleus-panel .matter-dock"),
    dockGlass: style(".nucleus-panel .matter-dock").backgroundColor,
    glass: style(".app-root").getPropertyValue("--compact-glass"),
    foot: at(".nucleus-home-dock")?.top,
    rowsBottom: rows?.getBoundingClientRect().bottom,
    more: rows && getComputedStyle(rows).getPropertyValue("--page-more"),
    long: rows && rows.scrollHeight > rows.clientHeight,
    windows,
    across: style(".nucleus-panel .nucleus-tile-row").gridTemplateColumns.split(" ").length,
    tiles: [...document.querySelectorAll(".nucleus-panel .nucleus-tile")].map((each) => {
      const box = each.getBoundingClientRect();
      const dot = getComputedStyle(each, "::before");
      return {
        width: box.width,
        height: box.height,
        box: alpha(getComputedStyle(each).backgroundColor),
        open: each.hasAttribute("data-open"),
        dot: dot.content === "none" ? 0 : Number.parseFloat(dot.width),
        glyph: each.querySelector("svg, .matter-nav-icon")?.getBoundingClientRect().bottom,
        name: each.querySelector(".nucleus-tile-name")?.getBoundingClientRect().top,
      };
    }),
    ask: at('.nucleus-panel button[aria-label="Ask Matter"]'),
    mark: mark()?.getBoundingClientRect().bottom,
    firstTop: rows
      ?.querySelector("button, p, legend, h3, .nucleus-card-name")
      ?.getBoundingClientRect().top,
    list: at(".nucleus-panel .palette-list"),
    option: at(".nucleus-panel .palette-row"),
    cut: (() => {
      const list = find(".nucleus-panel .palette-list")?.getBoundingClientRect();
      return (
        list &&
        [...document.querySelectorAll(".nucleus-panel .palette-row")]
          .map((each) => each.getBoundingClientRect())
          .filter((each) => each.top < list.bottom - 6 && each.bottom > list.bottom).length
      );
    })(),
    roomOver: (() => {
      const list = find(".nucleus-panel .palette-list");
      const over = list && list.scrollHeight > list.clientHeight;
      return over ? list.getBoundingClientRect().top : undefined;
    })(),
    sideways: document.documentElement.scrollWidth > innerWidth,
  };
}

Object.assign(window, {
  scenes: async () => {
    while (!find("#top") || !find(".window-pill")) await frame();
    await settle();
    const rest = {
      ...masks(),
      bar: {
        border: style(".floating-window-header").borderBottomWidth,
        background: style(".floating-window-header").backgroundColor,
      },
      pillBlur: style(".window-pill").backdropFilter,
      blur: style(".floating-window").backdropFilter,
    };
    const scroll = async (id: string, top: number) => {
      const list = find(id);
      if (list) list.scrollTop = top;
      await settle();
      return masks();
    };
    const scrolled = await scroll("#top", 120);
    const lowerScrolled = await scroll("#lower", 120);
    const back = await scroll("#top", 0);
    mark()?.click();
    await settle();
    const shown = home();
    mark()?.click();
    await settle();
    const closed = { workspace: style(".matter-workspace").opacity };
    const root = document.documentElement;
    root.style.setProperty("--matter-page-blur", "24px");
    const frosted = style(".floating-window").backdropFilter;
    root.style.setProperty("--matter-glass-density", "100%");
    root.removeAttribute("data-glass");
    mark()?.click();
    await settle();
    const solid = {
      alpha: home().alpha,
      pillAlpha: alpha(style(".window-pill").backgroundColor),
    };
    return { rest, scrolled, lowerScrolled, back, home: shown, closed, frosted, solid };
  },
  wants: [
    [360, 780],
    [320, 640],
    [412, 915],
    [780, 360],
    [360, 420, "s"],
    [320, 420, "s"],
    [780, 170, "s"],
  ],
  sized: async (width: number, height: number, words?: string) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    if (!find(".nucleus-panel")) mark()?.click();
    await settle();
    // Something that works, and more than there is room for.
    const rows = find(".nucleus-home-rows");
    if (rows && !find("#worked")) {
      const group = document.createElement("div");
      group.innerHTML =
        '<fieldset class="nucleus-conversations-group"><legend class="nucleus-conversations-heading">Working</legend><button type="button" id="worked" class="nucleus-conversation">Code</button></fieldset><div style="height:900px"></div>';
      rows.append(group);
    }
    if (rows) rows.scrollTop = rows.scrollHeight - rows.clientHeight - 60;
    await settle();
    const midway = homeFoot().more;
    if (rows) rows.scrollTop = rows.scrollHeight;
    await settle();
    const end = homeFoot().more;
    if (rows) rows.scrollTop = 0;
    const field = find('input[aria-label="Search or ask Matter"]') as HTMLInputElement;
    if (words) field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      words ?? "",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    return { ...homeFoot(), midway, end };
  },
});
