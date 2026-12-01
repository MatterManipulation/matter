// Matter's page with Board's window, its list, its page and its panel each with
// a dock at its foot.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { NotificationCard } from "../../../src/renderer/NotificationCard.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import {
  Button,
  Icon,
  MenuField,
  SearchField,
  SidebarLayout,
  WindowDock,
} from "../../../src/ui/index.tsx";
import { computer, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

const rows = (name: string) =>
  Array.from({ length: 60 }, (_, at) => `${name} ${at}`).map((row) => <p key={row}>{row}</p>);
const noop = () => {};
let show: (docked: boolean) => void = noop;
let plain: (on: boolean) => void = noop;
function Home() {
  const [docked, setDocked] = useState(true);
  const [query, setQuery] = useState("");
  const [bare, setBare] = useState(false);
  show = setDocked;
  plain = setBare;
  // A view with no layout, as tall as its window says and as long as its words are.
  if (bare)
    return (
      <div style={{ height: "100%" }}>
        <WindowDock label="Bare">
          <span>Keys</span>
        </WindowDock>
        {rows("Bare row")}
      </div>
    );
  return (
    <SidebarLayout
      sidebar={
        <>
          {docked && (
            <WindowDock label="List" lead={{ label: "New", icon: "add", onSelect: noop }}>
              <SearchField label="Find" value={query} onValue={setQuery} />
            </WindowDock>
          )}
          {rows("List row")}
        </>
      }
      endPanel={
        <>
          {docked && (
            <WindowDock label="Panel">
              <span id="words">Keys of the panel, more of them than there is room for here</span>
              <div role="toolbar" aria-label="Keys">
                <button type="button" id="key">
                  ↑
                </button>
              </div>
            </WindowDock>
          )}
          {rows("Panel row")}
        </>
      }
      endPanelLabel="Details"
    >
      <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        {docked && (
          <WindowDock
            label="Page"
            lead={{ label: "Hand over", disabled: "Nothing to hand over yet.", onSelect: noop }}
          >
            <Button variant="ghost" icon={<Icon name="chevronLeft" />} aria-label="Previous" />
            <span>2 of 14</span>
          </WindowDock>
        )}
        <p>Heading</p>
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
          <div id="page" style={{ overflow: "auto", flex: 1 }}>
            {rows("Page row").slice(0, 9)}
            <MenuField
              label="Colour"
              value="0"
              options={Array.from({ length: 6 }, (_, at) => ({
                value: `${at}`,
                label: `C ${at}`,
              }))}
              onChange={noop}
            />
            {rows("Page row").slice(9)}
          </div>
          <div id="beside" style={{ overflow: "auto", width: 60 }}>
            {rows("Beside")}
          </div>
        </div>
      </div>
    </SidebarLayout>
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
  for (let at = 0; at < 30; at++) await frame();
};
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const box = (selector: string) => {
  const at = find(selector)?.getBoundingClientRect();
  return (
    at && { top: at.top, bottom: at.bottom, left: at.left, right: at.right, height: at.height }
  );
};
const press = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, [role='menuitem']")]
    .find(
      (each) =>
        each.checkVisibility() && (each.getAttribute("aria-label") ?? each.textContent) === name,
    )
    ?.click();
/** How much of what is behind it `color` hides. */
const alpha = (color: string) => {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return Number.NaN;
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  return (canvas.getImageData(0, 0, 1, 1).data[3] ?? 0) / 255;
};
/** A side's dock and what scrolls down to it. */
const side = (label: string, scroller: string) => {
  const at = find(scroller);
  const dock = find(`section[aria-label="${label}"]`);
  const middle = dock?.getBoundingClientRect();
  const style = at && getComputedStyle(at);
  return {
    dock: box(`section[aria-label="${label}"]`),
    /** Pressed there, what takes it is the dock's. */
    reached:
      !!middle &&
      !!dock?.contains(document.elementFromPoint((middle.left + middle.right) / 2, middle.top + 4)),
    foot: dock?.closest(".matter-dock-foot")?.getBoundingClientRect().top,
    bottom: at?.getBoundingClientRect().bottom,
    mask: style?.maskImage,
    fades: style?.getPropertyValue("--page-more"),
    clears: style?.scrollPaddingBottom,
  };
};
const controls = () =>
  [...document.querySelectorAll<HTMLElement>('section[aria-label="Page"] button')].map(
    (each) => each.getBoundingClientRect().height,
  );
const PAGE = "#page";
const LIST = ".matter-sidebar-inner";
const PANEL = ".matter-end-panel-inner";

/** What Settings' search finds for `words`, as its list stands at rest. */
async function found(words: string) {
  if (!find('section[aria-label="Search settings"]')?.checkVisibility()) {
    find('button[aria-haspopup="menu"][aria-label^="Matter"]')?.click();
    await settle();
    [...document.querySelectorAll<HTMLElement>(".nucleus-window")]
      .find((each) => each.textContent?.includes("Settings"))
      ?.click();
    await settle();
  }
  const field = find('section[aria-label="Search settings"] input') as HTMLInputElement;
  field.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, words);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  const hits = box('section[aria-label="Search settings"] [role="listbox"]');
  const dock = box('section[aria-label="Search settings"]');
  const body = box(".floating-window-body:has(.settings-search)");
  const rows = [
    ...document.querySelectorAll('section[aria-label="Search settings"] [role="option"]'),
  ].map((each) => each.getBoundingClientRect());
  return {
    hits,
    dock,
    body,
    rows: rows.length,
    height: rows[0]?.height,
    whole: hits && rows.filter((each) => each.bottom <= hits.bottom).length,
    // A row past the list's own edge and padding is none of them.
    cut:
      hits && rows.filter((each) => each.top < hits.bottom - 6 && each.bottom > hits.bottom).length,
  };
}

Object.assign(window, {
  scenes: async () => {
    while (!find(PAGE) || !find(".window-pill")) await frame();
    await settle();
    const body = box(".floating-window-body");
    const look = () => {
      const style = getComputedStyle(find('section[aria-label="Page"]') ?? document.body);
      return {
        blur: style.backdropFilter,
        background: style.backgroundColor,
        pill: getComputedStyle(find(".window-pill") ?? document.body).backgroundColor,
        alpha: alpha(style.backgroundColor),
      };
    };
    const round = (selector: string) => {
      const style = getComputedStyle(find(selector) ?? document.body);
      const at = box(selector);
      return at && { ...at, radius: Number.parseFloat(style.borderTopLeftRadius) };
    };
    const rest = {
      ...side("Page", PAGE),
      arrow: round('section[aria-label="Page"] button[aria-label="Previous"]'),
      look: look(),
      controls: controls(),
      beside: side("Page", "#beside").fades,
    };
    const page = find(PAGE);
    if (page) page.scrollTop = page.scrollHeight;
    await settle();
    const end = {
      ...side("Page", PAGE),
      last: page?.lastElementChild?.getBoundingClientRect().bottom,
    };
    // A menu with more to it than the room over the dock, its last choice whole there.
    if (page) page.scrollTop = 0;
    await settle();
    find("#page .matter-menu-button")?.click();
    await settle();
    const options = [...document.querySelectorAll<HTMLElement>('#page [role="option"]')];
    options.at(-1)?.scrollIntoView({ block: "nearest" });
    const choice = options.at(-1)?.getBoundingClientRect();
    const menu = {
      box: box("#page .matter-menu"),
      foot: side("Page", PAGE).foot,
      whole:
        !!choice &&
        !!options.at(-1)?.contains(document.elementFromPoint(choice.left + 20, choice.bottom - 3)),
      fades: side("Page", PAGE).fades,
    };
    options[0]?.click();
    await settle();
    // Rows that come and go in a page say nothing anew of what ends at its dock.
    let marks = 0;
    const marked = new MutationObserver((changes) => {
      marks += changes.length;
    });
    marked.observe(document.body, { subtree: true, attributeFilter: ["data-over-dock"] });
    for (let at = 0; at < 10; at++) {
      const row = document.createElement("p");
      page?.append(row);
      await frame();
      row.remove();
      await frame();
    }
    marked.disconnect();
    press("Hand over");
    await settle();
    const said = box(".matter-dock-said");
    press("Hand over");
    press("Show sidebar");
    await settle();
    const list = { ...side("List", LIST), page: side("Page", PAGE).reached };
    press("Hide sidebar");
    await settle();
    find(".window-pill-title")?.click();
    await settle();
    press("Show right panel");
    await settle();
    const panel = {
      ...side("Panel", PANEL),
      bottom: undefined,
      scrolls: [...document.querySelectorAll<HTMLElement>(".matter-end-panel, .matter-end-panel *")]
        .filter((each) => each.scrollHeight > each.clientHeight + 20 && each.clientHeight > 100)
        .map((each) => each.getBoundingClientRect().bottom),
      page: side("Page", PAGE).reached,
    };
    const parts = {
      key: round("#key"),
      words: box("#words"),
      text: (() => {
        const range = document.createRange();
        range.selectNodeContents(find("#words") ?? document.body);
        return range.getBoundingClientRect().left;
      })(),
      cut: (find("#words")?.scrollWidth ?? 0) > (find("#words")?.clientWidth ?? 0),
      dots: getComputedStyle(find("#words") ?? document.body).textOverflow,
    };
    // The panel is one scroller, whether it has a dock or none.
    const scroller = find(PANEL);
    if (scroller) scroller.scrollTop = 200;
    show(false);
    await settle();
    const undocked = find(PANEL)?.scrollTop;
    show(true);
    await settle();
    const docked = find(PANEL)?.scrollTop;
    find(".window-pill-title")?.click();
    await settle();
    press("Hide right panel");
    await settle();
    show(false);
    await settle();
    const none = {
      bottom: box(PAGE)?.bottom,
      body: box(".floating-window-body")?.bottom,
      mask: getComputedStyle(find(PAGE) ?? document.body).maskImage,
      marked: document.querySelectorAll("[data-over-dock]").length,
    };
    show(true);
    document.documentElement.removeAttribute("data-glass");
    await settle();
    const solid = look();
    // A notice under the open sheet, drawn again as it closes.
    toast("Couldn’t reach the page", { duration: Number.POSITIVE_INFINITY });
    // And a card that waits for an answer, which stays.
    const asks = document.createElement("div");
    asks.className = "waiting-card";
    document.body.append(asks);
    // Whatever it is: a notification's first asks what its quark may send.
    const cards = createRoot(document.createElement("div"));
    const card = { from: "Atlas", title: "North changed", iconUrl: undefined, top: 400 };
    cards.render(
      <>
        <NotificationCard
          {...card}
          label="Consent"
          actions={<button type="button">Allow</button>}
        />
        <NotificationCard {...card} label="Notice" onOpen={noop} onDismiss={noop} onGone={noop} />
      </>,
    );
    await settle();
    const told = find("[data-sonner-toast]")?.getBoundingClientRect();
    find(".window-pill-title")?.click();
    await settle();
    const over = {
      drawn: find("[data-sonner-toast]")?.checkVisibility({ visibilityProperty: true }),
      sheet:
        !!told &&
        !!document
          .elementFromPoint(told.left + told.width / 2, told.top + 8)
          ?.closest(".window-sheet"),
    };
    const shown = (each: Element | null) =>
      each?.checkVisibility({ visibilityProperty: true }) === true;
    const asking = {
      card: shown(asks),
      consent: shown(find('[aria-label="Consent"]')),
      notice: shown(find('[aria-label="Notice"]')),
    };
    asks.remove();
    cards.unmount();
    find(".window-pill-title")?.click();
    await settle();
    const notice = {
      told: told?.top,
      over,
      asking,
      after: find("[data-sonner-toast]")?.checkVisibility({ visibilityProperty: true }) ?? false,
    };
    plain(true);
    await settle();
    const bare = {
      dock: box('section[aria-label="Bare"]'),
      body: box(".floating-window-body"),
    };
    plain(false);
    await settle();
    // Settings' own, under its list's whole page, what it finds over that.
    find('button[aria-haspopup="menu"][aria-label^="Matter"]')?.click();
    await settle();
    press("Settings");
    await settle();
    const fade = getComputedStyle(
      find(".settings-content[data-over-dock]") ?? document.body,
    ).maskImage;
    press("Show sidebar");
    await settle();
    const found = find('section[aria-label="Search settings"] input') as HTMLInputElement;
    found.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(found, "a");
    found.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    const hit = find('section[aria-label="Search settings"] [role="option"]');
    const at = hit?.getBoundingClientRect();
    const settings = {
      fade,
      field: box('section[aria-label="Search settings"] .matter-search'),
      hits: box('section[aria-label="Search settings"] [role="listbox"]'),
      listed: find(`.floating-window:has(.settings-search) .matter-sidebar:not([inert])`) !== null,
      over: !!at && !!hit?.contains(document.elementFromPoint(at.left + 20, at.top + 8)),
      ...side("Search settings", `.floating-window:has(.settings-search) ${LIST}`),
    };
    press("Hide sidebar");
    find('button[aria-haspopup="menu"][aria-label^="Matter"]')?.click();
    await settle();
    [...document.querySelectorAll<HTMLElement>(".nucleus-window")]
      .find((each) => each.textContent?.includes("Board"))
      ?.click();
    await settle();
    // Back, from the page: its list, then home.
    const back = async () => {
      window.matterBack?.();
      await settle();
      return {
        list: !!find(".floating-window:has(#page) [data-start-whole]"),
        home: !!find(".nucleus-panel[data-fills]"),
      };
    };
    const backs = [await back(), await back()];
    find('button[aria-haspopup="menu"][aria-label^="Matter"]')?.click();
    await settle();
    press("Hide sidebar");
    await settle();
    return {
      body,
      rest,
      end,
      backs,
      menu,
      marks,
      said,
      list,
      panel,
      parts,
      undocked,
      docked,
      none,
      solid,
      notice,
      bare,
      settings,
    };
  },
  wants: [
    [360, 420],
    [780, 360],
    [780, 170],
    [1200, 800],
    [360, 420, "a"],
    [320, 420, "a"],
    [780, 360, "a"],
    [780, 170, "a"],
    [780, 138, "a"],
    [780, 112, "a"],
  ],
  sized: async (width: number, height: number, words?: string) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    await settle();
    if (words) return found(words);
    const button = find("#page .matter-menu-button");
    button?.scrollIntoView({ block: "center" });
    button?.click();
    await settle();
    const menu = box("#page .matter-menu");
    button?.click();
    const page = find(PAGE);
    if (page) page.scrollTop = 0;
    await settle();
    return {
      ...side("Page", PAGE),
      menu,
      page: box(PAGE),
      body: box(".floating-window-body"),
      feet: document.querySelectorAll(".matter-dock-foot").length,
      first: box(`section[aria-label="Page"]`),
      heading: [...document.querySelectorAll("p")]
        .find((each) => each.textContent === "Heading")
        ?.getBoundingClientRect().top,
    };
  },
});
