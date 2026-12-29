// Matter's menu of actions for a thing (a row, a tab, a pane), drawn by
// Matter: groups with a hairline between them, submenus, keys at a row's
// end. One definition opens three ways: a right click on the thing, at the
// pointer; its button, under the button; the Menu key or Shift+F10 on the
// focused thing. It is drawn in its window's layer, over the window's web
// pages, and stays inside the window. In the hand its button and a finger held
// on the thing open it as the one sheet (`sheet.tsx`).
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  type TouchEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { CommandKeys } from "./command-keys.ts";
import { useEscapeToClose } from "./escape-stack.ts";
import { focusBack } from "./focus-back.ts";
import { WindowFrameContext } from "./frame.tsx";
import { useHand } from "./hand.ts";
import { holdFrom } from "./hold.ts";
import type { IconName } from "./icons.tsx";
import { MenuLevel } from "./menu-level.tsx";
import { placeAt, placeMenu, screenBounds } from "./menu-placement.ts";
import { drawnFrom, within } from "./popover.ts";
import { Sheet, useSheets } from "./sheet.tsx";

/** How far a menu under its button keeps from it. */
const BUTTON_GAP = 4;

/** Every action of a menu has a sign, or none has. */
export interface Signed {
  /** Its sign, faint at the row's start. */
  readonly icon: IconName;
}
interface Plain {
  readonly icon?: undefined;
}
export type Sign = Signed | Plain;

interface Entry {
  readonly label: string;
  /** What it is while its words change ("Run", then "Stop"), so the focus and
   * an open submenu stay its own: its label where it gives none. */
  readonly id?: string | undefined;
  /** Greyed and passed over by the keys; a reason is its second line. */
  readonly disabled?: boolean | string | undefined;
}

/** An action: what choosing it does, once the menu has closed. */
export type MenuAction<S extends Sign = Plain> = Entry &
  S & {
    readonly kind?: "action";
    readonly onSelect: () => void;
    /** A quieter second line, where the words alone don't say what it does. */
    readonly detail?: string | undefined;
    /** It removes or ends something: drawn in the danger colour. */
    readonly danger?: boolean | undefined;
    /** The quark's window command that does the same (from `defineCommands`):
     * its keys show at the row's end. */
    readonly keys?: { readonly key: string; readonly window: true } | undefined;
    /** The act itself is under way, as its press started it: it says so, and
     * a press on it does nothing. A page that only reads is never busy: the
     * act is off, or as last read. */
    readonly busy?: boolean | undefined;
    /** A toggle's state: on, it shows checked, or pressed in the title. */
    readonly pressed?: boolean | undefined;
  };

/** One of a one-of choice, checked where it is the current one. */
export interface MenuChoice extends Entry {
  readonly kind: "choice";
  readonly checked: boolean;
  readonly onSelect: () => void;
  readonly detail?: string | undefined;
}

/** A row that opens a menu of its own beside it, signed or not apart from it. */
export type MenuSubmenu<S extends Sign = Plain> = Entry &
  S & {
    readonly kind: "submenu";
    readonly groups: MenuGroups;
    /** It opens, each time: a menu read only when asked for starts its read. */
    readonly onOpen?: (() => void) | undefined;
  };

export type MenuEntry<S extends Sign = Plain> = MenuAction<S> | MenuChoice | MenuSubmenu<S>;

/** A menu's entries in groups, a hairline between each two: all signed, or
 * none. An empty group draws nothing. */
export type MenuGroups =
  | readonly (readonly MenuEntry<Signed>[])[]
  | readonly (readonly MenuEntry<Plain>[])[];

type Place =
  | { readonly kind: "at"; readonly x: number; readonly y: number }
  | { readonly kind: "under"; readonly anchor: Element; readonly align: "start" | "end" };

interface Opening {
  readonly place: Place;
  /** The keyboard opened it: its first action is lit. */
  readonly byKeys: boolean;
  /** What had the focus, which gets it back. */
  readonly from: Element | null;
  /** What it is a menu of: a press in the menu counts as one in it. */
  readonly thing: Element;
}

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
/** The event happened in the thing itself, not in a menu drawn from it. */
const inside = (event: { currentTarget: Element; target: EventTarget }) =>
  event.target instanceof Node && event.currentTarget.contains(event.target);

/** A thing's action menu, closed: spread `target` on the thing and `button`
 * on its own button where it has one, and draw `ActionMenu` with it.
 * `disabled` closes it and keeps it closed. */
export function useActionMenu({ disabled = false }: { disabled?: boolean } = {}) {
  const [opening, setOpening] = useState<Opening | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const hand = useHand();
  const sheets = useSheets();
  /** The keyboard just opened it: the context menu event its key also sends opens nothing. */
  const keyed = useRef(false);
  useEffect(() => {
    if (disabled) setOpening(null);
  }, [disabled]);
  const open = (place: Place, byKeys: boolean, thing: Element, from = document.activeElement) => {
    if (disabled) return;
    setOpening({ place, byKeys, from, thing });
  };
  const underButton = (fallback: Element): Place => {
    const shown = button.current;
    // A button drawn nowhere (hidden where a pointer hovers) places nothing.
    return shown?.isConnected && shown.getClientRects().length > 0
      ? { kind: "under", anchor: shown, align: "end" }
      : { kind: "under", anchor: fallback, align: "start" };
  };
  return {
    open: opening !== null,
    /** On the thing: a right click opens the menu at the pointer, and the
     * Menu key or Shift+F10 under its button. A text field in it keeps its own. */
    target: {
      onContextMenu: (event: MouseEvent<HTMLElement>) => {
        // React brings a menu's own events here, from where it is drawn.
        if (!inside(event) || (event.target as Element).closest(FIELD)) return;
        event.preventDefault();
        // The browser's own long press comes after the hold that opened it.
        if (keyed.current || (sheets && opening)) return;
        open({ kind: "at", x: event.clientX, y: event.clientY }, false, event.currentTarget);
      },
      /** In the hand, a finger held on it opens the menu. */
      onTouchStart: (event: TouchEvent<HTMLElement>) => {
        if (!sheets || disabled || opening || !inside(event)) return;
        if ((event.target as Element).closest(FIELD)) return;
        const { currentTarget, touches } = event;
        const { clientX: x = 0, clientY: y = 0 } = touches[0] ?? {};
        holdFrom(event, () => {
          hand.touched("tap");
          open({ kind: "at", x, y }, false, currentTarget);
        });
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        const menuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
        if (!menuKey || !inside(event) || event.defaultPrevented) return;
        if ((event.target as Element).closest(FIELD)) return;
        event.preventDefault();
        keyed.current = true;
        setTimeout(() => {
          keyed.current = false;
        });
        open(underButton(event.target as Element), true, event.currentTarget);
      },
    },
    /** On its button: a press opens the menu under it, and another closes it. */
    button: {
      ref: button,
      "aria-haspopup": "menu" as const,
      "aria-expanded": opening !== null,
      onClick: (event: MouseEvent<HTMLButtonElement>) => {
        if (opening) return setOpening(null);
        // A press by Enter or Space is a click with no pointer. Closing
        // gives the focus to the button, as a menu button's does.
        open(
          { kind: "under", anchor: event.currentTarget, align: "end" },
          event.detail === 0,
          event.currentTarget,
          event.currentTarget,
        );
      },
    },
    /** What `ActionMenu` draws from. */
    state: { opening, close: () => setOpening(null), button } as ActionMenuState,
  };
}

/** A menu's open state, as `useActionMenu` gives it to `ActionMenu`. */
export interface ActionMenuState {
  readonly opening: Opening | null;
  readonly close: () => void;
  readonly button: RefObject<HTMLButtonElement | null>;
}

/** What closed a menu: a choice, Escape and Tab give the focus back, as do a
 * scroll and the window losing the focus; a press elsewhere leaves it there. */
type Closed = "chosen" | "keys" | "away" | "pressed";

/** The menu of `useActionMenu`, while it is open: `groups` under `label`,
 * the name a screen reader reads for it. In the hand it is a sheet, headed by
 * `name`, the thing's own, and `detail`, one quiet line about it. */
export function ActionMenu({
  menu,
  label,
  name,
  detail,
  groups,
}: {
  menu: { readonly state: ActionMenuState };
  label: string;
  name?: string | undefined;
  detail?: string | undefined;
  groups: MenuGroups;
}) {
  const { opening } = menu.state;
  const frame = useContext(WindowFrameContext);
  const sheets = useSheets();
  if (!opening) return null;
  if (sheets)
    return (
      <RisenMenu
        state={menu.state}
        opening={opening}
        label={label}
        name={name}
        detail={detail}
        groups={groups}
      />
    );
  return createPortal(
    <Menus
      state={menu.state}
      opening={opening}
      label={label}
      groups={groups}
      body={frame?.dialogs?.body ?? null}
      keysOf={frame?.keysOf}
    />,
    frame?.dialogs?.layer ?? document.body,
  );
}

/** The menu in the hand. The page's size and scrolling leave it open: the
 * keyboard it puts away resizes the page. */
function RisenMenu({
  state,
  opening,
  label,
  name,
  detail,
  groups,
}: {
  state: ActionMenuState;
  opening: Opening;
  label: string;
  name: string | undefined;
  detail: string | undefined;
  groups: MenuGroups;
}) {
  const id = useId();
  const thing = useRef(opening.thing);
  const end = () => {
    state.close();
    focusBack(opening.from, { preventScroll: true });
  };
  useEscapeToClose(end);
  return (
    <Sheet opener={thing} name={name} detail={detail} onClose={end}>
      <MenuLevel
        id={id}
        groups={groups}
        label={label}
        byKeys={opening.byKeys}
        keysOf={undefined}
        at={{ kind: "risen", within: () => null }}
        onChosen={end}
        onTab={end}
        onBack={undefined}
      />
    </Sheet>
  );
}

function Menus({
  state,
  opening,
  label,
  groups,
  body,
  keysOf,
}: {
  state: ActionMenuState;
  opening: Opening;
  label: string;
  groups: MenuGroups;
  body: HTMLElement | null;
  keysOf: ((key: string) => CommandKeys | undefined) | undefined;
}) {
  const all = useRef<HTMLDivElement>(null);
  const id = useId();
  const end = (how: Closed) => {
    state.close();
    if (how !== "pressed") focusBack(opening.from, { preventScroll: true });
  };
  const ended = useEffectEvent(end);
  useEscapeToClose(() => end("keys"));
  useLayoutEffect(() => {
    const menus = all.current;
    if (menus) return drawnFrom(menus, opening.thing);
  }, [opening.thing]);
  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      ((all.current !== null && within(all.current, target)) ||
        state.button.current?.contains(target) === true);
    const pressed = (event: Event) => {
      if (!inside(event.target)) ended("pressed");
    };
    const scrolled = (event: Event) => {
      if (!inside(event.target)) ended("away");
    };
    const away = () => ended("away");
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
    };
  }, [state.button]);
  const bounds = () => {
    const screen = screenBounds();
    const frame = body?.getBoundingClientRect() ?? screen;
    return {
      top: Math.max(frame.top, screen.top),
      left: Math.max(frame.left, screen.left),
      bottom: Math.min(frame.bottom, screen.bottom),
      right: Math.min(frame.right, screen.right),
    };
  };
  return (
    <div ref={all} className="matter-action-menus">
      <MenuLevel
        id={id}
        groups={groups}
        label={label}
        byKeys={opening.byKeys}
        keysOf={keysOf}
        at={{
          kind: "placed",
          bounds,
          place: (size) => {
            const { place } = opening;
            if (place.kind === "at") {
              const at = placeAt({ point: place, menu: size, bounds: bounds() });
              return { ...at, side: at.above ? "above" : "below" };
            }
            const anchor = place.anchor.getBoundingClientRect();
            const left = place.align === "end" ? anchor.right - size.width : anchor.left;
            const top = anchor.bottom + BUTTON_GAP;
            const laid = { left, top, right: left + size.width, bottom: top + size.height };
            const under = placeMenu({ anchor, menu: laid, bounds: bounds() });
            return {
              left: left + under.shift,
              top:
                under.side === "below"
                  ? top
                  : anchor.top - BUTTON_GAP - Math.min(size.height, under.maxHeight),
              maxHeight: under.maxHeight,
              maxWidth: under.maxWidth,
              side: under.side,
            };
          },
        }}
        onChosen={() => end("chosen")}
        onTab={() => end("keys")}
        onBack={undefined}
      />
    </div>
  );
}
