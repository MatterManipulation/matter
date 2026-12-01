// The compact head at a phone's width, laid out for real: the window drawn
// through `windowView` as the page draws it, its head the title row beside
// the mark and a waiting ask's sign, with every control a head can hold.
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
  ShownWindow,
  type WindowActions,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import { headerInsets, TITLE_ROW_HEIGHT } from "../../../src/renderer/title-row.ts";
import { useTitleRow } from "../../../src/renderer/use-title-row.ts";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { minied, minimizedWindow, started } from "../../../src/renderer/window-area.ts";
import { isCompact } from "../../../src/renderer/window-layout.ts";
import { windowTitle } from "../../../src/renderer/window-places.ts";
import { windowView } from "../../../src/renderer/window-view.ts";
import { MARK_SIZE } from "../../../src/sdk/appearance.ts";
import type { DesktopBridge } from "../../../src/sdk/desktop.ts";
import { quarkWindow } from "../../window-fixture.ts";
import { surface } from "./drawn.ts";
import { Contents } from "./title-row-workspace.tsx";

const noop = () => {};
const actions: WindowActions = {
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
const bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState"> = {
  platform: "linux",
  inApp: false,
  windowState: { fullScreen: false },
  onWindowState: () => noop,
};
const long = "A thread with a long name that cannot fit beside the head's controls";
const parts = windowTitle("Atlas", long);
// Three windows: the one in front, one put away and one small, each drawn as a window.
const area = minied(
  minimizedWindow(started([quarkWindow("atlas"), "settings", "conversation"]), "settings", []),
  "conversation",
);
let root: Root | undefined, host: HTMLElement | undefined;
let markEnd = 0;

/** The computer named `on`, as a title names it. */
const named = (on: string) => ({ name: on, icon: "laptop" as const });

/** A quark's window, its computer `on`; `short`, at a place of a few letters. */
function Phone({ on, plain, short }: { on: string; plain: boolean; short: boolean }) {
  const shown = {
    ...(short ? windowTitle("Atlas", "Home") : parts),
    icon: { kind: "quark" as const, url: "data:image/svg+xml,<svg/>" },
    ...(on ? { computer: named(on) } : {}),
  };
  const viewport = { width: innerWidth, height: innerHeight };
  // Under a finger, as the page reads it once (`useCoarse`).
  const coarse = matchMedia("(pointer: coarse)").matches;
  const compact = isCompact(viewport, coarse);
  const title = useTitleRow({
    width: innerWidth,
    bridge,
    inRow: true,
    size: MARK_SIZE.max,
    compact,
  });
  const view = windowView({
    area: { ...area, active: "quark:atlas" },
    open: area.open,
    minimized: area.minimized,
    layout: "floating",
    viewport,
    compact,
    row: title.bare,
    workspaceShows: true,
    sizeOf: () => [600, 400],
    describe: (id) => ({ title: id, quark: "atlas", view: null, params: null }),
  });
  const row = title.withFit(view.titleRow);
  markEnd = title.bare.start - 10;
  const frame = view.frames.find((each) => each.id === "quark:atlas");
  if (!frame) throw Error("No window in front");
  return (
    <div className="app-root" data-compact={compact || undefined}>
      <div className="app-title-row" style={{ height: TITLE_ROW_HEIGHT }} />
      <main className="matter-stage">
        <div className="matter-workspace">
          <WindowContents.Provider value={() => <Contents />}>
            <ShownWindow
              compact={compact}
              keys={{}}
              id="quark:atlas"
              title={`Atlas · ${long}`}
              titles={{ "quark:atlas": shown }}
              tabs={frame.tile?.tabs ?? ["quark:atlas"]}
              active
              inSight
              band={250}
              tiled={view.tiled}
              zoomed={false}
              hidden={!frame.onScreen}
              flashing={false}
              geometry={frame.rect}
              header={headerInsets(frame.rect, row.ends)}
              sidebarCollapsed={false}
              sidebarWidth={undefined}
              endPanelCollapsed={false}
              endPanelWidth={undefined}
              back={plain ? undefined : { label: "Back", view: "parent" }}
              quark="atlas"
              actions={actions}
            />
          </WindowContents.Provider>
        </div>
      </main>
      <div
        ref={row.beside.ref}
        className="title-row-beside"
        data-words={row.beside.words || undefined}
        style={row.beside.style}
      />
      <WaitingDialog
        beside={row.beside.element}
        items={
          plain
            ? []
            : [
                {
                  computer: "here",
                  kind: "confirmation",
                  id: "ask",
                  askedAt: 1,
                  request: {
                    id: "ask",
                    askedAt: 1,
                    title: "Review the field guide before sharing it",
                    rows: [],
                    confirmLabel: "Continue",
                    requester: { id: "atlas", installation: "atlas", title: "Atlas" },
                    caller: { kind: "matter-agent" as const },
                  },
                },
              ]
        }
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => true}
        reply={async () => true}
        onLater={noop}
        go={noop}
        shows={() => false}
        top={row.mark.drop}
      />
    </div>
  );
}

/** The head with the window on a computer named `on` (none: its quark on
 * one computer): at its fullest, with Back and a waiting ask's sign, or
 * `plain`, with neither; at a long place, or a `short` one. */
export async function drawCompactHead(on = "Mac", plain = false, short = false) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Phone on={on} plain={plain} short={short} />));
  await surface(() => host?.querySelector('header button[aria-label^="More for"]') ?? null);
  if (!plain) await surface(() => host?.querySelector(".title-row-beside .waiting-line") ?? null);
}

const box = (element: Element) => {
  const { left, right, top, bottom, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, height };
};

/** Whether any of `part` shows within `room`, which clips it. */
const inSight = (part: Element | null | undefined, room: Element) => {
  if (!part) return false;
  const inner = part.getBoundingClientRect();
  const outer = room.getBoundingClientRect();
  return inner.width > 0 && inner.top < outer.bottom - 1 && inner.bottom > outer.top + 1;
};

export async function readCompactHead() {
  const header = host?.querySelector("header");
  const pill = header?.querySelector(".window-pill");
  const words = header?.querySelector<HTMLElement>(".window-pill-words");
  const sign = host?.querySelector(".title-row-beside .waiting-line");
  const computer = header?.querySelector(".matter-computer-mark");
  const quark = words?.querySelector(".window-pill-quark");
  const place = words?.querySelector(".window-pill-place");
  if (!header || !pill || !words) throw Error("No compact head drawn");
  const read = {
    width: innerWidth,
    coarse: matchMedia("(pointer: coarse)").matches,
    compact: !!host?.querySelector(".app-root[data-compact]"),
    window: box(header.closest(".floating-window") as Element),
    header: box(header),
    body: box(host?.querySelector(".floating-window-body") as Element),
    sign: sign ? box(sign) : null,
    /** Where the mark's shapes end in the row. */
    mark: markEnd,
    pill: box(pill),
    /** What the row beyond the pill and the pill do for the window. */
    drag: (() => {
      const region = (x: number) => {
        const at = document.elementFromPoint(x, header.getBoundingClientRect().height / 2);
        const own = at?.closest("header, .window-pill");
        return own ? getComputedStyle(own).getPropertyValue("-webkit-app-region") : undefined;
      };
      const { left, right } = pill.getBoundingClientRect();
      return { strip: region(right + 24), pill: region((left + right) / 2) };
    })(),
    controls: [...header.querySelectorAll("button")].map((button) => ({
      name: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
      ...box(button),
    })),
    words: {
      ...box(words),
      text: words.textContent,
      shown: words.clientWidth,
      whole: place ? place.scrollWidth <= place.clientWidth : true,
      // What of the title is in sight: the quark's name, the place, the icon.
      quark: inSight(quark, words),
      place: inSight(place, words),
      icon: header.querySelector(".window-pill .matter-quark-icon") !== null,
      lines: Math.round(
        words.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(words).fontSize) /
          1.2,
      ),
    },
    computer: computer ? { ...box(computer), label: computer.getAttribute("aria-label") } : null,
    /** The sheet a press on the pill opens: where it is, and its rows. */
    sheet: await (async () => {
      const more = header.querySelector<HTMLButtonElement>('button[aria-label^="More for"]');
      more?.click();
      const menu = await surface(() => document.querySelector('[role="menu"]'));
      await Promise.all(menu.getAnimations().map(({ finished }) => finished));
      const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map((item) => ({
        label: item.querySelector(".matter-action-label")?.textContent ?? "",
        height: item.getBoundingClientRect().height,
        hit: (() => {
          const { left, top, width, height } = item.getBoundingClientRect();
          return item.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        })(),
      }));
      const read = { ...box(menu), items, text: menu.textContent };
      more?.click();
      return read;
    })(),
  };
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
  return read;
}

/** A desktop pane 466 px wide holding two windows of one quark, each on its
 * own computer, as tabs, each saying its computer. */
function TwoComputers({
  place,
  on,
  alone,
  more: extra,
  width,
  quark,
  other,
  every = false,
}: {
  place: string;
  on: string;
  alone: boolean;
  /** Windows in the pane beyond the two, as a day's use leaves it. */
  more: number;
  width: number;
  quark: string;
  /** Where the other tabs are, each saying it: the second on this one's, the
   * rest by turns on it and on Studio. Unset, the second is Studio's and the
   * rest say none. */
  other: string | undefined;
  /** Every tab a Terminal at this one's place, by turns on Studio and on this one's computer. */
  every?: boolean;
}) {
  const more = Array.from({ length: extra }, (_, at) => `quark:atlas#${at + 3}` as const);
  const titles = {
    "quark:atlas": { ...windowTitle(quark, place), computer: named(on) },
    "quark:atlas#2":
      other && !every
        ? { ...windowTitle("Code", ""), computer: named(other) }
        : { ...windowTitle("Terminal", place), computer: named("Studio") },
    ...Object.fromEntries(
      more.map((id, at) => [
        id,
        every
          ? { ...windowTitle("Terminal", place), computer: named(at % 2 ? "Studio" : on) }
          : other
            ? { ...windowTitle("Code", ""), computer: named(at % 2 ? other : "Studio") }
            : windowTitle("Terminal", "Home"),
      ]),
    ),
  };
  return (
    <div className="app-root">
      <main className="matter-stage">
        <div className="matter-workspace">
          <WindowContents.Provider value={() => <Contents />}>
            <ShownWindow
              compact={false}
              keys={{}}
              id="quark:atlas"
              title={`${quark} · ${place} · ${on}`}
              titles={titles}
              tabs={alone ? ["quark:atlas"] : ["quark:atlas", "quark:atlas#2", ...more]}
              active
              inSight
              band={250}
              tiled
              zoomed={false}
              hidden={false}
              flashing={false}
              geometry={{ x: 12, y: 60, width, height: 500 }}
              sidebarCollapsed={false}
              sidebarWidth={undefined}
              endPanelCollapsed={false}
              endPanelWidth={undefined}
              back={undefined}
              quark="atlas"
              actions={actions}
            />
          </WindowContents.Provider>
        </div>
      </main>
    </div>
  );
}

/** The pane with its windows at `place`, the one in front on a computer
 * named `on`; `alone`, that window alone, its head a title and no tabs. */
export async function drawComputerTabs(
  place = "Home",
  on = "Mac",
  alone = false,
  more = 0,
  width = 466,
  quark = "Terminal",
  other?: string,
  every = false,
) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() =>
    root?.render(
      <TwoComputers
        place={place}
        on={on}
        alone={alone}
        more={more}
        width={width}
        quark={quark}
        other={other}
        every={every}
      />,
    ),
  );
  await surface(() => host?.querySelector(".floating-window-drag .window-title-quark") ?? null);
}

export function readComputerTabs() {
  // Whole: all of its words in sight, none of them hidden. Cut, whether it
  // ends in an ellipsis rather than mid-word.
  const shown = (part: Element | null | undefined) =>
    part
      ? {
          shown: part.clientWidth,
          whole:
            part.scrollWidth <= part.clientWidth && (!part.textContent || part.clientWidth > 0),
          ellipsis: getComputedStyle(part).textOverflow === "ellipsis",
        }
      : null;
  const tabs = [...(host?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => {
    const label = tab.querySelector(".window-group-tab-label");
    const on = tab.querySelector(".window-title-on");
    return {
      text: label?.textContent ?? "",
      width: label ? box(label).right - box(label).left : 0,
      // The computer's words, when the tab says them: read whole, inside the label.
      computer: on && label ? box(on).right <= box(label).right + 0.5 : null,
      selected: tab.getAttribute("aria-selected") === "true",
      quark: shown(tab.querySelector(".window-title-quark")),
      place: shown(tab.querySelector(".window-title-place")),
      on: shown(on),
      ...(() => {
        const icon = tab.querySelector(".window-tab-computer svg");
        const strip = tab.closest(".window-group-tabs");
        if (!icon || !strip) return { icon: false, inSight: false };
        const { left, right } = box(icon);
        return {
          // Its computer's icon, whole inside its tab.
          icon: right - left >= 12 && left >= box(tab).left - 0.5 && right <= box(tab).right + 0.5,
          // And inside what the strip shows before it is scrolled.
          inSight: left >= box(strip).left - 0.5 && right <= box(strip).right + 0.5,
        };
      })(),
    };
  });
  // The tab in front: how much of its quark, its place and its computer shows.
  const front = host?.querySelector(".floating-window-tab[data-selected]");
  const head = {
    quark: shown(front?.querySelector(".window-title-quark")),
    place: shown(front?.querySelector(".window-title-place")),
    computer: shown(front?.querySelector(".window-title-on")),
    // The words of the tab in front, what of them shows.
    words: shown(front?.querySelector(".window-group-tab-label, .floating-window-title")),
    // Room left after those words in their own head.
    gap: (() => {
      const words = front?.querySelector(".window-group-tab-label, .floating-window-title");
      const on = front?.querySelector(".window-title-on");
      return words && on ? box(words).right - box(on).right : null;
    })(),
  };
  const read = { tabs, head };
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
  return read;
}

Object.assign(window, {
  drawCompactHead,
  readCompactHead,
  drawComputerTabs,
  readComputerTabs,
});
