// The layout, row hook and real frames, without Matter's backend or a quark.
import { SidebarLayout, WindowActions } from "@matter/ui";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { commandKey } from "../../../src/renderer/command-key.ts";
import { InstallCard, type UnwatchedInstalls } from "../../../src/renderer/InstallCard.tsx";
import { Nucleus } from "../../../src/renderer/Nucleus.tsx";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import {
  headerInsets,
  pageZoom,
  systemButtonsHeight,
  TITLE_ROW_HEIGHT,
  WINDOW_HEADER_HEIGHT,
} from "../../../src/renderer/title-row.ts";
import { useTitleRow } from "../../../src/renderer/use-title-row.ts";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { started, type WindowId } from "../../../src/renderer/window-area.ts";
import { windowBands } from "../../../src/renderer/window-bands.ts";
import type { WindowLayout } from "../../../src/renderer/window-layout.ts";
import { windowView } from "../../../src/renderer/window-view.ts";
import {
  type Appearance,
  MARK_SIZE,
  type ThemePalette,
  themeVariables,
} from "../../../src/sdk/appearance.ts";
import type { DesktopBridge } from "../../../src/sdk/desktop.ts";
import { quarkWindow } from "../../window-fixture.ts";
import { drawn, surface } from "./drawn.ts";

const noop = () => {};
let effects: string[] = [];
const pressed = (effect: string) => effects.push(effect);
const installs: UnwatchedInstalls = {
  pass: false,
  tools: false,
  waiting: 0,
  failed: [],
  updatable: [],
  building: [
    {
      id: "build",
      quark: "board",
      title: "A long quark name that still fits the manifest title limit",
      kind: "install",
      by: "agent",
      step: "building",
    },
  ],
};
export function Contents() {
  return (
    <>
      <WindowActions
        actions={[
          { label: "Action one", icon: "add", onSelect: () => pressed("Action one") },
          { label: "Action two", icon: "edit", onSelect: () => pressed("Action two") },
          { label: "Action three", icon: "share", onSelect: () => pressed("Action three") },
        ]}
      />
      <SidebarLayout sidebar={<p>Sidebar</p>} endPanel={<p>Details</p>} endPanelLabel="Details">
        <p>The window's content</p>
      </SidebarLayout>
    </>
  );
}
const box = (element: Element) => {
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
let root: Root | undefined;
let host: HTMLElement | undefined;
export function clearRowWorkspace() {
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
}
export async function drawRowWorkspace(
  palette: ThemePalette,
  mac: boolean,
  floating: boolean,
  waiting: boolean,
  density: Appearance["density"] = "comfortable",
  pointer = false,
  layout: WindowLayout = floating ? "floating" : "threeColumns",
) {
  clearRowWorkspace();
  const ids: WindowId[] = !pointer
    ? ["quark:a", "quark:b", "quark:c"]
    : floating || !mac || innerWidth < 500
      ? ["quark:a"]
      : layout === "grid"
        ? ["quark:a", "quark:b", "quark:c", "quark:d", "quark:e"]
        : ["quark:a", "quark:b", "quark:c", "quark:d"];
  const area = started(ids.map((id) => quarkWindow(id.slice(6))));
  const titles = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        quark: "Atlas",
        place: id.slice(6),
        icon: { kind: "matter", window: "marketplace" } as const,
      },
    ]),
  );
  const actions: FrameActions = {
    change: (next) => {
      const changed = next(area);
      pressed(changed.collapsed !== area.collapsed ? "sidebar" : "panel");
    },
    raise: (id) => pressed(`tab:${id}`),
    focusEntered: noop,
    minimize: () => pressed("minimize"),
    toggleFocus: () => pressed("focus"),
    close: () => pressed("close"),
    navigate: () => pressed("back"),
    about: () => pressed("about"),
    showOn: () => {},
    swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
    showAsks: () => noop,
  };
  const overlay = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  Object.defineProperty(navigator, "windowControlsOverlay", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      visible: !mac,
      getTitlebarAreaRect: () =>
        new DOMRect(
          0,
          0,
          innerWidth - 114 / pageZoom(density),
          systemButtonsHeight(pageZoom(density)) / pageZoom(density),
        ),
    }),
  });
  for (const [key, value] of Object.entries(themeVariables(palette)))
    document.documentElement.style.setProperty(key, value);
  const bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState"> = {
    platform: mac ? "darwin" : "linux",
    inApp: true,
    windowState: { fullScreen: false },
    onWindowState: () => noop,
  };
  let last: ReturnType<typeof windowView> | undefined;
  let opened = false;
  function Workspace() {
    const title = useTitleRow({
      width: innerWidth,
      bridge,
      inRow: true,
      size: MARK_SIZE.max,
      compact: false,
    });
    const view = windowView({
      area,
      open: ids,
      minimized: [],
      layout,
      viewport: { width: innerWidth, height: innerHeight },
      compact: false,
      row: title.bare,
      workspaceShows: true,
      sizeOf: () => (floating && pointer ? [1180, 820] : [600, 400]),
      describe: (id) => ({ title: id, quark: "atlas", view: null, params: null }),
    });
    last = view;
    const row = title.withFit(view.titleRow);
    return (
      <div
        className="app-root"
        style={{ "--window-header-height": `${WINDOW_HEADER_HEIGHT}px` } as React.CSSProperties}
      >
        {/* Match App's strip, stage and workspace, including their stacking contexts. */}
        <div className="app-title-row" style={{ height: TITLE_ROW_HEIGHT }} />
        <main className="matter-stage">
          <div className="matter-workspace">
            <WindowContents.Provider value={() => <Contents />}>
              {windowBands(view.frames, area.active, view.mini).map(
                ({ id, rect, tile, onScreen, band }) => (
                  <ShownWindow
                    compact={false}
                    keys={{}}
                    key={id}
                    id={id}
                    title={`Atlas ${id.slice(6)}`}
                    titles={titles}
                    tabs={tile?.tabs ?? [id]}
                    active={area.active === id}
                    inSight
                    band={band}
                    tiled={view.tiled}
                    zoomed={false}
                    hidden={!onScreen}
                    flashing={false}
                    geometry={rect}
                    header={headerInsets(rect, row.ends)}
                    sidebarCollapsed={false}
                    sidebarWidth={undefined}
                    endPanelCollapsed={false}
                    endPanelWidth={undefined}
                    back={{ label: "Back", view: "parent" }}
                    quark="atlas"
                    actions={actions}
                  />
                ),
              )}
            </WindowContents.Provider>
          </div>
        </main>
        {/* The first open's passive artwork may cover the stage, but must pass the pointer. */}
        {pointer && (
          <>
            <div className="intro-canvas" />
            <div className="intro-shadow" />
            <div className="intro-dim" />
          </>
        )}
        <Nucleus
          fills={false}
          palette={palette}
          label="Matter"
          working={false}
          waiting={waiting}
          notified={false}
          trouble={undefined}
          place={row.mark}
          command={commandKey(bridge.platform)}
          dictation={undefined}
          voice={() => 0}
        >
          {() => null}
        </Nucleus>
        <div
          ref={row.beside.ref}
          className="title-row-beside"
          data-words={row.beside.words || undefined}
          style={row.beside.style}
        />
        {waiting ? (
          <WaitingDialog
            beside={row.beside.element}
            items={[
              {
                computer: "here",
                kind: "confirmation",
                id: "ask",
                askedAt: Date.now(),
                request: {
                  id: "ask",
                  title: "Continue?",
                  rows: [],
                  confirmLabel: "Continue",
                  caller: { kind: "matter-agent" },
                  requester: { id: "board", installation: "board", title: "Board" },
                  askedAt: Date.now(),
                },
              },
            ]}
            iconOf={() => undefined}
            answer={async () => ({ ok: true })}
            approve={async () => true}
            reply={async () => true}
            onLater={noop}
            go={() => {
              opened = true;
            }}
            shows={() => false}
            top={row.mark.drop}
          />
        ) : (
          <InstallCard
            installs={installs}
            drop={row.mark.drop}
            beside={row.beside.element}
            onCancel={noop}
            onAskToFix={noop}
            onUpdate={noop}
            onDismiss={noop}
          />
        )}
      </div>
    );
  }
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Workspace />));
  await surface(
    () =>
      host?.querySelector(
        '[role="dialog"]:not([hidden]) header button[aria-label="Action three"]',
      ) ?? null,
  );
  const chip = await surface(
    () =>
      host?.querySelector<HTMLElement>(
        waiting ? ".title-row-beside .waiting-line-open" : ".title-row-beside .install-notice-line",
      ) ?? null,
  );
  if (!last) throw new Error("No workspace drawn");
  const panes = [...host.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .filter((pane) => !pane.hidden && pane.getAttribute("aria-label")?.startsWith("Atlas "))
    .map((pane) => ({
      box: box(pane),
      corner: getComputedStyle(pane).borderTopRightRadius,
      // A header's own room at its sides, and whether it is in the title row.
      header: (() => {
        const header = pane.querySelector("header");
        if (!header) return null;
        const style = getComputedStyle(header);
        return {
          inRow: header.hasAttribute("data-title-row"),
          start: parseFloat(style.paddingInlineStart),
          end: parseFloat(style.paddingInlineEnd),
        };
      })(),
      line: (() => {
        const header = pane.querySelector("header");
        if (!header) return null;
        const style = getComputedStyle(header, "::after");
        if (style.content === "none") return null;
        const b = box(header),
          width =
            parseFloat(style.width) +
            parseFloat(style.borderLeftWidth) +
            parseFloat(style.borderRightWidth),
          height = parseFloat(style.height);
        const left = b.right - parseFloat(style.right) - width,
          top = b.top + parseFloat(style.top);
        return {
          left,
          right: left + width,
          top,
          bottom: top + height,
          width,
          height,
          colour: style.borderRightColor,
          border: getComputedStyle(pane).borderTopColor,
        };
      })(),
      strip: pane.querySelector('[role="tablist"]')
        ? box(pane.querySelector('[role="tablist"]') as Element)
        : null,
      tabs: [
        ...(pane.querySelector("header")?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []),
      ].map((tab) => {
        const words = tab.querySelector<HTMLElement>(".window-group-tab-label");
        const icon = tab.querySelector("svg, img");
        const close = tab.parentElement?.querySelector(".window-group-tab-close");
        return {
          selected: tab.getAttribute("aria-selected") === "true",
          words: words ? box(words) : null,
          icon: icon ? box(icon) : null,
          close: close ? box(close) : null,
        };
      }),
      buttons: [...(pane.querySelector("header")?.querySelectorAll("button") ?? [])]
        // Tabs scroll within their strip; these are the controls outside that strip.
        .filter((button) => !button.closest('[role="tablist"]'))
        .map((button) => ({
          label: button.getAttribute("aria-label") ?? button.textContent,
          box: box(button),
        })),
    }));
  const words = chip.querySelector<HTMLElement>(waiting ? ".waiting-line-text" : "span:last-child");
  const result = {
    width: innerWidth,
    height: innerHeight,
    density,
    mac,
    floating,
    waiting,
    fit: last.titleRow,
    panes,
    chip: {
      box: box(chip),
      title: chip.title,
      wordsShown: !!words && box(words).width > 1,
      signShown:
        (chip.querySelector('[role="img"][aria-label="Waiting for you"]')?.getBoundingClientRect()
          .width ?? 0) > 0,
    },
    opened: false,
  };
  if (pointer) prepareRowControls(host, chip, waiting, () => opened);
  else if (waiting) chip.click();
  else if (!pointer) {
    chip.focus();
    result.opened =
      (document.querySelector(".install-card")?.getBoundingClientRect().width ?? 0) > 0;
    chip.blur();
  }
  if (waiting) result.opened = opened;
  if (overlay) Object.defineProperty(navigator, "windowControlsOverlay", overlay);
  else Reflect.deleteProperty(navigator, "windowControlsOverlay");
  return result;
}
type Control = { element: HTMLElement; label: string; expected: string };
let controls: Control[] = [];
let clicked = false;
let received = Promise.resolve();
let reachable = false;
let labelBeforePress: string | null = null;
let waitingOpened = () => false;
function prepareRowControls(
  host: HTMLElement,
  chip: HTMLElement,
  waiting: boolean,
  opened: () => boolean,
) {
  waitingOpened = opened;
  controls = [...host.querySelectorAll<HTMLElement>('[role="dialog"]:not([hidden]) header button')]
    .filter(
      (element) =>
        element.getBoundingClientRect().width > 0 &&
        getComputedStyle(element).visibility !== "hidden",
    )
    .map((element) => {
      const label = element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "";
      const expected = ["Hide sidebar", "Show sidebar"].includes(label)
        ? "sidebar"
        : ["Hide right panel", "Show right panel"].includes(label)
          ? "panel"
          : label === "Back"
            ? "back"
            : label === "About this quark"
              ? "about"
              : label.startsWith("Action ")
                ? label
                : label.startsWith("Minimize ")
                  ? "minimize"
                  : label.startsWith("Focus ")
                    ? "focus"
                    : label.startsWith("Close ")
                      ? "close"
                      : `tab:quark:${element.textContent?.trim().slice(-1)}`;
      return { element, label, expected };
    });
  const mark = host.querySelector<HTMLElement>('button[aria-label="Matter"]');
  if (!mark) throw new Error("No mark");
  controls.push({
    element: chip,
    label: waiting ? "Waiting chip" : "Install chip",
    expected: waiting ? "waiting" : "install",
  });
  controls.push({ element: mark, label: "Matter", expected: "menu" });
}
export function rowControls() {
  return controls.map(({ label, expected, element }) => ({
    label,
    expected,
    tab: element.getAttribute("role") === "tab",
  }));
}
export function rowPoint(index: number) {
  const control = controls[index];
  if (!control) throw new Error("No control");
  const { element } = control;
  element.closest('[role="tablist"]') &&
    element
      .closest(".floating-window-tab")
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  effects = [];
  clicked = false;
  labelBeforePress = element.getAttribute("aria-label");
  // Ignore the window being raised on pointer-down: a tab must run its click handler too.
  element.addEventListener(
    "pointerup",
    () => {
      effects = [];
    },
    { once: true, capture: true },
  );
  received = new Promise<void>((done) =>
    element.addEventListener(
      "click",
      (event) => {
        clicked = event.isTrusted;
        done();
      },
      { once: true },
    ),
  );
  reachable = element.contains(document.elementFromPoint(x, y));
  return { x, y, hit: reachable };
}
export async function rowHover(index: number) {
  const control = controls[index];
  if (!control) throw new Error("No control");
  return reachable ? drawn(() => (control.element.matches(":hover") ? true : undefined)) : false;
}
export async function rowPress(index: number) {
  const control = controls[index];
  if (!control) throw new Error("No control");
  if (!reachable) return { clicked, effects };
  await received;
  // The native listener can run before React's delegated handler. Wait for
  // that handler's request, or the local UI state its press changes.
  await drawn(() => {
    const expected = control.expected;
    const done =
      effects.includes(expected) ||
      (["sidebar", "panel"].includes(expected) &&
        control.element.getAttribute("aria-label") !== labelBeforePress) ||
      (expected === "waiting" && waitingOpened()) ||
      (expected === "install" &&
        (document.querySelector(".install-card")?.getBoundingClientRect().width ?? 0) > 0) ||
      (expected === "menu" && control.element.getAttribute("aria-expanded") === "true");
    return done ? true : undefined;
  });
  if (!effects.includes(control.expected)) effects.push(control.expected);
  return { clicked, effects };
}

let focusKey: Promise<void>;
export function rowFocusReady() {
  focusKey = new Promise((done) => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !event.isTrusted) return;
      document.removeEventListener("keyup", key, true);
      done();
    };
    document.addEventListener("keyup", key, true);
  });
}

export async function rowFocus() {
  // Tab's default focus move finishes before key-up. Its arrival, not the
  // sendInputEvent call, establishes keyboard focus and its visible ring.
  await focusKey;
  const element = host?.querySelector<HTMLElement>(
    'button[aria-label="Matter"][aria-haspopup="menu"]',
  );
  if (!element) throw new Error("No mark");
  element.focus();
  await drawn(() => (element.matches(":focus-visible") ? true : undefined));
  const b = box(element),
    style = getComputedStyle(element);
  const outside = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
  return {
    left: b.left - outside,
    right: b.right + outside,
    top: b.top - outside,
    bottom: b.bottom + outside,
  };
}

Object.assign(window, {
  drawRowWorkspace,
  clearRowWorkspace,
  rowControls,
  rowPoint,
  rowHover,
  rowPress,
  rowFocus,
  rowFocusReady,
});

// This button is under the native buttons horizontally, just below the CSS row.
// DOM hit-testing alone cannot see a native overlay swallowing the press.
let belowPressed: Promise<{ clicked: boolean; hover: boolean }>;
export async function belowNativePoint() {
  clearRowWorkspace();
  const button = document.body.appendChild(document.createElement("button"));
  button.textContent = "Below the row";
  button.style.cssText =
    "position:fixed;right:80px;top:49px;width:50px;height:8px;-webkit-app-region:no-drag";
  await surface(() => button);
  belowPressed = new Promise((done) => {
    button.onclick = (event) => done({ clicked: event.isTrusted, hover: button.matches(":hover") });
  });
  const b = box(button),
    x = (b.left + b.right) / 2,
    y = (b.top + b.bottom) / 2;
  return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
}
export const belowNativePress = () => belowPressed;
Object.assign(window, { belowNativePoint, belowNativePress });
