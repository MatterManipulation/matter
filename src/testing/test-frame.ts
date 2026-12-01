// A window's frame as a view under test meets it without Matter: its page
// compact or not, in sight or not, its side panels, a foot on each side for a
// dock, a place for its dialogs, Back dismissal (`back`) scoped to the frame's
// own DOM boundary, and what the view said of itself (`WindowActions`,
// `WindowDock`, `useCommand`).
import type { MenuEntry, MenuGroups, WindowLead } from "@matter/ui";
import {
  DockSide,
  dismissTop,
  type LeadRow,
  type WindowActs,
  type WindowFrame,
  WindowFrameContext,
} from "@matter/ui/host";
import {
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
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
}

const NONE: WindowActs = { actions: [], lead: undefined, more: [] };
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
  onBody,
  children,
}: {
  frame: Omit<WindowFrame, "compact" | "inSight" | "endPanel" | "dialogs">;
  subscribe: (changed: () => void) => () => void;
  snapshot: () => FrameState;
  showEndPanel: () => void;
  closeEndPanel: () => void;
  onBody: (element: HTMLElement | null) => void;
  children?: ReactNode;
}) {
  const { compact, inSight, endPanelOpen } = useSyncExternalStore(subscribe, snapshot);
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
      endPanel: {
        ...SIDE,
        collapsed: !endPanelOpen,
        show: showEndPanel,
        close: closeEndPanel,
      },
      dialogs: body && layer ? { body, layer } : null,
    }),
    [frame, compact, inSight, endPanelOpen, showEndPanel, closeEndPanel, body, layer],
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
 * `compact`, visible when `inSight` (true by default), and with its end panel
 * open when `endPanel` (true by default): `wrap(children)` decorates a window
 * element with this frame; `actions()` reads what the view declared via
 * `WindowActions` and `WindowDock`; `setCompact`, `setInSight` and
 * `setEndPanel` update frame state; `runCommand(ref)` runs a `useCommand`
 * handler; `back()` triggers Back dismissal within the frame's own DOM
 * boundary. In a test, state changes and commands go in `act`.
 */
export function testFrame({
  compact = false,
  inSight = true,
  endPanel = true,
}: {
  readonly compact?: boolean;
  readonly inSight?: boolean;
  readonly endPanel?: boolean;
} = {}) {
  let state: FrameState = { compact, inSight, endPanelOpen: endPanel };
  let acts = NONE;
  let docks: readonly LeadRow[] = [];
  let bodyEl: HTMLElement | null = null;
  const commands = new Map<string, () => void>();
  const heard = new Set<() => void>();
  const update = (patch: Partial<FrameState>) => {
    state = { ...state, ...patch };
    for (const hear of [...heard]) hear();
  };
  const showEndPanel = () => update({ endPanelOpen: true });
  const closeEndPanel = () => update({ endPanelOpen: false });
  const onBody = (element: HTMLElement | null) => {
    bodyEl = element;
  };
  const frame: Omit<WindowFrame, "compact" | "inSight" | "endPanel" | "dialogs"> = {
    active: true,
    command: (key, run) => {
      commands.set(key, run);
      return () => {
        if (commands.get(key) === run) commands.delete(key);
      };
    },
    sidebar: SIDE,
    showActions: (said) => {
      acts = said;
      return () => {
        if (acts === said) acts = NONE;
      };
    },
    showDockLead: (lead) => {
      docks = [...docks, lead];
      return () => {
        docks = docks.filter((each) => each !== lead);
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
          onBody,
        },
        children,
      ),
    actions: (): TestFrameActions => ({
      actions: acts.actions as readonly MenuEntry[],
      lead: acts.lead as WindowLead | undefined,
      more: acts.more as MenuGroups,
      dock: docks.at(-1) as WindowLead | undefined,
    }),
    setCompact: (next: boolean): void => update({ compact: next }),
    setInSight: (next: boolean): void => update({ inSight: next }),
    setEndPanel: (open: boolean): void => update({ endPanelOpen: open }),
    runCommand: (command: CommandRef<string, true>): void => commands.get(command.key)?.(),
    back: (): Dismissed => dismissTop(bodyEl),
  };
}
