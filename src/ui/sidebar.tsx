import {
  type CSSProperties,
  createContext,
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  Suspense,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { QuarkConversationTarget } from "../sdk/conversations.ts";
import { useFinger } from "./conversation/use-finger.ts";
import { DockSide } from "./dock-foot.tsx";
import { useEscapeLayer } from "./escape-core.ts";
import { useEscapeToClose } from "./escape-stack.ts";
import { holdFocus, moveFocus } from "./focus-back.ts";
import { type LeadRow, type PageName, type WindowActs, WindowFrameContext } from "./frame.tsx";
import type { IconName } from "./icons.tsx";
import { WindowRouteContext } from "./location.tsx";
import { pageMotion } from "./page-motion.ts";
import { QuarkScopeContext } from "./scope.tsx";
import {
  END_PANEL_LEAST,
  fitPanelWidth,
  isEndNarrow,
  isNarrow,
  SIDEBAR_LEAST,
  sidebarGeometry,
} from "./sidebar-geometry.ts";
import { WebPagesContext } from "./web-pages.ts";
import { useWindowList } from "./window-list.ts";

/** An arrow key moves the edge this far, with Shift four times as far. */
const KEY_STEP = 16;

/** Where the focus goes on the page a drawer's pick shows: its heading, when
 * the page lets it take the focus, else its first control, else the page
 * itself. What is in a conversation's words is an answer's, not the page's,
 * and what is in its head is the window's. */
const PAGE_HEADING = ":is(h1, h2, h3)[tabindex]:not([role='log'] *, .matter-page-head *)";
const FOCUSABLE =
  ":is(input, select, textarea, button, a[href], [tabindex]:not([tabindex='-1'])):not([role='log'] *, .matter-page-head *)";

/** Gives the page the focus, scrolling nothing: what the person sees of it
 * stays. Under a finger a field isn't given it: that would raise the keyboard. */
function focusPage(page: HTMLElement | null, finger: boolean) {
  const found =
    page?.querySelector<HTMLElement>(PAGE_HEADING) ?? page?.querySelector<HTMLElement>(FOCUSABLE);
  if (!found || (finger && found.matches("input, textarea"))) holdFocus(page);
  else moveFocus(found, { preventScroll: true });
}

/** Width of an element, following it as it resizes, and measured before
 * the first paint so a narrow window opens narrow, with nothing sliding;
 * unmeasured, and without ResizeObserver (jsdom), it is infinite. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const laidOut = element.getBoundingClientRect().width;
    if (laidOut > 0) setWidth(Math.ceil(laidOut));
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setWidth(
          Math.max(0, Math.ceil(entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width)),
        );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** What a press may leave the focus on, for when its page is back. */
const PRESSED = ":is(button, a[href], [tabindex])";
/** What a list marks as the thing shown, where it takes the focus: a tab's
 * plain word, marked too, doesn't. */
const MARKED = `${PRESSED}[aria-current]`;

/** Whether `element` is drawn where the person can see it: not in a window
 * put away, nor under home, which hides the windows. */
const isSeen = (element: Element | null) =>
  element?.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true;

/** What a page of the hand reads as its window's frame: in sight only while
 * the page is, and its acts and the conversations it draws said as its own.
 * Elsewhere the frame as it is. */
function PageFrame({
  page,
  shown,
  children,
}: {
  page: PageName | undefined;
  shown: boolean;
  children: ReactNode;
}) {
  const frame = useContext(WindowFrameContext);
  const showActions = frame?.showActions;
  const showDockLead = frame?.showDockLead;
  const said = useMemo(
    () =>
      page && {
        showActions: (acts: WindowActs) => showActions?.(acts, page) ?? (() => {}),
        showDockLead: (lead: LeadRow) => showDockLead?.(lead, page) ?? (() => {}),
        // Its window has one list: a layout inside a page is drawn in it.
        showPages: undefined,
      },
    [page, showActions, showDockLead],
  );
  const value = useMemo(
    () => (frame && said ? { ...frame, ...said, inSight: frame.inSight && shown } : frame),
    [frame, said, shown],
  );
  const route = useContext(WindowRouteContext);
  const routed = useMemo(
    () =>
      route?.drawn && page
        ? {
            ...route,
            drawn: (conversation: QuarkConversationTarget) =>
              route.drawn?.(conversation, page) ?? (() => {}),
          }
        : route,
    [route, page],
  );
  return (
    <WindowFrameContext.Provider value={value}>
      <WindowRouteContext.Provider value={routed}>{children}</WindowRouteContext.Provider>
    </WindowFrameContext.Provider>
  );
}

/**
 * A layout's pages in the hand: its list (0), the item over it (1), the end
 * panel over that (2), `at` as the window keeps it. Each stays mounted; as
 * `at` changes the motion goes there and the focus with it: forward to the
 * page, back to what was pressed on the page returned to, else its marked row.
 */
function useHandPages({
  hand,
  at,
  layout,
  list,
  item,
  end,
  finger,
  go,
}: {
  hand: boolean;
  at: number;
  layout: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLDivElement | null>;
  item: RefObject<HTMLDivElement | null>;
  end: RefObject<HTMLElement | null>;
  finger: boolean;
  go(to: number): void;
}) {
  const shown = useRef<number | undefined>(undefined);
  /** How fast a finger let go of the pages, for the motion its landing starts. */
  const speed = useRef(0);
  const landed = useRef((_to: number, _speed: number) => {});
  const [motion] = useState(() => {
    const boxed = (words: HTMLElement | null) =>
      words?.parentElement ? { box: words.parentElement, words } : undefined;
    return pageMotion(
      () => layout.current,
      () => [
        boxed(list.current),
        boxed(item.current),
        end.current ? { box: end.current } : undefined,
      ],
      (to, fast) => landed.current(to, fast),
    );
  });
  landed.current = (to, fast) => {
    if (to === shown.current) return motion.settle(to, fast);
    speed.current = fast;
    go(to);
  };
  const pressed = useRef<HTMLElement | null>(null);
  const left = useRef<(HTMLElement | null)[]>([]);
  useLayoutEffect(() => {
    const around = layout.current;
    if (!hand || !around) return;
    const press = ({ target }: Event) => {
      pressed.current = target instanceof Element ? target.closest<HTMLElement>(PRESSED) : null;
    };
    around.addEventListener("click", press, true);
    return () => around.removeEventListener("click", press, true);
  }, [hand, layout]);
  const focus = useEffectEvent((from: number) => {
    const pages = [list.current, item.current, end.current];
    const page = pages[at] ?? null;
    const held = document.activeElement;
    left.current[from] = pages[from]?.contains(pressed.current) ? pressed.current : null;
    // Only a focus the pages had, or none: a dialog's stays its own.
    const theirs =
      !held ||
      held === document.body ||
      layout.current?.contains(held) ||
      held.contains(layout.current);
    if (!page || !theirs) return;
    if (at > from) return focusPage(page, finger);
    const was = left.current[at];
    const back = was?.isConnected ? was : page.querySelector<HTMLElement>(MARKED);
    if (back) moveFocus(back, { preventScroll: true });
    else holdFocus(page);
  });
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = hand ? at : undefined;
    const fast = speed.current;
    speed.current = 0;
    if (!hand || from === undefined || !isSeen(layout.current)) return motion.put(at);
    if (from === at) return;
    motion.settle(at, fast);
    focus(from);
  }, [hand, at, motion, layout]);
  return motion;
}

/** What a `SidebarLayout` says to what it draws (`useSidebar`). */
export interface Sidebar {
  /** The sidebar isn't drawn whole: put away, a rail, or a drawer that is shut. */
  readonly collapsed: boolean;
  /** The end panel is put away, or there is none. */
  readonly endPanelCollapsed: boolean;
  /** Shows this layout's end panel as its header does. Already shown, or
   * without an end panel, it does nothing. The person puts it away. */
  readonly showEndPanel: () => void;
  /** Says the person picked a place in the sidebar's navigation: a drawer
   * lying over the page is put away and the focus goes on to the page; in the
   * hand the item's page comes over the list. Beside the page it does nothing.
   * A pick that never says so leaves a drawer open, and the list. */
  readonly picked: () => void;
  /** In the hand, returns to the list, as Back does: for a view whose item
   * was closed or deleted under it. At the list, and elsewhere, it does nothing. */
  readonly showList: () => void;
}

const SidebarContext = createContext<Sidebar>({
  collapsed: false,
  endPanelCollapsed: true,
  showEndPanel: () => {},
  picked: () => {},
  showList: () => {},
});

/** The nearest `SidebarLayout`'s sides and actions. Outside one, the sidebar
 * reads as shown, the end panel as absent, and the actions do nothing. */
export const useSidebar = (): Sidebar => useContext(SidebarContext);

type SidebarLayoutProps = {
  sidebar: ReactNode;
  rail?: ReactNode;
  width?: number;
  endPanelWidth?: number;
  children: ReactNode;
} & (
  | { endPanel: ReactNode; endPanelLabel: string; endPanelIcon?: IconName }
  | { endPanel?: never; endPanelLabel?: never; endPanelIcon?: never }
);

/**
 * A sidebar before `children` and, given an `endPanel`, an inspector after
 * them, each as wide as its given width until the person drags its edge.
 * In Matter's window, the title row carries the buttons that put each away
 * and bring it back, and the window remembers that and the chosen widths.
 * Put away, a side is out of reach of the pointer, the keyboard and assistive
 * technology; given a `rail`, the sidebar shows that instead, as narrow as
 * it is: the sidebar at a glance, still usable. The end panel disappears
 * entirely. No column is drawn narrower than it reads (`sidebarGeometry`):
 * in a window too narrow for the sidebar beside the main content and the end
 * panel shown, the sidebar starts put away and opens over the content as a
 * drawer, the person's choice coming back as the window widens; too narrow
 * for the main content and the end panel, the panel is a drawer too, shut
 * until opened, so the main content shows first: one at a time. On a compact
 * page the sidebar's drawer covers the whole of the layout. Either
 * drawer opened takes the focus, and Escape in it or a click beside it puts
 * it away. Covered, the content is out of reach, and cut where
 * a panel lies, so a web page there, which Matter draws above the window,
 * stays under the panel; the end panel's title-row button puts it away to
 * reach the content again. In the hand there are no drawers, whatever the
 * room: the sidebar, the content and the end panel are pages, each filling
 * the window, one pushed over the other (`useHandPages`), and Back returns
 * from each; `endPanelIcon` is the glyph the item's head has for the end panel. When the window shows the same quark on another
 * computer, at the same source, the sidebar stays as it was (its scroll, what
 * it folded, what is typed in it) and the content and the end panel are drawn
 * anew for that computer. Each waits on what it reads by itself, so the
 * sidebar shows meanwhile. Outside a Matter frame (a quark's own tests), both
 * sides stay open with local widths.
 */
export function SidebarLayout({
  sidebar,
  rail,
  width = 180,
  endPanel,
  endPanelLabel,
  endPanelIcon = "endPanel",
  endPanelWidth = 280,
  children,
}: SidebarLayoutProps) {
  const frame = useContext(WindowFrameContext);
  const finger = useFinger();
  const pages = useContext(WebPagesContext);
  /** The quark's installation the window draws: the page and the panel beside
   * it are drawn anew for another computer's, while the sidebar stays. */
  const run = useContext(QuarkScopeContext)?.installation;
  const compact = frame?.compact === true;
  // Its pages, which the window keeps: a layout inside one of them has none.
  const showPages = frame?.hand ? frame.showPages : undefined;
  const hand = showPages !== undefined && frame?.page !== undefined;
  /** Where the focus is, in this window's own terms: in a web page, it is at
   * the place showing that page. */
  const focusAt = useEffectEvent(() => pages?.focused() ?? document.activeElement);
  const present = frame?.sidebar.present;
  const presentEnd = frame?.endPanel.present;
  const hasEndPanel = endPanel !== undefined && endPanel !== null && endPanel !== false;
  useLayoutEffect(() => present?.(), [present]);
  useLayoutEffect(() => (hasEndPanel ? presentEnd?.() : undefined), [presentEnd, hasEndPanel]);
  const [ownWidth, setOwnWidth] = useState<number>();
  const [ownEndWidth, setOwnEndWidth] = useState<number>();
  const layout = useRef<HTMLDivElement>(null);
  const sidebarElement = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const room = useElementWidth(layout);
  const measuredRail = useElementWidth(sidebarElement);
  // Until its width is known it is drawn as if wide, and measuring it lays
  // that out: what its width then says it is (shut, too narrow) is how it
  // opened, so nothing slides into it. Once that is laid out, it eases again.
  const measured = Number.isFinite(room);
  const [settled, setSettled] = useState(false);
  useLayoutEffect(() => {
    if (!measured || settled) return;
    void layout.current?.getBoundingClientRect();
    setSettled(true);
  }, [measured, settled]);
  // Too narrow for the main area beside the end panel, the window draws the
  // panel as a drawer that starts shut, so the main area shows first, leaving
  // the person's own choice as it was.
  // In the hand it is a page, shut until opened as that drawer is.
  const endNarrow = hasEndPanel && (hand || isEndNarrow(room));
  const endNarrowed = frame?.endPanel.narrow;
  useLayoutEffect(() => (endNarrow ? endNarrowed?.() : undefined), [endNarrow, endNarrowed]);
  const endDrawer = endNarrow && endNarrowed !== undefined;
  const endCollapsed = endDrawer
    ? !frame?.endPanel.drawerOpen
    : (frame?.endPanel.collapsed ?? false);
  // Too narrow for the sidebar beside the main area and an end panel beside
  // it, the window draws the sidebar as a drawer that starts shut, leaving
  // the person's own choice as it was.
  const narrow = !hand && isNarrow(room, hasEndPanel && !endCollapsed && !endDrawer);
  const narrowed = frame?.sidebar.narrow;
  useLayoutEffect(() => (narrow ? narrowed?.() : undefined), [narrow, narrowed]);
  const collapsed =
    !hand &&
    (narrow && narrowed ? !frame?.sidebar.drawerOpen : (frame?.sidebar.collapsed ?? false));
  const railed = collapsed && rail !== undefined;
  const sizes = sidebarGeometry({
    room,
    fills: compact,
    sidebar: {
      width: (frame ? frame.sidebar.width : ownWidth) ?? width,
      collapsed,
      railWidth: railed ? (Number.isFinite(measuredRail) ? measuredRail : SIDEBAR_LEAST) : 0,
    },
    endPanel: hasEndPanel
      ? {
          width: (frame ? frame.endPanel.width : ownEndWidth) ?? endPanelWidth,
          collapsed: endCollapsed,
          drawer: endDrawer,
        }
      : undefined,
  });
  const covering = !hand && hasEndPanel && !endCollapsed && sizes.overlay;
  // An open sidebar too wide to sit beside the main area lies over it, as
  // the end panel does, until the person puts it away.
  const startCovering = !hand && sizes.startOverlay && !railed;
  // On a compact page it covers the whole layout, the end panel too.
  const whole = startCovering && compact;
  useLayoutEffect(() => {
    if (covering && main.current?.contains(focusAt())) panel.current?.focus();
  }, [covering]);
  // A drawer the person opens takes the focus; one shut as the window
  // narrowed while the focus was in it gives the focus to the page, which
  // shows in its place.
  const endDrawerOpen = !hand && endDrawer && !endCollapsed;
  const focusInPanel = useRef(false);
  const shutWithFocus = useEffectEvent(() => {
    const held = focusAt();
    const lost = held === null || held === document.body;
    if (!(panel.current?.contains(held) || (lost && focusInPanel.current))) return;
    focusInPanel.current = false;
    focusPage(main.current, finger);
  });
  useLayoutEffect(() => {
    if (endDrawerOpen) panel.current?.focus();
    else if (endDrawer && !hand) shutWithFocus();
  }, [endDrawer, endDrawerOpen, hand]);
  // Lying over the main area, it takes the focus when the person opens it,
  // and otherwise only a focus nothing in particular holds: the page's, which
  // it covers, or the window's own, which Matter gives a window it opens.
  // Every other stays: the header's, the end panel's, a dialog's.
  const takeFocus = useEffectEvent((opened: boolean) => {
    const held = focusAt();
    const around = layout.current;
    if (!startCovering || !held || !around) return;
    const page = main.current?.contains(held);
    const wholeWindow = held.contains(around) && frame?.dialogs?.body.contains(held);
    if (opened || page || wholeWindow) sidebarElement.current?.focus();
  });
  useLayoutEffect(() => {
    if (startCovering) takeFocus(false);
  }, [startCovering]);
  useLayoutEffect(() => {
    if (!collapsed) takeFocus(true);
  }, [collapsed]);
  // Lying over the main area, it is a drawer: a pick its navigation says
  // it made (`useSidebar().picked`), a click beside it or Escape puts it
  // away, as the header's toggle does (which takes the focus), and after a
  // pick or a click the focus goes on to the page. Anything else pressed in
  // it is an action, which leaves the drawer open and the focus on it, so a
  // card it opens gives the focus back there. Beside the main area nothing
  // of this happens.
  const close = startCovering ? frame?.sidebar.close : undefined;
  const toPage = useRef(false);
  const putAway = () => {
    toPage.current = true;
    close?.();
  };
  useEscapeLayer(
    () => close?.(),
    close !== undefined,
    // Pressed in it, which has the focus from its window as it opens: a
    // dialog open in the window keeps its own Escape.
    () => sidebarElement.current,
    { root: whole },
  );
  const endShown = hasEndPanel && !endCollapsed;
  const at = frame?.page?.at === "list" ? 0 : endShown ? 2 : 1;
  const go = (to: number) => {
    if (to === 0) frame?.page?.go("list");
    else if (to === 2) frame?.endPanel.show?.();
    else if (at === 2) frame?.endPanel.close?.();
    else frame?.page?.go("item");
  };
  const motion = useHandPages({
    hand,
    at,
    layout,
    list: sidebarElement,
    item: main,
    end: panel,
    finger,
    go,
  });
  const listHead = useRef<HTMLDivElement>(null);
  const itemHead = useRef<HTMLDivElement>(null);
  const endHead = useRef<HTMLDivElement>(null);
  const endLabel = hasEndPanel ? (endPanelLabel ?? "") : undefined;
  useLayoutEffect(() => {
    if (!hand || !listHead.current || !itemHead.current) return;
    return showPages?.({
      list: listHead.current,
      item: itemHead.current,
      end:
        endLabel !== undefined && endHead.current
          ? { at: endHead.current, label: endLabel, icon: endPanelIcon }
          : undefined,
    });
  }, [hand, showPages, endLabel, endPanelIcon]);
  // Covering the page it is the window's root for Back, shown or put away.
  useWindowList(
    () => layout.current,
    hand || (compact && narrow && narrowed !== undefined && !railed),
    () =>
      hand
        ? {
            shown: at === 0,
            show: () => go(0),
            over: at === 2 ? () => go(1) : undefined,
            pages: motion,
          }
        : { shown: whole, show: () => frame?.sidebar.show?.() },
  );
  // The end panel's drawer: Escape in it, or a click beside it, puts it away.
  const closeEnd = endDrawerOpen ? frame?.endPanel.close : undefined;
  useEscapeToClose(
    () => closeEnd?.(),
    closeEnd !== undefined,
    () => panel.current,
  );
  const dismiss = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // Beside a drawer is the page it covers, or the layout itself where the
    // page is inert and lets the click through.
    const beside = target === event.currentTarget || main.current?.contains(target);
    if (closeEnd && beside) closeEnd();
    if (close && beside) putAway();
  };
  const said: Sidebar = {
    collapsed: hand ? at !== 0 : collapsed || railed,
    endPanelCollapsed: !hasEndPanel || endCollapsed,
    showEndPanel: () => {
      if (hasEndPanel) frame?.endPanel.show?.();
    },
    picked: () => {
      if (hand) go(1);
      else if (close) putAway();
    },
    showList: () => {
      if (hand && at !== 0) go(0);
    },
  };
  useLayoutEffect(() => {
    if (startCovering || !toPage.current) return;
    toPage.current = false;
    focusPage(main.current, finger);
  }, [startCovering, finger]);
  return (
    <SidebarContext.Provider value={said}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it hears the clicks beside its drawers, to put them away; nothing is pressed on the layout itself */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape puts a drawer away (`useEscapeToClose`) */}
      <div
        ref={layout}
        className="matter-sidebar-layout"
        data-pages={hand || undefined}
        onClick={close || closeEnd ? dismiss : undefined}
        data-collapsed={(collapsed && !railed) || undefined}
        data-railed={railed || undefined}
        data-end-overlay={(!hand && sizes.overlay) || undefined}
        data-start-overlay={startCovering || undefined}
        data-start-whole={whole || undefined}
        data-settling={!settled || undefined}
        style={
          {
            "--matter-sidebar-width": `${sizes.sidebarWidth}px`,
            "--matter-end-panel-width": `${sizes.endPanelWidth}px`,
            "--matter-end-panel-space":
              hasEndPanel && !endCollapsed && !sizes.overlay ? `${sizes.endPanelWidth}px` : "0px",
          } as CSSProperties
        }
      >
        <div className="matter-page">
          <div
            ref={sidebarElement}
            className="matter-sidebar"
            inert={hand ? at !== 0 : collapsed && !railed}
            tabIndex={startCovering ? -1 : undefined}
          >
            {hand && <div ref={listHead} className="matter-page-head" />}
            <PageFrame page={hand ? "list" : undefined} shown={at === 0}>
              <DockSide compact={compact}>
                <div className="matter-sidebar-inner">{railed ? rail : sidebar}</div>
              </DockSide>
            </PageFrame>
          </div>
        </div>
        <div className="matter-page">
          <div
            ref={main}
            className="matter-sidebar-main"
            inert={hand ? at !== 1 : covering || startCovering}
            style={
              covering || startCovering
                ? {
                    clipPath: `inset(0px ${covering ? sizes.endPanelWidth : 0}px 0px ${startCovering ? sizes.sidebarWidth : 0}px)`,
                  }
                : undefined
            }
          >
            {hand && <div ref={itemHead} className="matter-page-head" />}
            <PageFrame page={hand ? "item" : undefined} shown={at === 1}>
              <DockSide compact={compact}>
                <Fragment key={run}>
                  <Suspense fallback={null}>{children}</Suspense>
                </Fragment>
              </DockSide>
            </PageFrame>
          </div>
        </div>
        {hasEndPanel && (
          <section
            ref={panel}
            aria-label={endPanelLabel}
            tabIndex={-1}
            className="matter-end-panel"
            hidden={!hand && endCollapsed}
            inert={hand ? at !== 2 : whole}
            // Cut as the main area is, so a web page in it stays under the sidebar.
            style={whole ? { clipPath: `inset(0px 0px 0px ${sizes.sidebarWidth}px)` } : undefined}
            // Where the focus was, for when the panel shuts under it: a blur to
            // nothing, as hiding it gives, leaves it there.
            onFocus={() => {
              focusInPanel.current = true;
            }}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !panel.current?.contains(event.relatedTarget)
              )
                focusInPanel.current = false;
            }}
          >
            {hand && <div ref={endHead} className="matter-page-head" />}
            <PageFrame page={hand ? "end" : undefined} shown={at === 2}>
              <DockSide compact={compact}>
                <div className="matter-end-panel-inner">
                  <Fragment key={run}>
                    <Suspense fallback={null}>{endPanel}</Suspense>
                  </Fragment>
                </div>
              </DockSide>
            </PageFrame>
          </section>
        )}
        {/* Covering the whole layout, it has nothing to drag. */}
        {!hand && !collapsed && !whole && (
          <ResizeEdge
            side="start"
            least={SIDEBAR_LEAST}
            width={sizes.sidebarWidth}
            most={sizes.sidebarMost}
            resize={frame ? frame.sidebar.resize : setOwnWidth}
          />
        )}
        {/* Lying over the main area, the panel has all of it: nothing to drag. */}
        {!hand && hasEndPanel && !endCollapsed && !sizes.overlay && (
          <ResizeEdge
            side="end"
            least={END_PANEL_LEAST}
            width={sizes.endPanelWidth}
            most={sizes.endPanelMost}
            resize={frame ? frame.endPanel.resize : setOwnEndWidth}
          />
        )}
      </div>
    </SidebarContext.Provider>
  );
}

function ResizeEdge({
  side,
  least,
  width,
  most,
  resize,
}: {
  side: "start" | "end";
  /** The least its side is drawn at. */
  least: number;
  width: number;
  most: number;
  resize(width: number | undefined): void;
}) {
  const [drag, setDrag] = useState<{ from: number; width: number } | null>(null);
  const release = () => setDrag(null);
  const direction = side === "start" ? 1 : -1;
  const grab = (event: ReactPointerEvent<HTMLHRElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ from: event.clientX, width });
  };
  return (
    <hr
      className="matter-sidebar-edge"
      data-side={side}
      data-resizing={drag ? true : undefined}
      tabIndex={0}
      aria-label={side === "start" ? "Resize sidebar" : "Resize right panel"}
      aria-orientation="vertical"
      aria-valuemin={Math.min(least, most)}
      aria-valuemax={most}
      aria-valuenow={width}
      title="Drag to resize · Double-click to reset · ← →"
      onPointerDown={grab}
      onPointerMove={(event) => {
        if (drag)
          resize(fitPanelWidth(drag.width + direction * (event.clientX - drag.from), most, least));
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onDoubleClick={() => resize(undefined)}
      onKeyDown={(event) => {
        const way = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        if (!way && event.key !== "Home") return;
        event.preventDefault();
        resize(
          way
            ? fitPanelWidth(
                width + direction * way * KEY_STEP * (event.shiftKey ? 4 : 1),
                most,
                least,
              )
            : undefined,
        );
      }}
    />
  );
}
