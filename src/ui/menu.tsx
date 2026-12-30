import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { byFinger, useHand } from "./hand.ts";
import { Icon } from "./icons.tsx";
import { MENU_MARGIN, placeMenu, screenBounds } from "./menu-placement.ts";
import { sheetOf, usePopover } from "./popover.ts";
import { type Button, SearchField } from "./primitives.tsx";
import { Risen, useSheets } from "./sheet.tsx";

/** How long after a letter the next one still adds to the same search. */
export const TYPE_AHEAD_PAUSE = 500;
const ITEMS =
  '[role="option"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]';
const CHOSEN = '[role="option"][aria-selected="true"], [role="menuitemradio"][aria-checked="true"]';
/** An item the person can pick now: the keys and the opening focus pass over the rest. */
const enabled = (item: HTMLElement) =>
  !item.matches(":disabled") && item.getAttribute("aria-disabled") !== "true";

/** The option letters typed pick among `names`, with the focus on `from`
 * (-1 for none): the first from the next one whose name starts with them.
 * One letter typed again moves on to the next name starting with it. */
export function typeAhead(
  names: readonly string[],
  from: number,
  typed: string,
): number | undefined {
  const query = typed.toLowerCase();
  const again = [...query].every((letter) => letter === query[0]);
  const prefix = again ? query.slice(0, 1) : query;
  // Letters added to a search may still fit the option it found.
  const start = again ? from + 1 : Math.max(from, 0);
  for (let step = 0; step < names.length; step++) {
    const at = (start + step) % names.length;
    if (names[at]?.toLowerCase().startsWith(prefix)) return at;
  }
  return undefined;
}

/** Where a key moves the focus among a menu's `names`, from `at` (-1 for
 * none); undefined for a key that moves nothing. `typed` keeps the letters. */
export function movedTo(
  event: KeyboardEvent,
  names: readonly string[],
  at: number,
  typed: RefObject<{ text: string; at: number }>,
): number | undefined {
  const last = names.length - 1;
  const keyed: Record<string, number> = {
    ArrowDown: at < 0 || at === last ? 0 : at + 1,
    ArrowUp: at <= 0 ? last : at - 1,
    Home: 0,
    End: last,
  };
  const to = keyed[event.key];
  if (to !== undefined || !isLetter(event)) return to;
  const fresh = event.timeStamp - typed.current.at > TYPE_AHEAD_PAUSE;
  const text = (fresh ? "" : typed.current.text) + event.key;
  typed.current = { text, at: event.timeStamp };
  return typeAhead(names, at, text);
}

/** A menu's open state, closed by a press outside, Escape or Tab, with the
 * focus back on its button when a choice, Escape or Tab closed it. Opening,
 * its chosen item takes the focus, once its items are drawn (`drawn`).
 * `onKeyDown`, on the menu, moves through its items: the arrows round,
 * Home and End to the ends, and letters to the next name starting with them. */
export function usePopoverMenu(disabled = false, drawn = true) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const typed = useRef({ text: "", at: -TYPE_AHEAD_PAUSE });
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  // Closed by a press elsewhere, the focus stays where that press put it.
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  usePopover([wrap], open, () => setOpen(false), close);
  useLayoutEffect(() => {
    if (!open || !drawn) return;
    const menu = wrap.current?.querySelector<HTMLElement>(":scope > .matter-menu");
    if (!menu) return;
    // An absolute menu is placed by the part it is absolute in; a fixed one by
    // its button, as its CSS anchors it: its offsetParent is then whatever
    // holds fixed boxes (a window with a backdrop filter), not where it opens.
    const anchor = () =>
      getComputedStyle(menu).position === "fixed"
        ? trigger.current
        : (menu.offsetParent ?? trigger.current);
    return keepPlaced(menu, () => anchor()?.getBoundingClientRect());
  }, [open, drawn]);
  useEffect(() => {
    if (!open || !drawn) return;
    const menu = wrap.current && (sheetOf(wrap.current) ?? wrap.current);
    const picked = menu?.querySelector<HTMLElement>(CHOSEN);
    const chosen =
      picked && enabled(picked)
        ? picked
        : [...(menu?.querySelectorAll<HTMLElement>(ITEMS) ?? [])].find(enabled);
    chosen?.focus({ preventScroll: true });
    chosen?.scrollIntoView?.({ block: "nearest" });
  }, [open, drawn]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)].filter(enabled);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = movedTo(event, items.map(nameOf), at, typed);
    if (to === undefined) return;
    event.preventDefault();
    items[to]?.focus();
  };
  return { open, setOpen, wrap, trigger, close, onKeyDown };
}

/** What a menu stays inside: its window's body, or the layer over it, else the window. */
const WINDOW_BODY = ".floating-window-body, .floating-window-sheets, .floating-window";

/** The top of the docks under `menu`, at the feet of its side, its window's
 * body and its conversation: one it is drawn in is none of them. */
function dockUnder(menu: HTMLElement): number {
  let top = Number.POSITIVE_INFINITY;
  for (let at = menu.parentElement; at && !at.matches(".floating-window"); at = at.parentElement) {
    const foot =
      at.querySelector(":scope > .matter-dock-foot > .matter-dock")?.parentElement ??
      at.querySelector(":scope > .conversation-dock");
    if (foot && !foot.contains(menu)) top = Math.min(top, foot.getBoundingClientRect().top);
  }
  return top;
}

/** Keeps `menu` where `placeMenu` says, from where its CSS lays it out by
 * `anchor` (the part it is absolute in, its button, the chip it hangs
 * from), within its window and the screen, until the returned stop: placed
 * again as what it holds or its window changes size. Each side's position
 * is its CSS's (`data-side`). Menus and a held item's peek share it. */
export function keepPlaced(menu: HTMLElement, anchor: () => DOMRect | undefined): () => void {
  // Measured as tall as it likes, what it scrolls would start at its top again.
  const place = () => {
    const at = [menu, ...menu.querySelectorAll("*")].flatMap((each) =>
      each.scrollTop > 0 ? [[each, each.scrollTop] as const] : [],
    );
    placed(menu, anchor());
    for (const [each, top] of at) each.scrollTop = top;
  };
  place();
  // Items that arrive after it opened (a read that answers, an owner's view
  // drawn) change its size: placed once, it would keep the height it opened with.
  const grown = new MutationObserver(place);
  grown.observe(menu, { childList: true, subtree: true, characterData: true });
  const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
  // Its window resized without the screen changing: placed again inside it.
  const frame = menu.closest(WINDOW_BODY);
  if (frame) resized?.observe(frame);
  // What it holds grew without a change to its elements, as a view laid out anew.
  for (const child of menu.children) resized?.observe(child);
  window.addEventListener("resize", place);
  return () => {
    grown.disconnect();
    resized?.disconnect();
    window.removeEventListener("resize", place);
  };
}

function placed(menu: HTMLElement, anchor: DOMRect | undefined) {
  menu.removeAttribute("data-side");
  menu.style.maxHeight = "";
  menu.style.maxWidth = "";
  menu.style.translate = "";
  if (!anchor) return;
  const screen = screenBounds();
  // The window's body, under its title row, which draws over what reaches it,
  // as a page's dock does.
  const frame = menu.closest(WINDOW_BODY)?.getBoundingClientRect() ?? screen;
  // Over a dock, what scrolls down to it cuts what reaches past its top too.
  const page = menu.closest("[data-over-dock]")?.getBoundingClientRect();
  const bounds = {
    top: Math.max(frame.top, screen.top, page?.top ?? 0),
    left: Math.max(frame.left, screen.left),
    bottom: Math.min(frame.bottom, screen.bottom, dockUnder(menu)),
    right: Math.min(frame.right, screen.right),
  };
  const laid = menu.getBoundingClientRect();
  // Not laid out, as with nothing on screen: nothing to place by.
  if (!laid.height) return;
  const width = placeMenu({ anchor, menu: laid, bounds }).maxWidth;
  menu.style.maxWidth = `${width}px`;
  // A right-anchored menu moves as its width is capped. Place that final box,
  // whose wrapped descriptions also determine its height.
  const place = placeMenu({ anchor, menu: menu.getBoundingClientRect(), bounds });
  if (place.flipped) menu.dataset.side = place.side;
  menu.style.maxHeight = `${place.maxHeight}px`;
  menu.style.maxWidth = `${place.maxWidth}px`;
  let down = 0;
  // Less room beside what opened it than it needs: over it, with all there is.
  const least = Number.parseFloat(getComputedStyle(menu).getPropertyValue("--menu-least")) || 0;
  if (place.maxHeight < Math.min(least, laid.height)) {
    const top = bounds.top + MENU_MARGIN;
    menu.style.maxHeight = `${Math.min(laid.height, bounds.bottom - MENU_MARGIN - top)}px`;
    down = top - menu.getBoundingClientRect().top;
  }
  if (place.shift || down) menu.style.translate = `${place.shift}px ${down}px`;
}

const isLetter = (event: KeyboardEvent) =>
  event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey;
const nameOf = (item: HTMLElement) =>
  item.querySelector(".matter-menu-name")?.textContent ?? item.textContent ?? "";

/** One of a menu's options: what it reads, and a line under it when it needs one. */
export interface MenuOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string | undefined;
  /** Shown, but unavailable to pick or preview. */
  readonly disabled?: boolean | undefined;
  /** The heading it is listed under, with the options beside it that share it. */
  readonly group?: string | undefined;
  /** The choice as itself, before its name, such as a theme's colours. */
  readonly look?: ReactNode;
  /** A font family its name is set in, such as a font's own. */
  readonly face?: string | undefined;
}

/** An option's name, as its menu and its button show it. */
function OptionName({ option }: { option: MenuOption<string> }) {
  const style: CSSProperties | undefined = option.face ? { fontFamily: option.face } : undefined;
  return (
    <span className="matter-menu-name" style={style}>
      {option.look && (
        <span className="matter-menu-look" aria-hidden="true">
          {option.look}
        </span>
      )}
      {option.label}
    </span>
  );
}

/** Options in runs that share a group, in their order. */
function grouped<Option extends { group?: string | undefined }>(options: readonly Option[]) {
  const runs: { group: string | undefined; options: Option[] }[] = [];
  for (const option of options) {
    const last = runs.at(-1);
    if (last && last.group === option.group) last.options.push(option);
    else runs.push({ group: option.group, options: [option] });
  }
  return runs;
}

/** A list longer than this has a search over it in the hand. */
const SEARCH_OVER = 12;

/** A long list's options, a line most of them share said once, by the first
 * that has it; one that tells a few apart (a failure, a quark) stays on each. */
function saidOnce<Option extends MenuOption<string>>(options: readonly Option[]): Option[] {
  const same = (line: string | undefined) =>
    options.filter(({ description }) => description === line).length;
  const shared = options.find(
    ({ description }) => description && same(description) > options.length / 2,
  );
  return options.map((option) =>
    option !== shared && option.description === shared?.description
      ? { ...option, description: undefined }
      : option,
  );
}

/** `MenuOptions` in the hand: a long list's search stands over it. */
function RisenOptions<const Value extends string>(
  props: ComponentProps<typeof MenuOptions<Value>>,
) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const typed = query.trim().toLowerCase();
  const { options, label, onPick } = props;
  if (options.length <= SEARCH_OVER) return <MenuOptions {...props} />;
  const found = options.filter((option) =>
    [option.label, option.description, option.group].some((words) =>
      words?.toLowerCase().includes(typed),
    ),
  );
  return (
    <>
      <div className="matter-sheet-search">
        <SearchField
          label={`Search ${label}`}
          placeholder="Search"
          value={query}
          onValue={setQuery}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              list.current?.querySelector<HTMLElement>(ITEMS)?.focus();
            } else if (event.key === "Enter") {
              event.preventDefault();
              const first = found.find((option) => !option.disabled);
              if (typed && first) onPick(first.value);
            }
          }}
        />
      </div>
      <div ref={list} className="matter-sheet-found">
        {found.length > 0 ? (
          <MenuOptions {...props} options={saidOnce(found)} />
        ) : (
          <p className="matter-sheet-none" role="status">
            Nothing matches
          </p>
        )}
      </div>
    </>
  );
}

/** A menu's options in Matter's popover, as a list to pick one from: the
 * chosen one checked, a long name cut short with the whole on hover, each
 * group under its heading. `onPreview` hears the option under the pointer
 * or the focus, and nothing once the pointer leaves. */
function MenuOptions<const Value extends string>({
  label,
  value,
  options,
  className,
  onKeyDown,
  onPick,
  onPreview,
}: {
  label: string;
  value: Value;
  options: readonly MenuOption<Value>[];
  /** Where the popover sits, beside its look. */
  className?: string;
  onKeyDown(event: KeyboardEvent<HTMLElement>): void;
  onPick(value: Value): void;
  onPreview?: ((value: Value | undefined) => void) | undefined;
}) {
  const hand = useHand();
  const item = (option: MenuOption<Value>) => (
    <button
      key={option.value}
      type="button"
      role="option"
      aria-selected={option.value === value}
      disabled={option.disabled}
      aria-disabled={option.disabled || undefined}
      className="matter-menu-item"
      title={option.label}
      onClick={(event) => {
        if (byFinger(event)) hand.touched("tap");
        onPick(option.value);
      }}
      onFocus={() => onPreview?.(option.value)}
      onPointerEnter={option.disabled ? undefined : () => onPreview?.(option.value)}
    >
      <span className="matter-menu-check" aria-hidden="true">
        {option.value === value && <Icon name="check" />}
      </span>
      <OptionName option={option} />
      {option.description && <span className="matter-menu-description">{option.description}</span>}
    </button>
  );
  return (
    <div
      role="listbox"
      aria-label={label}
      className={className ? `matter-menu ${className}` : "matter-menu"}
      onKeyDown={onKeyDown}
      onPointerLeave={() => onPreview?.(undefined)}
    >
      {grouped(options).map((run) =>
        run.group === undefined ? (
          run.options.map(item)
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: a listbox's groups are ARIA groups; a fieldset isn't one.
          <div key={run.options[0]?.value} role="group" aria-label={run.group}>
            <span className="matter-menu-group" aria-hidden="true">
              {run.group}
            </span>
            {run.options.map(item)}
          </div>
        ),
      )}
    </div>
  );
}

/** A setting's choice of one among a few, or many: its value on a button
 * that opens Matter's menu of the others. With `onPreview`, the menu shows
 * each option as the pointer or the keys reach it, and nothing (the page as
 * it was) once it closes without a pick or the pointer leaves it; a pick
 * calls `onChange` before the preview ends. */
export function MenuField<const Value extends string>({
  label,
  id,
  "aria-describedby": describedBy,
  className,
  value,
  options,
  size,
  disabled,
  onChange,
  onPreview,
}: {
  label: string;
  id?: string;
  "aria-describedby"?: string | undefined;
  className?: string;
  value: Value;
  options: readonly MenuOption<Value>[];
  /** The same sizes and heights as Button; omitted is its regular size. */
  size?: ComponentProps<typeof Button>["size"];
  disabled?: boolean;
  onChange(value: Value): void;
  onPreview?(value: Value | undefined): void;
}) {
  const { open, setOpen, wrap, trigger, close, onKeyDown } = usePopoverMenu(disabled);
  const Options = useSheets() ? RisenOptions : MenuOptions;
  const current = options.find((option) => option.value === value);
  const unpreview = useEffectEvent(() => onPreview?.(undefined));
  // Closed by any way, or gone while open, the menu previews nothing.
  useEffect(() => {
    if (!open) return;
    return () => unpreview();
  }, [open]);
  return (
    <span ref={wrap} className={className ? `matter-menu-field ${className}` : "matter-menu-field"}>
      <button
        ref={trigger}
        id={id}
        aria-describedby={describedBy}
        type="button"
        className="matter-field matter-menu-button"
        data-size={size}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current?.label ?? value}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="matter-menu-value">
          {current ? <OptionName option={current} /> : value}
        </span>
        <Icon name="chevronDown" className="matter-menu-chevron" />
      </button>
      {open && (
        <Risen opener={wrap} name={label} onClose={close}>
          <Options
            label={label}
            value={value}
            options={options}
            onKeyDown={onKeyDown}
            onPreview={onPreview}
            onPick={(next) => {
              close();
              if (next !== value) onChange(next);
            }}
          />
        </Risen>
      )}
    </span>
  );
}
