import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { askArrived } from "./asks-arriving.ts";
import type { CommandKeys } from "./command-keys.ts";
import type { IconName } from "./icons.tsx";
import type { MenuRow } from "./menu-level.tsx";

interface FramePanel {
  collapsed: boolean;
  /** Undefined uses the view's default width. */
  width: number | undefined;
  resize(width: number | undefined): void;
  /** Shows it through the header's action. */
  show?(): void;
  /** Puts it away while it is a drawer (`narrow`), as the header's toggle
   * does: a pick in it or a click beside it closes it so. Without it, it
   * stays open. */
  close?(): void;
  /** Held while the window is too narrow for it beside the main area: there
   * it is a drawer over the main area, `drawerOpen` or shut, starting shut,
   * and `collapsed`, the person's remembered choice, stays as it was for
   * when the window is wide again. Without it, an open sidebar lies over
   * the main area until put away. */
  narrow?(): () => void;
  drawerOpen?: boolean;
  /** Present until the returned function is called. */
  present(): () => void;
}

/** A lead act as its window has it (`WindowLead`). */
export type LeadRow = MenuRow & { readonly waiting?: boolean | undefined };
/** A view's acts as its window has them (`WindowActions`). */
export interface WindowActs {
  readonly actions: readonly MenuRow[];
  readonly lead: LeadRow | undefined;
  readonly more: readonly (readonly MenuRow[])[];
}

/** The pages of a window in the hand: its list, the item over it, and the end
 * panel over that. */
export type PageName = "list" | "item" | "end";
/** The place at each page's top where the window draws its head, and what the
 * end panel is called and its glyph (`SidebarLayout`). */
export interface PageHeads {
  readonly list: HTMLElement;
  readonly item: HTMLElement;
  readonly end:
    | { readonly at: HTMLElement; readonly label: string; readonly icon: IconName }
    | undefined;
}

/** The window a view is drawn in, as Matter's frame offers it to the kit:
 * whether the person is in it, its side panels, and its header's actions. Matter
 * provides it around every window; outside one (a quark's own tests) there is
 * none. It sits in `@matter/ui` because that is the module the shell and every
 * quark renderer share. */
export interface WindowFrame {
  /** Whether it is the window the person is in. */
  active: boolean;
  /** Whether what it shows is seen: on screen, in front in its pane, and
   * with no window in front of it overlapping it, on a phone that is not
   * locked or in another app (`useWindowInSight`). */
  inSight: boolean;
  /** The page is compact: this window fills it (`isCompact`, window-layout.ts). */
  compact?: boolean;
  /** The page is in the hand: compact, under a finger (`useInHand`). */
  hand?: boolean;
  /** Which page of the window shows in the hand, its list or the item over
   * it, and the way to the other. Kept with the window, at the desk too,
   * where nothing drawn reads it. */
  page?: { readonly at: "list" | "item"; go(to: "list" | "item"): void };
  /** Says the window draws its pages, whose heads go at `heads`, until the
   * returned function is called. */
  showPages?(heads: PageHeads): () => void;
  /** Registers a window command until its lease is released. */
  command(key: string, run: () => void): () => void;
  /** The keys that run the window's command `key` here (the person's own
   * choice, else its default), or none: `label` as the person reads them,
   * `keys` as `aria-keyshortcuts` says them. A menu shows them beside the
   * action the command does, a tooltip beside its control's name. Matter's
   * frame has it; a quark's test that draws its own frame may leave it out. */
  keysOf?(key: string): CommandKeys | undefined;
  sidebar: FramePanel;
  endPanel: FramePanel;
  /** Shows the view's acts in the header, or the pill's sheet, until the
   * returned function is called; in the hand, those of its `page`. */
  showActions(acts: WindowActs, page?: PageName): () => void;
  /** Says a dock of the window's has `lead` (`WindowDock`), until the returned
   * function is called: the title's dot is its too, in the hand that of its `page`. */
  showDockLead?(lead: LeadRow, page?: PageName): () => void;
  /** Where a dialog of this window goes, or null until the window is drawn:
   * it holds `body`, the window under its header, covering this window alone,
   * and is drawn in `layer`, over the body and over the window's web pages,
   * which stack above the body. */
  dialogs: { readonly body: HTMLElement; readonly layer: HTMLElement } | null;
  /** Says the window draws `ask` where the person can answer it, until the
   * returned function is called: while the window is in sight, Matter's
   * waiting card leaves it to the window. */
  showAsk(ask: ShownAsk): () => void;
}

/** One of an agent's approvals or questions, as a window draws it, or a
 * request Matter holds, by its ID; `computer`, the computer whose it is
 * where that isn't the window's (a conversation of another computer's drawn
 * inside it, as a helper started there opens in its parent's column). */
export type ShownAsk = (
  | { owner: ConversationAddress; kind: "approval" | "question"; id: string }
  | { kind: "confirmation"; id: string }
) & { computer?: string };

export const WindowFrameContext = createContext<WindowFrame | null>(null);

/** `useAsking`'s rule (`asking.ts`), for a card whose being seen is read already. */
export function useArrives(card: HTMLElement | null, seen: boolean) {
  // Outside a window (a quark's own tests) wherever it is drawn is in sight.
  const inSight = useContext(WindowFrameContext)?.inSight ?? true;
  const arrived = useRef(false);
  useLayoutEffect(() => {
    if (arrived.current || !seen || !inSight || !card) return;
    arrived.current = true;
    askArrived(card);
  }, [seen, inSight, card]);
}

/** Tells Matter's window that `ask` shows here, on `card`, while the person
 * can see it there, and that it asks them there (`useAsking`). */
export function useAskShown(ask: ShownAsk, card: HTMLElement | null) {
  const show = useContext(WindowFrameContext)?.showAsk;
  const seen = useSeen(card);
  useArrives(card, seen);
  // The ask by its value: a new object of the same one shows nothing anew.
  const said = JSON.stringify(ask);
  useLayoutEffect(
    () => (seen ? show?.(JSON.parse(said) as ShownAsk) : undefined),
    [seen, show, said],
  );
}

/** Whether the person can answer at `element`: drawn, not hidden (a
 * collapsed panel, a tab behind another, a card placed before it shows) and
 * not under a dialog (`inert`). Checked as its size changes and as any
 * `inert`, `hidden`, style or class on the page does, which every dialog and
 * panel sets and a quark's card may. Scrolling doesn't count: a card
 * scrolled past is a scroll away, and the waiting card popping up as the
 * person reads back would be noise. */
export function useSeen(element: HTMLElement | null): boolean {
  const [seen, setSeen] = useState(false);
  useLayoutEffect(() => {
    if (!element) return setSeen(false);
    const check = () =>
      setSeen(
        (element.checkVisibility?.({ visibilityProperty: true }) ?? true) &&
          element.closest("[inert]") === null,
      );
    check();
    const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(check);
    resized?.observe(element);
    const covered = new MutationObserver(check);
    covered.observe(element.ownerDocument.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "hidden", "style", "class"],
    });
    return () => {
      resized?.disconnect();
      covered.disconnect();
    };
  }, [element]);
  return seen;
}
