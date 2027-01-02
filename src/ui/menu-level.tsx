// A menu's rows and its keys: what `ActionMenu` draws beside its thing and a
// compact window's sheet under its pill, one menu in both. Apart from
// `action-menu.tsx`, whose declarations the kit's version follows: a quark
// draws a menu by `ActionMenu` alone.
import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { MenuEntry, MenuSubmenu, Sign } from "./action-menu.tsx";
import type { CommandKeys } from "./command-keys.ts";
import { useEscapeToClose } from "./escape-stack.ts";
import { byFinger, useHand } from "./hand.ts";
import { Icon } from "./icons.tsx";
import { movedTo, TYPE_AHEAD_PAUSE } from "./menu.tsx";
import { placeSubmenu, towardSubmenu } from "./menu-placement.ts";
import { WaitingWords } from "./waiting.tsx";

/** How long the pointer rests on a submenu's row before it opens. */
const REST_MS = 120;
/** How long a move toward an open submenu keeps it before the row under the
 * pointer takes over. */
const AIM_MS = 300;

/** An entry as it is drawn. */
export type MenuRow = MenuEntry<Sign>;

/** Whether `entry` is off, and why where it says. */
export const offOf = ({ disabled }: Pick<MenuRow, "disabled">) => ({
  off: disabled !== undefined && disabled !== false,
  why: typeof disabled === "string" ? disabled : undefined,
});
/** What `entry` is among its menu's rows, whatever its words. */
export const idOf = (entry: MenuRow): string => entry.id ?? entry.label;
/** A press on `entry` does nothing now: it is off, or its work runs. */
export const isInert = (entry: MenuRow): boolean =>
  offOf(entry).off || ("busy" in entry && entry.busy === true);

interface Placed {
  readonly left: number;
  readonly top: number;
  readonly maxHeight: number;
  readonly maxWidth: number;
  /** Where it opened from its anchor, which way it unfolds. */
  readonly side: "above" | "below" | "before" | "after";
}

type Rect = { top: number; left: number; bottom: number; right: number };

/** Where a menu is drawn. */
type At =
  /** Over its window, beside what opened it; its submenus beside their rows. */
  | {
      readonly kind: "placed";
      /** Where it goes, by its size. */
      place(size: { width: number; height: number }): Placed;
      bounds(): Rect;
    }
  /** The pill's sheet, where its styles put it, `head` before its rows. Its
   * submenus unfold under their rows, each a layer of Escape's one stack held
   * to `within`, and no pointer passing over it moves a thing. */
  | { readonly kind: "sheet"; readonly head: ReactNode; within(): Element | null }
  /** The rows alone of a sheet in the hand (`Sheet`), as the pill's sheet has them. */
  | { readonly kind: "risen"; within(): Element | null }
  | { readonly kind: "unfolded"; within(): Element | null };

/** The rows a key moves among in `menu`: those that can be chosen. */
const rowsOf = (menu: HTMLElement | null) =>
  [...(menu?.querySelectorAll<HTMLElement>(":scope > * > [data-matter-action]") ?? [])].filter(
    (row) => row.getAttribute("aria-disabled") !== "true",
  );
const nameOf = (row: HTMLElement) => row.querySelector(".matter-action-label")?.textContent ?? "";

/** One menu, the first or a submenu: its rows, and the submenu one opened. */
export function MenuLevel({
  id,
  groups,
  label,
  byKeys,
  keysOf,
  at: where,
  onChosen,
  onTab,
  onBack,
}: {
  /** Its element's ID; its submenu's is this with "-sub". */
  id: string;
  groups: readonly (readonly MenuRow[])[];
  label: string;
  byKeys: boolean;
  keysOf: ((key: string) => CommandKeys | undefined) | undefined;
  at: At;
  onChosen(): void;
  onTab(): void;
  /** ← in a submenu: back to its row. */
  onBack: (() => void) | undefined;
}) {
  const hand = useHand();
  const menu = useRef<HTMLDivElement>(null);
  /** The submenu open now: its row and what that row is among the rows (its
   * entry is read anew as the menu is drawn again, wherever its row moved),
   * and whether the keys opened it. */
  const [sub, setSub] = useState<{ row: HTMLElement; id: string; byKeys: boolean }>();
  const typed = useRef({ text: "", at: -TYPE_AHEAD_PAUSE });
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drawn = groups.filter((group) => group.length > 0);
  const shown = where.kind === "risen" ? dangerLast(drawn) : drawn;
  // A sign's column, for its signs or a check, or none: one for a menu's every
  // row, and a group's own in a sheet, whose groups are of several owners.
  const inGroup = (group: readonly MenuRow[]) =>
    group.some((entry) => signOf(entry) !== undefined || checkedOf(entry) !== undefined);
  const columnOf =
    where.kind === "placed" || where.kind === "risen" ? () => shown.some(inGroup) : inGroup;
  const subId = `${id}-sub`;
  const unfolded = where.kind === "unfolded";

  const placeNow = useEffectEvent(() => {
    const element = menu.current;
    if (!element || where.kind !== "placed") return;
    element.style.left = "0px";
    element.style.top = "0px";
    element.style.maxHeight = "";
    element.style.maxWidth = "";
    // Where a box at 0, 0 lands: what holds fixed boxes here, if not the screen.
    const origin = element.getBoundingClientRect();
    let at = where.place({ width: origin.width, height: origin.height });
    element.style.maxWidth = `${at.maxWidth}px`;
    // Narrowing to fit may wrap a row's detail line, growing its height (and
    // changing where it lands above its button). Measure that final box.
    const wrapped = element.getBoundingClientRect();
    if (
      Math.abs(wrapped.width - origin.width) > 0.5 ||
      Math.abs(wrapped.height - origin.height) > 0.5
    ) {
      at = where.place({ width: wrapped.width, height: wrapped.height });
    }
    element.style.left = `${at.left - origin.left}px`;
    element.style.top = `${at.top - origin.top}px`;
    element.style.maxHeight = `${at.maxHeight}px`;
    element.style.maxWidth = `${at.maxWidth}px`;
    element.dataset.side = at.side;
  });
  /** Opened by the keys, its checked choice is lit (a sheet's choices are
   * one group of its many), else its first action, once there is one. */
  const lightFirst = useEffectEvent(() => {
    const element = menu.current;
    if (byKeys && document.activeElement === element)
      light(
        where.kind === "sheet" || where.kind === "risen" ? rowsOf(element)[0] : firstOf(element),
      );
  });
  useLayoutEffect(() => {
    placeNow();
    const element = menu.current;
    if (!element) return;
    // Rows that arrive after it opened (a read that answers) change its size,
    // and the keys light the first of them.
    const grown = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(placeNow);
    for (const child of element.children) grown?.observe(child);
    const added = new MutationObserver(() => {
      for (const child of element.children) grown?.observe(child);
      placeNow();
      lightFirst();
      // The row the keys were on has gone: they are in the menu still, on none.
      if (document.activeElement === document.body) element.focus({ preventScroll: true });
    });
    added.observe(element, { childList: true, subtree: true });
    return () => {
      grown?.disconnect();
      added.disconnect();
    };
  }, []);
  useEffect(() => {
    menu.current?.focus({ preventScroll: true });
    if (unfolded) menu.current?.scrollIntoView?.({ block: "nearest" });
    lightFirst();
  }, [unfolded]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const openSub = (row: HTMLElement, keys: boolean) => {
    clearTimeout(timer.current);
    const entry = entryAt(shown, row.dataset.matterAction ?? "");
    if (entry?.kind !== "submenu") return;
    const opened = idOf(entry);
    // Open already, as the pointer left it: the keys go into it.
    if (sub?.id === opened && keys) return light(firstOf(document.getElementById(subId)));
    if (sub?.id !== opened) entry.onOpen?.();
    setSub({ row, id: opened, byKeys: keys });
  };
  const open = sub
    ? shown
        .flat()
        .find(
          (entry): entry is MenuSubmenu<Sign> => entry.kind === "submenu" && idOf(entry) === sub.id,
        )
    : undefined;
  const closeSub = () => {
    clearTimeout(timer.current);
    setSub(undefined);
  };
  /** Out of the submenu, to its row. */
  const leaveSub = () => {
    closeSub();
    sub?.row.focus({ preventScroll: true });
  };
  const within = where.kind === "placed" ? undefined : where.within;
  useEscapeToClose(leaveSub, within !== undefined && open !== undefined, within);

  /** The pointer reached `row` (none: the menu's own edge or a rule). */
  const reached = (row: HTMLElement | null, entry: MenuRow | undefined) => {
    clearTimeout(timer.current);
    if (!row || !entry || isInert(entry)) {
      if (!sub) menu.current?.focus({ preventScroll: true });
      return;
    }
    row.focus({ preventScroll: true });
    if (sub?.row === row) return;
    if (sub) setSub(undefined);
    if (entry.kind === "submenu") timer.current = setTimeout(() => openSub(row, false), REST_MS);
  };
  const moved = (event: PointerEvent<HTMLElement>, entry: MenuRow | undefined) => {
    if (where.kind !== "placed") return;
    const now = { x: event.clientX, y: event.clientY };
    const before = pointer.current;
    pointer.current = now;
    const row = entry ? event.currentTarget : null;
    if (sub?.row === row) return reached(row, entry);
    const open = sub ? document.getElementById(subId) : null;
    if (open && before && towardSubmenu(before, now, open.getBoundingClientRect())) {
      clearTimeout(timer.current);
      // Stopped on the way: the row under the pointer takes over.
      timer.current = setTimeout(() => reached(row, entry), AIM_MS);
      return;
    }
    reached(row, entry);
  };

  const choose = (entry: MenuRow, row: HTMLElement, keys: boolean, finger: boolean) => {
    if (isInert(entry)) return;
    if (entry.kind === "submenu")
      return within && sub?.id === idOf(entry) ? leaveSub() : openSub(row, keys);
    if (finger) hand.touched("tap");
    onChosen();
    entry.onSelect();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Taken in a submenu unfolded in this one.
    if (event.defaultPrevented) return;
    if (event.key === "Tab") {
      // As Matter's other menus: closed, with the focus back where it was.
      event.preventDefault();
      return onTab();
    }
    const rows = rowsOf(menu.current);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const focused = rows[at];
    const entry = focused ? entryAt(shown, focused.dataset.matterAction ?? "") : undefined;
    const to = movedTo(event, rows.map(nameOf), at, typed);
    const act = (run: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    if (to !== undefined) {
      const row = rows[to];
      act(() => {
        if (sub) closeSub();
        light(row);
      });
    } else if ((event.key === "Enter" || event.key === " ") && focused && entry)
      act(() => choose(entry, focused, true, false));
    else if (event.key === "ArrowRight" && focused && entry?.kind === "submenu")
      act(() => openSub(focused, true));
    else if (event.key === "ArrowLeft" && onBack) act(onBack);
  };

  const submenu = sub && open && (
    <MenuLevel
      key={sub.id}
      id={subId}
      groups={open.groups}
      label={open.label}
      byKeys={sub.byKeys}
      keysOf={keysOf}
      onChosen={onChosen}
      onTab={onTab}
      onBack={leaveSub}
      at={
        where.kind !== "placed"
          ? { kind: "unfolded", within: where.within }
          : {
              kind: "placed",
              bounds: where.bounds,
              place: (size) => {
                const parent = menu.current;
                const row = sub.row.getBoundingClientRect();
                const box = parent?.getBoundingClientRect() ?? row;
                // Its first row level with its row: past its padding and edge.
                const inset = parent
                  ? Number.parseFloat(getComputedStyle(parent).paddingTop) +
                    Number.parseFloat(getComputedStyle(parent).borderTopWidth)
                  : 0;
                const bounds = where.bounds();
                const at = placeSubmenu({ parent: box, row, inset, menu: size, bounds });
                return { ...at, side: at.before ? "before" : "after" };
              },
            }
      }
    />
  );

  return (
    <>
      <div
        ref={menu}
        id={id}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        className={MENU_CLASS[where.kind]}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => event.preventDefault()}
        onPointerMove={(event) => {
          if (!(event.target as Element).closest("[data-matter-action]")) moved(event, undefined);
        }}
        onPointerLeave={() => {
          if (where.kind !== "placed") return;
          clearTimeout(timer.current);
          pointer.current = undefined;
          if (!sub && menu.current?.contains(document.activeElement)) menu.current.focus();
        }}
      >
        {where.kind === "sheet" && where.head}
        {shown.map((group, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: groups are positional and drawn whole.
          // biome-ignore lint/a11y/useSemanticElements: a menu's groups are ARIA groups; a fieldset isn't one.
          <div key={at} role="group" className="matter-action-group">
            {(at > 0 || where.kind === "sheet") && <div className="matter-action-rule" />}
            {group.map((entry, index) => (
              <Fragment key={idOf(entry)}>
                <Row
                  at={`${at}:${index}`}
                  entry={entry}
                  column={columnOf(group)}
                  open={open !== undefined && open === entry}
                  subId={subId}
                  keys={
                    (entry.kind === undefined || entry.kind === "action") && entry.keys
                      ? keysOf?.(entry.keys.key)?.label
                      : undefined
                  }
                  onPointerMove={(event) => moved(event, entry)}
                  onClick={(event) =>
                    choose(entry, event.currentTarget, event.detail === 0, byFinger(event))
                  }
                />
                {within && open === entry && submenu}
              </Fragment>
            ))}
          </div>
        ))}
      </div>
      {!within && submenu}
    </>
  );
}

const MENU_CLASS = {
  placed: "matter-action-menu",
  sheet: "window-sheet",
  risen: "matter-sheet-rows",
  unfolded: "matter-action-unfolded",
} as const;

const isDanger = (entry: MenuRow) => "danger" in entry && entry.danger === true;
/** `groups` with what removes or ends something last, after all else. */
function dangerLast(groups: readonly (readonly MenuRow[])[]): readonly (readonly MenuRow[])[] {
  const rows = groups.flat();
  const dangers = rows.filter(isDanger);
  if (rows.slice(rows.length - dangers.length).every(isDanger)) return groups;
  const others = groups.map((group) => group.filter((entry) => !isDanger(entry)));
  return [...others, dangers].filter((group) => group.length > 0);
}

/** The entry drawn at `at`, a row's place (`data-matter-action`). */
function entryAt(shown: readonly (readonly MenuRow[])[], at: string) {
  const [group, index] = at.split(":").map(Number);
  return shown[group ?? -1]?.[index ?? -1];
}

/** What the keys light first in `menu`: its checked choice, else its first action. */
const firstOf = (menu: HTMLElement | null) => {
  const rows = rowsOf(menu);
  return rows.find((row) => row.matches('[role="menuitemradio"][aria-checked="true"]')) ?? rows[0];
};

/** Lights `row` for the keys, scrolled into its menu's view. */
const light = (row: HTMLElement | undefined) => {
  row?.focus({ preventScroll: true });
  row?.scrollIntoView?.({ block: "nearest" });
};

/** Whether `entry` is checked: one of a choice, or a toggle; else neither. */
const checkedOf = (entry: MenuRow): boolean | undefined =>
  entry.kind === "choice" ? entry.checked : entry.kind === "submenu" ? undefined : entry.pressed;
/** Its sign, drawn. */
export const signOf = (entry: MenuRow): ReactNode =>
  entry.kind !== "choice" && entry.icon ? <Icon name={entry.icon} /> : undefined;

function Row({
  at,
  entry,
  column,
  open,
  subId,
  keys,
  onPointerMove,
  onClick,
}: {
  /** Its place: its group's and its own. */
  at: string;
  entry: MenuRow;
  /** It has a column of signs or checks, with its sign in it or none. */
  column: boolean;
  /** Its submenu is open. */
  open: boolean;
  subId: string;
  keys: string | undefined;
  onPointerMove(event: PointerEvent<HTMLButtonElement>): void;
  onClick(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const { why } = offOf(entry);
  const action = entry.kind === undefined || entry.kind === "action" ? entry : undefined;
  const second = why ?? (entry.kind === "submenu" ? undefined : entry.detail);
  const checked = checkedOf(entry);
  const id = useId();
  return (
    <button
      aria-labelledby={`${id}-label`}
      aria-describedby={second ? `${id}-detail` : undefined}
      type="button"
      tabIndex={-1}
      {...(checked === undefined
        ? { role: "menuitem" as const }
        : {
            role:
              entry.kind === "choice" ? ("menuitemradio" as const) : ("menuitemcheckbox" as const),
            "aria-checked": checked,
          })}
      aria-haspopup={entry.kind === "submenu" ? "menu" : undefined}
      aria-expanded={entry.kind === "submenu" ? open : undefined}
      aria-controls={open ? subId : undefined}
      aria-disabled={isInert(entry) || undefined}
      aria-busy={action?.busy || undefined}
      data-matter-action={at}
      data-danger={action?.danger || undefined}
      className="matter-action"
      onPointerMove={onPointerMove}
      onClick={onClick}
    >
      {column && (
        <span className="matter-action-sign" aria-hidden="true">
          {checked ? <Icon name="check" /> : signOf(entry)}
        </span>
      )}
      <span className="matter-action-words">
        <span id={`${id}-label`} className="matter-action-label">
          {action?.busy ? <WaitingWords>{entry.label}</WaitingWords> : entry.label}
        </span>
        {second && (
          <span id={`${id}-detail`} className="matter-action-detail">
            {second}
          </span>
        )}
      </span>
      {keys && <kbd className="matter-action-keys">{keys}</kbd>}
      {entry.kind === "submenu" && <Icon name="chevronRight" className="matter-action-chevron" />}
    </button>
  );
}
