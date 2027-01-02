// A window's frame as a view under test meets it without Matter: its page
// compact or not, a phone's or not, in sight or not, its side panels, a foot on each side for a
// dock, a place for its dialogs, Back dismissal (`back`) scoped to the frame's
// own DOM boundary, and what the view said of itself (`WindowActions`,
// `WindowDock`, `useCommand`).
import type { MenuEntry, MenuGroups, WindowLead } from "@matter/ui";
import {
  DockSide,
  dismissTop,
  type LeadRow,
  type PageName,
  type WindowActs,
  type WindowFrame,
  WindowFrameContext,
} from "@matter/ui/host";
import {
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { CommandRef } from "../sdk/quark-commands.ts";

/** What the page's Back met on top: a layer it closed, one that won't close now, or none. */
export type Dismissed = "closed" | "held" | "none";

/** A view's actions as its window frame holds them. */
export interface TestFrameActions {
  readonly actions: readonly MenuEntry[];
  readonly lead: WindowLead | undefined;
  readonly more: MenuGroups;
  /** Its dock's lead, the last said. */
  readonly dock: WindowLead | undefined;
}

interface FrameState {
  readonly compact: boolean;
  readonly inSight: boolean;
  readonly endPanelOpen: boolean;
  /** The page is a phone's while it is compact (`useInHand`). */
  readonly hand: boolean;
  /** In the hand, the page under the end panel's. */
  readonly page: "list" | "item";
}

const NONE: WindowActs = { actions: [], lead: undefined, more: [] };
/** What of the frame stays the same as its state changes. */
type HeldFrame = Omit<
  WindowFrame,
  "compact" | "inSight" | "endPanel" | "dialogs" | "hand" | "page"
>;
/** A side in reach, which nothing puts away. */
const SIDE = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };

/** The frame, provided anew as its page turns, goes out of sight or toggles
 * its end panel, round its body and its dialogs' layer. */
function Frame({
  frame,
  subscribe,
  snapshot,
  showEndPanel,
  closeEndPanel,
  showPage,
  onBody,
  children,
}: {
  frame: HeldFrame;
  subscribe: (changed: () => void) => () => void;
  snapshot: () => FrameState;
  showEndPanel: () => void;
  closeEndPanel: () => void;
  showPage: (page: "list" | "item") => void;
  onBody: (element: HTMLElement | null) => void;
  children?: ReactNode;
}) {
  const { compact, inSight, endPanelOpen, page, ...state } = useSyncExternalStore(
    subscribe,
    snapshot,
  );
  const hand = compact && state.hand;
  // On the page itself too, as Matter marks it: its CSS and what is in no window read it there.
  useLayoutEffect(() => {
    if (!hand) return;
    document.documentElement.toggleAttribute("data-hand", true);
    return () => document.documentElement.removeAttribute("data-hand");
  }, [hand]);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const bodyRef = useCallback(
    (element: HTMLElement | null) => {
      setBody(element);
      onBody(element);
    },
    [onBody],
  );
  const value = useMemo(
    (): WindowFrame => ({
      ...frame,
      compact,
      inSight,
      hand,
      page: { at: page, go: showPage },
      endPanel: {
        ...SIDE,
        collapsed: !endPanelOpen,
        show: showEndPanel,
        close: closeEndPanel,
      },
      dialogs: body && layer ? { body, layer } : null,
    }),
    [
      frame,
      compact,
      inSight,
      hand,
      page,
      showPage,
      endPanelOpen,
      showEndPanel,
      closeEndPanel,
      body,
      layer,
    ],
  );
  return createElement(
    WindowFrameContext.Provider,
    { value },
    createElement("div", { ref: bodyRef }, createElement(DockSide, { compact, children })),
    createElement("div", { ref: setLayer }),
  );
}

/**
 * A window frame decorator for a view under test, on a compact page when
 * `compact`, on a phone when `hand` (compact and `useInHand`, a `SidebarLayout`
 * drawn as pages, at its list as its tile opens it), visible when `inSight`
 * (true by default), and with its end panel open when `endPanel` (true by
 * default, false in the hand, where it is a page over the item): `wrap(children)` decorates a window
 * element with this frame; `actions()` reads what the view declared via
 * `WindowActions` and `WindowDock`, in the hand on the page that shows; `setCompact`, `setInSight` and
 * `setEndPanel` update frame state; `runCommand(ref)` runs a `useCommand`
 * handler; `back()` triggers Back dismissal within the frame's own DOM
 * boundary, and in the hand returns from a page once nothing is on top of it. In a test, state changes and commands go in `act`.
 */
export function testFrame({
  hand = false,
  compact = hand,
  inSight = true,
  endPanel = !hand,
}: {
  readonly hand?: boolean;
  readonly compact?: boolean;
  readonly inSight?: boolean;
  readonly endPanel?: boolean;
} = {}) {
  let state: FrameState = {
    compact,
    inSight,
    endPanelOpen: endPanel,
    hand,
    // The end panel's page is over the item.
    page: hand && endPanel ? "item" : "list",
  };
  /** A `SidebarLayout` draws its pages in it now. */
  let paged = false;
  // In the hand each page says its own; what no page says is the view's, and so the item's.
  let acts: Partial<Record<PageName, WindowActs>> = {};
  let docks: readonly { readonly page: PageName; readonly lead: LeadRow }[] = [];
  let bodyEl: HTMLElement | null = null;
  const commands = new Map<string, () => void>();
  const heard = new Set<() => void>();
  const update = (patch: Partial<FrameState>) => {
    state = { ...state, ...patch };
    for (const hear of [...heard]) hear();
  };
  const showEndPanel = () => update({ endPanelOpen: true, page: "item" });
  const showPage = (page: "list" | "item") => update({ page, endPanelOpen: false });
  const closeEndPanel = () => update({ endPanelOpen: false });
  const onBody = (element: HTMLElement | null) => {
    bodyEl = element;
  };
  /** The page that shows: the item where the window has none. */
  const pageShown = (): PageName => {
    if (!paged || !state.hand || !state.compact) return "item";
    return state.endPanelOpen ? "end" : state.page;
  };
  /** Back once nothing is on top: from a page to the one under it. */
  const pageBack = (): Dismissed => {
    if (!paged || !state.hand || !state.compact || state.page === "list") return "none";
    if (state.endPanelOpen) closeEndPanel();
    else showPage("list");
    return "closed";
  };
  const frame: HeldFrame = {
    active: true,
    command: (key, run) => {
      commands.set(key, run);
      return () => {
        if (commands.get(key) === run) commands.delete(key);
      };
    },
    sidebar: SIDE,
    showPages: () => {
      paged = true;
      return () => {
        paged = false;
      };
    },
    showActions: (said, page = "item") => {
      acts = { ...acts, [page]: said };
      return () => {
        if (acts[page] === said) acts = { ...acts, [page]: undefined };
      };
    },
    showDockLead: (lead, page = "item") => {
      const dock = { page, lead };
      docks = [...docks, dock];
      return () => {
        docks = docks.filter((each) => each !== dock);
      };
    },
    showAsk: () => () => {},
  };
  const subscribe = (hear: () => void) => {
    heard.add(hear);
    return () => void heard.delete(hear);
  };
  return {
    wrap: (children: ReactNode): ReactElement =>
      createElement(
        Frame,
        {
          frame,
          subscribe,
          snapshot: () => state,
          showEndPanel,
          closeEndPanel,
          showPage,
          onBody,
        },
        children,
      ),
    actions: (): TestFrameActions => {
      const page = pageShown();
      const { actions, lead, more } = acts[page] ?? NONE;
      return {
        actions: actions as readonly MenuEntry[],
        lead: lead as WindowLead | undefined,
        more: more as MenuGroups,
        dock: docks.findLast((dock) => dock.page === page)?.lead as WindowLead | undefined,
      };
    },
    setCompact: (next: boolean): void => update({ compact: next }),
    setInSight: (next: boolean): void => update({ inSight: next }),
    setEndPanel: (open: boolean): void => (open ? showEndPanel() : closeEndPanel()),
    runCommand: (command: CommandRef<string, true>): void => commands.get(command.key)?.(),
    back: (): Dismissed => {
      const top = dismissTop(bodyEl);
      return top === "none" ? pageBack() : top;
    },
  };
}
