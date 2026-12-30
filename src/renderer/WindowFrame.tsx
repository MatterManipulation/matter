import { Tooltip } from "@matter/ui";
import {
  type CommandKeys,
  ComputerGlyph,
  DockSide,
  type WindowFrame as Frame,
  idOf,
  isInert,
  type LeadRow,
  type MenuRow,
  offOf,
  type PageHeads,
  type PageName,
  type ShownAsk,
  signOf,
  type WindowActs,
  WindowFrameContext,
} from "@matter/ui/host";
import type {
  CSSProperties,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { WindowRect } from "../sdk/windows.ts";
import { holdFocus } from "../ui/focus-back.ts";
import { Icon, type IconName } from "../ui/icons.tsx";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { WorkingDots } from "../ui/waiting.tsx";
import { AwayHeaderBadge } from "./AwayWindow.tsx";
import { HandHeads } from "./HandHead.tsx";
import { type ComputerChoice, ComputerName, ComputerNameBehind, TitleWords } from "./HeadParts.tsx";
import { type HeadPlace, HeadPlaceContext } from "./head-place.ts";
import { NavIcon } from "./nav-icon.tsx";
import { paneScroll, useHeadRoom } from "./pane-heads.ts";
import { CommandRegisterContext } from "./shortcuts/use-shortcuts.tsx";
import type { SpansLine } from "./spans-line.ts";
import { useTabStrip } from "./tab-strip.ts";
import { ROW_SYSTEM_GAP } from "./title-row.ts";
import type { SwapHandlers } from "./use-window-swap.ts";
import { WindowPill } from "./WindowPill.tsx";
import type { WindowId, WindowPage } from "./window-area.ts";
import { WINDOW_BAND } from "./window-bands.ts";
import {
  DEFAULT_WINDOW_RATIOS,
  type WindowDivider as Divider,
  type WindowSplit,
} from "./window-layout.ts";
import { titleText, type WindowTitle } from "./window-places.ts";
import { clamp, MIN_FLOATING_WINDOW_HEIGHT, MIN_FLOATING_WINDOW_WIDTH } from "./window-styles.ts";

/** The frame of a window that is drawn now; none when it's minimized or behind another's tab. */
export function windowFrame(id: string): HTMLElement | undefined {
  const frame = [...document.querySelectorAll<HTMLElement>("[data-window-id]")]
    .find((element) => element.dataset.windowId === id)
    ?.querySelector<HTMLElement>(":scope > .floating-window");
  return frame && !frame.hidden ? frame : undefined;
}

/** Animates a window's frame: its glass, and with it the layer over its web
 * pages, which the glass owns and is the window too. Cancelling the motion it
 * answers cancels both. */
export function animateWindow(
  frame: HTMLElement,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation {
  const motion = frame.animate(keyframes, options);
  const over = document
    .getElementById(frame.getAttribute("aria-owns") ?? "")
    ?.animate(keyframes, options);
  motion.addEventListener("cancel", () => over?.cancel());
  return motion;
}

/** A window's icon: one of Matter's own windows' glyphs, or its quark's. */
export function TitleIcon({ icon }: { icon: NonNullable<WindowTitle["icon"]> }) {
  return icon.kind === "matter" ? <NavIcon name={icon.window} /> : <QuarkIcon url={icon.url} />;
}

/** Puts the focus in a window drawn now, on its body, which holds it until
 * the person moves on: Tab goes from there into what the window shows. */
export function focusWindow(id: string): void {
  holdFocus(windowFrame(id)?.querySelector(":scope > .floating-window-body"));
}

/** Where a window's frame is on the page, in CSS pixels; nothing while none
 * of it shows (minimized, behind another window's tab, or under the first open). */
export function windowRect(id: string): WindowRect | undefined {
  const frame = windowFrame(id);
  if (!frame) return undefined;
  const { x, y, width, height } = frame.getBoundingClientRect();
  return { x, y, width, height };
}

const NO_ACTS: WindowActs = { actions: [], lead: undefined, more: [] };

function IconButton({
  icon,
  label,
  name = label,
  className,
  onClick,
}: {
  icon: IconName;
  label: string;
  name?: string;
  className: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <Tooltip label={label}>
      <button type="button" className={className} aria-label={name} onClick={onClick}>
        <Icon name={icon} />
      </button>
    </Tooltip>
  );
}

const DIVIDER_LABELS: Record<WindowSplit, string> = {
  tiles: "Resize columns",
  columns: "Resize columns",
  gridColumns: "Resize columns",
  threeColumnsLeft: "Resize left and middle columns",
  threeColumnsRight: "Resize middle and right columns",
  stack: "Resize stacked windows",
  gridLeft: "Resize left rows",
  gridRight: "Resize right rows",
};

/** The arrow keys that move a divider, and which way they move it. */
const DIVIDER_KEYS: Record<Divider["axis"], Partial<Record<string, -1 | 1>>> = {
  x: { ArrowLeft: -1, ArrowRight: 1 },
  y: { ArrowUp: -1, ArrowDown: 1 },
};

export function WindowDivider({
  divider,
  onRatio,
}: {
  divider: Divider;
  onRatio: (split: Divider["split"], value: number, fixed?: Divider["fixed"]) => void;
}) {
  const { axis, rect, split, ratio, min, max, length, fixed } = divider;
  // The pointer's position along the axis, and the ratio, when the drag began.
  const [drag, setDrag] = useState<{ from: number; ratio: number } | null>(null);
  const rows = axis === "y";
  const along = (event: ReactPointerEvent) => (rows ? event.clientY : event.clientX);
  const settle = (next: number) => onRatio(split, clamp(next, min, max), fixed);
  const release = () => setDrag(null);
  const grab = (event: ReactPointerEvent<HTMLHRElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ from: along(event), ratio });
  };
  return (
    <>
      {drag && <div className="window-resize-shield" data-axis={axis} />}
      <hr
        className="window-divider"
        data-axis={axis}
        data-dragging={drag ? true : undefined}
        tabIndex={0}
        aria-label={DIVIDER_LABELS[split]}
        aria-orientation={rows ? "horizontal" : "vertical"}
        aria-valuemin={Math.round(min * 100)}
        aria-valuemax={Math.round(max * 100)}
        aria-valuenow={Math.round(ratio * 100)}
        title={`Drag to resize · Double-click to reset · ${rows ? "↑ ↓" : "← →"}`}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        onPointerDown={grab}
        onPointerMove={(event) => {
          if (drag) settle(drag.ratio + (along(event) - drag.from) / length);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onDoubleClick={() => settle(DEFAULT_WINDOW_RATIOS[split])}
        onKeyDown={(event) => {
          const keys = DIVIDER_KEYS[axis];
          const way = Object.hasOwn(keys, event.key) ? keys[event.key] : undefined;
          if (!way && event.key !== "Home") return;
          event.preventDefault();
          settle(way ? ratio + way * (event.shiftKey ? 0.1 : 0.02) : DEFAULT_WINDOW_RATIOS[split]);
        }}
      />
    </>
  );
}

type Side = "n" | "s" | "w" | "e";
const SIDE_NAMES: Record<Side, string> = { n: "top", s: "bottom", w: "left", e: "right" };
/** A floating window's resize handles, edges then corners, each by the
 * sides it moves. */
const RESIZE_HANDLES: readonly (readonly Side[])[] = [
  ["n"],
  ["s"],
  ["w"],
  ["e"],
  ["n", "w"],
  ["n", "e"],
  ["s", "w"],
  ["s", "e"],
];
/** The small window's, which sits in the stage's bottom-right corner: it
 * grows up and left, and nothing of its frame lies over its page's
 * scrollbar, down the right edge and in that corner. */
const MINI_HANDLES: readonly (readonly Side[])[] = [["n"], ["w"], ["n", "w"]];

/** One axis of a resize: the size follows the dragged side, never under
 * `minimum`, and the opposite side stays where it was. */
function stretch(
  start: number,
  size: number,
  delta: number,
  dragged: "start" | "end" | undefined,
  minimum: number,
): [number, number] {
  const grown = dragged === "end" ? delta : dragged === "start" ? -delta : 0;
  const next = Math.max(minimum, size + grown);
  return [dragged === "start" ? start + size - next : start, next];
}

export interface WindowFrameProps {
  id: WindowId;
  title: string;
  /** Every window in its pane, this one among them; more than one shows as tabs. */
  tabs: WindowId[];
  /** Each tab's title, its quark's name kept whole where the place is cut. */
  titleOf: (id: WindowId) => WindowTitle;
  /** The keys of its view's commands, by command. */
  keys: Readonly<Record<string, CommandKeys>>;
  children: ReactNode;
  active: boolean;
  /** Seen: on screen with no window in front overlapping it (`windowView`). */
  inSight: boolean;
  /** Where it stacks among the windows (`windowBands`). */
  band: number;
  tiled: boolean;
  /** The small window, floating over the others: it moves and closes, and no more. */
  mini?: boolean;
  /** The one window, edge to edge, its head a pill in the title row
   * (`isCompact`, `WindowPill`), in the hand one of each of its pages
   * (`HandHeads`), and no Minimize or Focus. */
  compact: boolean;
  /** The page is in the hand (`useFrame`). */
  hand: boolean;
  /** The page it shows in the hand (`WindowArea.pages`). */
  page: WindowPage;
  /** Its Minimize, Focus and Close lead its header, before its title, as a
   * Mac window's lights do: off a Mac, where the system's own buttons sit at
   * the title row's end. On a Mac they end it, the lights being at the start. */
  buttonsFirst?: boolean;
  zoomed: boolean;
  hidden: boolean;
  /** A screenshot was just taken of it. */
  flashing: boolean;
  /** The person's Stop, while an agent records it: its frame says so. */
  recording?: (() => void) | undefined;
  geometry: WindowRect;
  /** Its header is in the title row: how far it keeps in from each side,
   * clear of what the row holds at its ends (`headerInsets`). */
  header?: { start: number; end: number } | undefined;
  /** Whether the person put the window's sidebar away, if it has one. */
  sidebarCollapsed: boolean;
  /** The width the person dragged its sidebar to, if they did. */
  sidebarWidth: number | undefined;
  endPanelCollapsed: boolean;
  endPanelWidth: number | undefined;
  /** Where the header's back arrow goes: the place its view names as its parent. */
  back?: { label: string; onBack: () => void };
  /** Some view of its quark names a parent, so it has a back arrow at times. */
  mayGoBack?: boolean | undefined;
  onPage: (page: WindowPage) => void;
  onGeometry: (value: WindowRect) => void;
  onFocus: () => void;
  /** Focus entered it while another window was in front. */
  onFocusEnter: () => void;
  onFocusTab: (id: WindowId) => void;
  onMinimize: () => void;
  onZoom: () => void;
  onClose: () => void;
  onCloseTab: (id: WindowId) => void;
  onSidebar: (collapsed: boolean) => void;
  onSidebarWidth: (width: number | undefined) => void;
  onEndPanel: (collapsed: boolean) => void;
  onEndPanelWidth: (width: number | undefined) => void;
  onAbout?: () => void;
  /** Shows the open windows, as holding the mark does (the hand's …). */
  onOpenWindows?: () => void;
  /** Its quark was made before the hand, whose list may say no pick: the
   * list's … has the way to the item (`HandHeads`), and its content's icon
   * buttons are narrower (form-primitives.css). */
  beforeHand?: boolean | undefined;
  /** Matter's conversation alone: the computer whose it shows, among those
   * connected, only while there is a choice: its title names it, and the name
   * opens them. */
  computer?: ComputerChoice;
  /** The computer this window shows when not this device's own (for in-chrome away status). */
  awayComputer?: string | undefined;
  /** Multi-computer quark status line, folded into the window chrome. */
  spans?: SpansLine | null | undefined;
  onOpenSpans?: ((computer: string) => void) | undefined;
  /** Moves a tiled window: its title dragged onto another pane, or Option
   * and an arrow, trades the two windows' places. */
  swap: SwapHandlers;
  /** Records the asks this window draws that the person can answer there,
   * until the returned function is called. */
  showAsks(window: WindowId, asks: readonly ShownAsk[]): () => void;
}

/** Registration and resize callbacks stay stable while the area changes. */
function useFramePanel(
  collapsed: boolean,
  width: number | undefined,
  onWidth: (width: number | undefined) => void,
  onCollapsed: (collapsed: boolean) => void,
  /** Where the focus goes as it closes: the header's toggle that opens it again. */
  toggle: () => HTMLElement | null | undefined,
  /** The page turns (a phone's): opened or closed either way up, it is so the other way. */
  turns = false,
) {
  const [count, setCount] = useState(0);
  const present = useCallback(() => {
    setCount((current) => current + 1);
    return () => setCount((current) => current - 1);
  }, []);
  // Each layout leases its narrow drawer: a nested layout leaving cannot
  // end another's. Drawer choices leave the remembered wide choice alone,
  // unless the page turns.
  const [narrowed, setNarrowed] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const narrow = useCallback(() => {
    setNarrowed((holders) => holders + 1);
    return () => setNarrowed((holders) => holders - 1);
  }, []);
  const isNarrow = narrowed > 0;
  // Wide again, the drawer is no more: the next narrow window starts shut.
  if (!isNarrow && !turns && drawerOpen) setDrawerOpen(false);
  const shut = isNarrow ? !drawerOpen : collapsed;
  const setShown = useCallback(
    (shown: boolean) => {
      if (shown === !shut) return;
      if (isNarrow || turns) setDrawerOpen(shown);
      if (!isNarrow || turns) onCollapsed(!shown);
    },
    [shut, isNarrow, turns, onCollapsed],
  );
  const show = useCallback(() => setShown(true), [setShown]);
  const resized = useRef(onWidth);
  resized.current = onWidth;
  const resize = useCallback((value: number | undefined) => resized.current(value), []);
  const closed = useRef(() => {});
  closed.current = () => {
    if (turns) onCollapsed(true);
    toggle()?.focus();
  };
  const close = useCallback(() => {
    setDrawerOpen(false);
    closed.current();
  }, []);
  const panel = useMemo(
    () => ({ collapsed, width, resize, show, close, present, narrow, drawerOpen }),
    [collapsed, width, resize, show, close, present, narrow, drawerOpen],
  );
  return { panel, present: count > 0, shut, showOrHide: () => setShown(shut) };
}

const pageHidden = (): boolean => document.hidden;
const watchPage = (changed: () => void) => {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
};

export function WindowFrame({
  id,
  title,
  tabs,
  titleOf,
  keys,
  children,
  active,
  inSight,
  band,
  tiled,
  mini = false,
  compact,
  hand,
  page: pageAt,
  buttonsFirst = false,
  zoomed,
  hidden,
  flashing,
  recording,
  geometry,
  header: inRow,
  sidebarCollapsed,
  sidebarWidth,
  endPanelCollapsed,
  endPanelWidth,
  back,
  mayGoBack = false,
  onPage,
  onGeometry,
  onFocus,
  onFocusEnter,
  onFocusTab,
  onMinimize,
  onZoom,
  onClose,
  onCloseTab,
  onSidebar,
  onSidebarWidth,
  onEndPanel,
  onEndPanelWidth,
  onAbout,
  onOpenWindows,
  beforeHand = false,
  computer,
  awayComputer,
  spans,
  onOpenSpans,
  swap,
  showAsks: reportAsks,
}: WindowFrameProps) {
  const register = useContext(CommandRegisterContext);
  const command = useCallback(
    (key: string, run: () => void) => register?.(id, key, run) ?? (() => {}),
    [register, id],
  );
  const keysOf = useCallback((key: string) => keys[key], [keys]);
  const header = useRef<HTMLElement>(null);
  /** A side's own toggle in the head, or the pill, whose sheet holds it. */
  const toggleOf = (side: string) =>
    header.current?.querySelector<HTMLElement>(`.${side}`) ??
    header.current?.querySelector<HTMLElement>(".window-pill-title");
  const sidebar = useFramePanel(sidebarCollapsed, sidebarWidth, onSidebarWidth, onSidebar, () =>
    toggleOf("floating-window-sidebar"),
  );
  const endSide = useFramePanel(
    endPanelCollapsed,
    endPanelWidth,
    onEndPanelWidth,
    onEndPanel,
    () => toggleOf("floating-window-end-panel"),
    compact,
  );
  const goTo = useRef(onPage);
  goTo.current = onPage;
  // In the hand it is one of the window's pages, kept with the others, so an
  // item opened there shows over it. Turned wide, it stays as it was left here.
  const endShows = pageAt === "end";
  const endPage = useMemo(
    () => ({
      ...endSide.panel,
      drawerOpen: endShows,
      show: () => {
        endSide.panel.show();
        goTo.current("end");
      },
      close: () => {
        endSide.panel.close();
        goTo.current("item");
      },
    }),
    [endShows, endSide.panel],
  );
  const endPanel = hand
    ? {
        ...endSide,
        panel: endPage,
        shut: !endShows,
        showOrHide: endShows ? endPage.close : endPage.show,
      }
    : endSide;
  // The view's acts, which the header shows beside the title, or the pill's
  // sheet. Kept out of the frame the view reads, so showing them draws the
  // header alone.
  // Each page of the hand has its own; those said outside one are the view's,
  // and so the item's.
  const [said, setSaid] = useState<Partial<Record<PageName, WindowActs>>>({});
  const showActions = useCallback((shown: WindowActs, page: PageName = "item") => {
    setSaid((current) => ({ ...current, [page]: shown }));
    return () =>
      setSaid((current) => (current[page] === shown ? { ...current, [page]: undefined } : current));
  }, []);
  const actsOf = (page: PageName) => said[page] ?? NO_ACTS;
  const acts = actsOf("item");
  const { actions } = acts;
  const [pages, setPages] = useState<PageHeads>();
  const showPages = useCallback((heads: PageHeads) => {
    setPages(heads);
    return () => setPages((current) => (current === heads ? undefined : current));
  }, []);
  // Where one of Matter's own windows is, which a compact window's pill says
  // after its name, with Back where that place is part of another.
  const [headPlace, setHeadPlace] = useState<HeadPlace>();
  const showPlace = useCallback((place: HeadPlace) => {
    setHeadPlace(place);
    return () => setHeadPlace((current) => (current === place ? undefined : current));
  }, []);
  const [docked, setDocked] = useState<readonly { page: PageName; lead: LeadRow }[]>([]);
  const showDockLead = useCallback((lead: LeadRow, page: PageName = "item") => {
    const dock = { page, lead };
    setDocked((now) => [...now, dock]);
    return () => setDocked((now) => now.filter((each) => each !== dock));
  }, []);
  const dockedOf = (page: PageName) =>
    docked.flatMap((each) => (each.page === page ? [each.lead] : []));
  // What a dialog of the view's holds, and where it is drawn: over the body
  // and under the header, above the window's web pages.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [sheets, setSheets] = useState<HTMLDivElement | null>(null);
  // Compact, a page or list scrolled under the head's row fades there, as a
  // conversation does (compact.css): whichever of the view's scrollers the
  // row is the top of, marked as it scrolls.
  useEffect(() => {
    // In the hand its pages' heads stand over them, not on them (`HandHead`).
    if (!compact || hand || !body) return;
    const scrolled = ({ target }: Event) => {
      if (!(target instanceof HTMLElement)) return;
      const under = target.getBoundingClientRect().top <= body.getBoundingClientRect().top + 1;
      if (under) target.dataset.underRow = target.scrollTop > 0 ? "scrolled" : "";
      else delete target.dataset.underRow;
    };
    body.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => body.removeEventListener("scroll", scrolled, { capture: true });
  }, [compact, hand, body]);
  const dialogs = useMemo(() => (body && sheets ? { body, layer: sheets } : null), [body, sheets]);
  // The asks the view draws where the person can answer them.
  const [asks, setAsks] = useState<readonly ShownAsk[]>([]);
  const showAsk = useCallback((ask: ShownAsk) => {
    setAsks((current) => [...current, ask]);
    return () => setAsks((current) => current.filter((each) => each !== ask));
  }, []);
  useLayoutEffect(
    () => (asks.length > 0 ? reportAsks(id, asks) : undefined),
    [reportAsks, id, asks],
  );
  const page = useMemo(
    () => ({
      at: pageAt === "list" ? ("list" as const) : ("item" as const),
      go: (to: WindowPage) => goTo.current(to),
    }),
    [pageAt],
  );
  // A phone locked, or in another app, shows no window.
  const away = useSyncExternalStore(watchPage, pageHidden) && hand;
  const frame = useMemo<Frame>(
    () => ({
      active,
      inSight: inSight && !away,
      compact,
      hand,
      page,
      showPages,
      command,
      keysOf,
      sidebar: sidebar.panel,
      endPanel: endPanel.panel,
      showActions,
      showDockLead,
      dialogs,
      showAsk,
    }),
    [
      active,
      inSight,
      away,
      compact,
      hand,
      page,
      showPages,
      command,
      keysOf,
      sidebar.panel,
      endPanel.panel,
      showActions,
      showDockLead,
      dialogs,
      showAsk,
    ],
  );
  // The move or resize under way: releasing ends it, as does the system
  // taking the pointer back, or the window going.
  const gesture = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => gesture.current?.(), []);
  /** Moves the floating window with the pointer, or resizes it when given
   * the sides a handle moves. */
  const startGesture = (
    event: ReactPointerEvent<HTMLButtonElement>,
    sides: readonly Side[] = [],
  ) => {
    if (tiled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const initial = { ...geometry, px: event.clientX, py: event.clientY };
    const dragged = (startSide: Side, endSide: Side) =>
      sides.includes(endSide) ? "end" : sides.includes(startSide) ? "start" : undefined;
    const move = (pointer: PointerEvent) => {
      const dx = pointer.clientX - initial.px;
      const dy = pointer.clientY - initial.py;
      if (sides.length === 0) {
        onGeometry({ ...geometry, x: initial.x + dx, y: initial.y + dy });
        return;
      }
      const [x, width] = stretch(
        initial.x,
        initial.width,
        dx,
        dragged("w", "e"),
        MIN_FLOATING_WINDOW_WIDTH,
      );
      const [y, height] = stretch(
        initial.y,
        initial.height,
        dy,
        dragged("n", "s"),
        MIN_FLOATING_WINDOW_HEIGHT,
      );
      onGeometry({ x, y, width, height });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      gesture.current = undefined;
    };
    gesture.current?.();
    gesture.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const grouped = tabs.length > 1;
  // The shown window's title moves it: a tiled one trades places with
  // another pane, a floating one follows the pointer.
  const mover = tiled
    ? {
        onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => swap.start(id, event),
        onPointerMove: swap.move,
        onPointerUp: swap.finish,
        onPointerCancel: swap.cancel,
        onLostPointerCapture: swap.cancel,
        "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown",
      }
    : { onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => startGesture(event) };
  const keyOnTab = (tabId: WindowId, event: KeyboardEvent<HTMLButtonElement>) => {
    if (tabId === id && tiled && event.altKey) {
      swap.keyDown(id, event);
      return;
    }
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!grouped || step === 0) return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(tabId) + step + tabs.length) % tabs.length];
    if (next) onFocusTab(next);
  };
  const [recordingOver, setRecordingOver] = useState<HTMLElement | null>(null);
  const strip = useTabStrip(tabs.indexOf(id), tabs.length, grouped, paneScroll, recordingOver);
  // What the head holds before its title and after it. Back keeps its place
  // while its window could have it, so it moves no tab as it comes and goes.
  const before = Number(sidebar.present) + Number(back !== undefined);
  // The quark's ?, apart from the controls after it (`floating-window-about`).
  const about = Number(onAbout !== undefined && !mini);
  const after = actions.length + Number(endPanel.present);
  const room = useHeadRoom(id, tabs, {
    before: before + Number(mayGoBack && back === undefined),
    about,
    after,
  });
  const zoomVerb = zoomed ? "Restore" : "Focus";
  // In the hand it fills the page, whatever height a keyboard leaves that.
  const box = hand
    ? { inset: 0 }
    : { left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height };
  const overId = useId();
  const glassRef = useRef<HTMLDivElement>(null);
  const shownTitle = titleOf(id);
  const awayBadge = (awayComputer !== undefined || spans != null) && (
    <AwayHeaderBadge
      computer={awayComputer}
      namesComputer={Boolean(computer || shownTitle.computer)}
      spans={spans}
      spansTitle={shownTitle.quark}
      onOpenComputer={onOpenSpans}
    />
  );
  const titles = (
    <div
      ref={strip}
      className={
        grouped
          ? "floating-window-titles window-group-tabs scrolling-tabs"
          : "floating-window-titles"
      }
      {...(grouped ? { role: "tablist", "aria-label": "Windows in this pane" } : {})}
    >
      {tabs.map((tabId) => {
        const shown = tabId === id;
        const tabParts = titleOf(tabId);
        const tabTitle = titleText(tabParts);
        // Matter's conversation's computer is the button after its title.
        const named = shown && !mini && computer !== undefined;
        // Its tab behind others says it in the same room.
        const namedBehind =
          !shown && tabId === "conversation" ? tabParts.computer?.name : undefined;
        const tab = (
          <button
            type="button"
            {...(grouped
              ? { role: "tab", "aria-selected": shown }
              : { "aria-label": tiled ? `${title} window` : `Move ${title} window` })}
            className={shown ? "floating-window-drag" : undefined}
            onClick={() => onFocusTab(tabId)}
            {...(shown ? mover : {})}
            onDoubleClick={shown && !mini ? onZoom : undefined}
            onKeyDown={(event) => keyOnTab(tabId, event)}
          >
            {/* Among tabs, each by its icon too: where titles are cut, two never read the same. */}
            {grouped && tabParts.icon && <TitleIcon icon={tabParts.icon} />}
            {/* Before the words, which give way: what tells two tabs of one quark apart. */}
            {grouped && tabParts.computer?.icon && (
              <span className="window-tab-computer" aria-hidden="true">
                <ComputerGlyph icon={tabParts.computer.icon} />
              </span>
            )}
            <TitleWords
              title={tabParts}
              className={grouped ? "window-group-tab-label" : "floating-window-title"}
              computer={!named && namedBehind === undefined}
            />
            {namedBehind !== undefined && <ComputerNameBehind name={namedBehind} />}
          </button>
        );
        return (
          <div
            key={tabId}
            className="floating-window-tab"
            role="presentation"
            data-selected={shown || undefined}
          >
            {/* A tab names itself in full where its title is cut short; a window's own
                title is already its name. */}
            {grouped ? <Tooltip label={tabTitle}>{tab}</Tooltip> : tab}
            {named && <ComputerName computer={computer} frame={frame} />}
            {shown && !grouped && awayBadge}
            {grouped && (
              <IconButton
                icon="close"
                className="window-group-tab-close"
                label="Close tab"
                name={`Close ${tabTitle} tab`}
                onClick={() => onCloseTab(tabId)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
  /** Room for `count` controls another window of the pane holds here, each
   * spaced as the control whose place it has. */
  const emptyControls = (count: number, place = "") =>
    Array.from({ length: Math.max(0, count) }, (_, at) => (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: they are alike and empty.
        key={`empty${place}${at}`}
        className={`floating-window-control floating-window-control--empty ${place}`}
        aria-hidden="true"
      />
    ));
  const actionButton = (action: MenuRow) => {
    if (action.kind === "choice" || action.kind === "submenu") return null;
    const { off, why } = offOf(action);
    const shortcut = action.keys && keysOf(action.keys.key);
    return (
      <Tooltip
        key={idOf(action)}
        label={why === undefined ? action.label : `${action.label} · ${why}`}
        {...(shortcut ? { shortcut } : {})}
      >
        <button
          type="button"
          className="floating-window-control floating-window-action"
          aria-label={action.label}
          aria-description={why}
          aria-pressed={action.pressed}
          aria-busy={action.busy}
          // Off with a reason it says it on hover, and at work it keeps the
          // focus: neither can a disabled button.
          aria-disabled={why !== undefined || action.busy || undefined}
          disabled={off && why === undefined}
          onClick={isInert(action) ? undefined : action.onSelect}
        >
          <span className="floating-window-action-icon" aria-hidden="true">
            {action.busy ? <WorkingDots /> : signOf(action)}
          </span>
        </button>
      </Tooltip>
    );
  };
  const endPanelToggle = endPanel.present && (
    <IconButton
      icon="endPanel"
      className="floating-window-control floating-window-end-panel"
      label={endPanel.shut ? "Show right panel" : "Hide right panel"}
      onClick={endPanel.showOrHide}
    />
  );
  // In the title row, and so in the recording itself.
  const recordingMark = recording && (
    <>
      <Tooltip label="Recording">
        <span className="floating-window-recording" role="status">
          <span className="floating-window-recording-label">Recording</span>
        </span>
      </Tooltip>
      <button
        type="button"
        className="floating-window-control floating-window-recording-stop"
        aria-label={`Stop recording ${title}`}
        onClick={recording}
      >
        Stop
      </button>
    </>
  );
  /** A compact window's pill: its title with its view's place in it (`useHeadPlace`). */
  const pillTitle = compact && headPlace ? { ...shownTitle, place: headPlace.place } : shownTitle;
  const minimize = !mini && (
    <IconButton
      icon="minimize"
      className="floating-window-control"
      label="Minimize"
      name={`Minimize ${title}`}
      onClick={onMinimize}
    />
  );
  const zoom = !mini && (
    <IconButton
      icon={zoomed ? "restore" : "focus"}
      className="floating-window-control"
      label={zoomVerb}
      name={`${zoomVerb} ${title}`}
      onClick={onZoom}
    />
  );
  const close = (
    <IconButton
      icon="close"
      className="floating-window-control floating-window-control--close"
      label="Close"
      name={`Close ${title}`}
      onClick={onClose}
    />
  );
  const controls = (
    <>
      {grouped && emptyControls(room.before - before, "floating-window-back")}
      {titles}
      {grouped && emptyControls(room.about - about, "floating-window-about")}
      {grouped && emptyControls(room.after - after)}
      {grouped && recordingMark ? (
        <div className="floating-window-recording-over">
          <div ref={setRecordingOver}>{recordingMark}</div>
        </div>
      ) : (
        recordingMark
      )}
      {grouped && awayBadge}
      {/* The quark's ?, then its view's acts and the right panel's toggle,
          one group of the page's panels beside the window's own buttons. */}
      {onAbout && !mini && (
        <IconButton
          icon="help"
          className="floating-window-control floating-window-about"
          label="About this quark"
          onClick={onAbout}
        />
      )}
      {actions.map(actionButton)}
      {endPanelToggle}
      {!buttonsFirst && (
        <>
          {minimize}
          {zoom}
          {close}
        </>
      )}
    </>
  );
  const glass = (
    <div
      ref={glassRef}
      role="dialog"
      aria-label={title}
      // Its dialogs and resize handles are drawn beside it, over its web
      // pages: they are this window's, for a screen reader and an agent's read.
      aria-owns={overId}
      hidden={hidden}
      className="floating-window"
      // The window the person is in, among the open ones.
      aria-current={active || undefined}
      data-tiled={tiled || undefined}
      data-system-end={(inRow && inRow.end > 0) || undefined}
      data-mini={mini || undefined}
      data-zoomed={zoomed || undefined}
      data-flash={flashing || undefined}
      data-recording={recording ? "" : undefined}
      onPointerDown={onFocus}
      onFocus={active ? undefined : onFocusEnter}
      style={{ ...box, zIndex: band }}
    >
      <header
        ref={header}
        className="floating-window-header"
        // In the title row, its empty part moves and zooms Matter's own window.
        data-title-row={inRow ? "" : undefined}
        style={
          inRow
            ? ({
                "--header-row-start": `${inRow.start}px`,
                "--header-row-end": `${inRow.end}px`,
                "--window-system-line": `${inRow.end - ROW_SYSTEM_GAP / 2}px`,
              } as CSSProperties)
            : undefined
        }
      >
        {hand ? (
          <HandHeads
            pages={pages}
            parts={pillTitle}
            placeOn={headPlace?.computer}
            back={(headPlace?.back ?? back)?.label}
            actsOf={actsOf}
            dockedOf={dockedOf}
            onEnd={endPanel.showOrHide}
            onItem={beforeHand ? () => onPage("item") : undefined}
            computer={computer}
            recording={recordingMark}
            glass={glassRef}
            frame={frame}
            awayComputer={awayComputer}
            spans={spans}
            onOpenSpans={onOpenSpans}
            onAbout={onAbout}
            onOpenWindows={onOpenWindows}
            onClose={onClose}
          />
        ) : compact ? (
          // Other windows are home's to list (`MatterMenu`): no tabs show.
          <WindowPill
            title={headPlace ? titleText(pillTitle) : title}
            parts={pillTitle}
            icon={shownTitle.icon && <TitleIcon icon={shownTitle.icon} />}
            computer={computer}
            sidebar={sidebar}
            endPanel={endPanel}
            back={headPlace?.back ?? back}
            acts={acts}
            docked={docked.map(({ lead }) => lead)}
            recording={recordingMark}
            glass={glassRef}
            frame={frame}
            awayComputer={awayComputer}
            spans={spans}
            onOpenSpans={onOpenSpans}
            onAbout={onAbout}
            onClose={onClose}
          />
        ) : (
          <>
            {buttonsFirst && (
              // In a Mac's order, as its window's lights are.
              <div className="floating-window-own">
                {close}
                {minimize}
                {zoom}
              </div>
            )}
            {sidebar.present && (
              <IconButton
                icon="sidebar"
                className="floating-window-control floating-window-sidebar"
                label={sidebar.shut ? "Show sidebar" : "Hide sidebar"}
                onClick={sidebar.showOrHide}
              />
            )}
            {back && (
              <IconButton
                icon="chevronLeft"
                className="floating-window-control floating-window-back"
                label={back.label}
                onClick={back.onBack}
              />
            )}
            {controls}
          </>
        )}
      </header>
      <WindowFrameContext.Provider value={frame}>
        <HeadPlaceContext value={showPlace}>
          <div
            ref={setBody}
            className="floating-window-body"
            data-before-hand={beforeHand ? "" : undefined}
          >
            <DockSide compact={compact}>{children}</DockSide>
          </div>
        </HeadPlaceContext>
      </WindowFrameContext.Provider>
    </div>
  );
  return (
    // One window, two boxes: its glass, and a layer for what is drawn over its
    // web pages, which stack between the two (`window-bands.ts`).
    <div className="floating-window-place" data-window-id={id}>
      {glass}
      <div
        id={overId}
        className="floating-window-over"
        hidden={hidden}
        style={{ ...box, zIndex: band + WINDOW_BAND.over }}
      >
        <div ref={setSheets} className="floating-window-sheets" />
        {!tiled &&
          (mini ? MINI_HANDLES : RESIZE_HANDLES).map((sides) => {
            const edge = sides.join("");
            const corner = sides.length > 1 ? " floating-window-handle--corner" : "";
            return (
              <button
                key={edge}
                type="button"
                tabIndex={-1}
                className={`floating-window-handle floating-window-handle--${edge}${corner}`}
                aria-label={`Resize from ${sides.map((side) => SIDE_NAMES[side]).join("-")}`}
                onPointerDown={(event) => {
                  onFocus();
                  startGesture(event, sides);
                }}
              />
            );
          })}
      </div>
    </div>
  );
}
