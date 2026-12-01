import type { CommandKeys, WindowLocation } from "@matter/ui/host";
import * as Equal from "effect/Equal";
import { createContext, memo, type ReactNode, useContext } from "react";
import type { Computer } from "../contract/computers.ts";
import type { WindowRect } from "../sdk/windows.ts";
import { QuarkOnScreen } from "./SeenQuarks.tsx";
import type { SpansLine } from "./spans-line.ts";
import type { SwapHandlers } from "./use-window-swap.ts";
import { WindowBoundary } from "./WindowBoundary.tsx";
import { WindowFrame } from "./WindowFrame.tsx";
import {
  moved,
  type WindowArea,
  type WindowId,
  withEndPanel,
  withEndPanelWidth,
  withSidebar,
  withSidebarWidth,
} from "./window-area.ts";
import type { WindowTitle } from "./window-places.ts";

/** What a window's frame does to the window area, each the same function for
 * the page's life, acting on the area as it is when called. */
export interface WindowActions {
  change(next: (current: WindowArea) => WindowArea): void;
  raise(id: WindowId): void;
  /** Focus entered it while another window was in front. */
  focusEntered(id: WindowId): void;
  minimize(id: WindowId): void;
  toggleFocus(id: WindowId): void;
  close(id: WindowId): void;
  navigate(id: WindowId, next: WindowLocation): void;
  /** Opens a quark's overview in Settings. */
  about(quark: string): void;
  /** Shows another computer's Matter conversation in Matter's conversation's window. */
  showOn(id: WindowId, computer: string): void;
  /** Opens a quark's own window on another computer (from a multi-computer spans badge). */
  openThere?(quark: string, computer: string): void;
  swap: SwapHandlers;
  showAsks: Parameters<typeof WindowFrame>[0]["showAsks"];
}

interface ShownWindowProps {
  id: WindowId;
  title: string;
  /** Its pane's tabs, itself alone when it shares none, and each one's title in its parts. */
  tabs: WindowId[];
  titles: Readonly<Record<string, WindowTitle>>;
  active: boolean;
  /** Seen: on screen with no window in front overlapping it (`windowView`). */
  inSight: boolean;
  /** Where it stacks, its web pages with it (`window-bands.ts`). */
  band: number;
  tiled: boolean;
  /** The small window, which moves and closes and no more. */
  mini?: boolean;
  /** The one window, edge to edge, its head a pill in the title row (`isCompact`). */
  compact: boolean;
  /** Its own buttons lead its header (`WindowFrame`). */
  buttonsFirst?: boolean;
  zoomed: boolean;
  hidden: boolean;
  flashing: boolean;
  /** The person's Stop, while an agent records it. */
  recording?: (() => void) | undefined;
  geometry: WindowRect;
  /** Its header's insets, while it is in the title row. */
  header?: { start: number; end: number } | undefined;
  sidebarCollapsed: boolean;
  sidebarWidth: number | undefined;
  endPanelCollapsed: boolean;
  endPanelWidth: number | undefined;
  /** The view its own names as its parent, which the header's back arrow goes to. */
  back: { label: string; view: string } | undefined;
  /** Some view of its quark names a parent: Back keeps its place among tabs. */
  mayGoBack?: boolean | undefined;
  /** Its quark, whose overview its ? opens; none for Matter's own windows
   * and another computer's quarks. */
  quark: string | undefined;
  /** The computer it is of (`WindowArea.computers`): shown for another, its
   * body draws afresh. None for a window of no computer. */
  owner?: string | undefined;
  /** Matter's conversation's alone: the computers connected, while that is
   * more than one, the one whose it shows and this app's own: its title names
   * the one and opens them. */
  computers?:
    | {
        readonly on: string;
        readonly here: string | undefined;
        readonly choices: readonly Pick<Computer, "id" | "name">[];
      }
    | undefined;
  /** The computer this window shows when not this device's own (for in-chrome away status). */
  awayComputer?: string | undefined;
  /** Multi-computer quark status line, folded into the window chrome. */
  spans?: SpansLine | null | undefined;
  /** The quark ID to open on another computer from `spans.opens`. */
  spansQuark?: string | undefined;
  /** The keys of its view's commands, by command (`useShortcuts`' `keysOf`). */
  keys: Readonly<Record<string, CommandKeys>>;
  actions: WindowActions;
}

/** What each open window shows, by its ID, as the page draws it now. */
export const WindowContents = createContext<(id: WindowId) => ReactNode>(() => null);

/** A window's content, drawn again whenever the page draws: its parts decide
 * for themselves whether anything of theirs changed. */
function WindowBody({ id }: { id: WindowId }) {
  return useContext(WindowContents)(id);
}

/**
 * One open window: its frame and what it shows. Every prop is a value or a
 * function that stays the same while the window does, so its frame is drawn
 * again only when something of this window changed, never for another
 * window, another quark or a push of Matter's state (`same` compares values,
 * a pane's tabs and a rectangle among them, by what they say).
 */
export const ShownWindow = memo(function ShownWindow({
  id,
  titles,
  back,
  quark,
  owner,
  computers,
  awayComputer,
  spans,
  spansQuark,
  actions,
  ...shown
}: ShownWindowProps) {
  return (
    <QuarkOnScreen id={quark} onScreen={!shown.hidden}>
      <WindowFrame
        id={id}
        {...shown}
        awayComputer={awayComputer}
        spans={spans}
        onOpenSpans={
          spansQuark ? (computer) => actions.openThere?.(spansQuark, computer) : undefined
        }
        titleOf={(tab) => titles[tab] ?? { quark: "" }}
        onGeometry={(next) => actions.change((current) => moved(current, id, next))}
        onFocus={() => actions.raise(id)}
        onFocusEnter={() => actions.focusEntered(id)}
        onFocusTab={actions.raise}
        onMinimize={() => actions.minimize(id)}
        onZoom={() => actions.toggleFocus(id)}
        onClose={() => actions.close(id)}
        onCloseTab={actions.close}
        onAbout={quark ? () => actions.about(quark) : undefined}
        {...(computers
          ? {
              computer: {
                value: computers.on,
                options: computers.choices.map(({ id, name }) => ({
                  value: id,
                  label: name,
                  here: id === computers.here,
                })),
                onChange: (computer: string) => actions.showOn(id, computer),
              },
            }
          : {})}
        swap={actions.swap}
        showAsks={actions.showAsks}
        onSidebar={(collapsed) => actions.change((current) => withSidebar(current, id, collapsed))}
        onSidebarWidth={(width) =>
          actions.change((current) => withSidebarWidth(current, id, width))
        }
        onEndPanel={(collapsed) =>
          actions.change((current) => withEndPanel(current, id, collapsed))
        }
        onEndPanelWidth={(width) =>
          actions.change((current) => withEndPanelWidth(current, id, width))
        }
        {...(back
          ? {
              back: {
                label: back.label,
                onBack: () => actions.navigate(id, { view: back.view, params: {} }),
              },
            }
          : {})}
      >
        <WindowBoundary
          id={id}
          owner={owner}
          name={titles[id]?.quark || "This window"}
          onClose={() => actions.close(id)}
        >
          <WindowBody id={id} />
        </WindowBoundary>
      </WindowFrame>
    </QuarkOnScreen>
  );
}, same);

function same(before: ShownWindowProps, now: ShownWindowProps): boolean {
  const keys = Object.keys(now) as (keyof ShownWindowProps)[];
  return (
    keys.length === Object.keys(before).length &&
    keys.every((key) => Equal.equals(before[key], now[key]))
  );
}
