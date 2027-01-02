import type { FormHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { scopeMark } from "../sdk/quark-scope.ts";
import DialogBackdrop from "./DialogBackdrop";
import { useEscapeLayer } from "./escape-core.ts";
import { focusBack } from "./focus-back.ts";
import { focusInto } from "./focus-into.ts";
import { WindowFrameContext } from "./frame.tsx";
import { within } from "./popover.ts";
import { QuarkScopeContext } from "./scope.tsx";
import { SheetHandle, useSheetMotion, useSheets } from "./sheet.tsx";
import { tabStops } from "./tab-stops.ts";

type ModalWidth = "narrow" | "medium";

/** An open dialog's root, what had the focus when it opened, what it holds (a window's
 * body for a quark's dialog, which is drawn over that body, or null for all of Matter), and
 * whether its window is the one the person is in, as Matter's frame says. */
type Layer = {
  root: HTMLElement;
  opener: HTMLElement | null;
  scope: HTMLElement | null;
  active(): boolean;
};

/** Open dialogs, the topmost last. */
const layers: Layer[] = [];
/** The first dialog of each place's run, all of Matter's (null) or a window body's: its opener
 *  gets the focus back when the place's last dialog closes. */
const firsts = new Map<HTMLElement | null, Layer>();
/** Each element's own `inert`, from before a dialog took it. */
const inertBefore = new Map<HTMLElement, boolean>();
let refocusing = false;

const topOf = (scope: HTMLElement | null): HTMLElement | undefined =>
  layers.findLast((layer) => layer.scope === scope)?.root;

/** The window a sheet sits in, whose Escape it takes. */
const windowOf = (scope: HTMLElement): Element => scope.closest("[data-window-id]") ?? scope;

/** Matter's own cards on <body> (the waiting card, a notification), marked so: what one asks
 *  may be what the open dialog waits on, so a dialog leaves them usable, Tab included, and they
 *  show over its scrim. */
const OVERLAY = "[data-matter-overlay]";
const inOverlay = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(OVERLAY) !== null;

/** Whether a dialog is on screen: a minimized window or a tab behind another hides its own. */
const shown = (layer: Layer): boolean => layer.root.closest("[hidden]") === null;

/** The dialog that holds what happens at `target`: one over all of Matter holds
 * everything; Matter's own cards go with the newest dialog on screen; otherwise the
 * topmost of the window body `target` is in, if it has one. A window's header stays
 * the person's, Tab included. */
function holder(target: EventTarget | null): HTMLElement | undefined {
  const page = topOf(null);
  if (page) return page;
  if (inOverlay(target)) return layers.findLast(shown)?.root;
  if (!(target instanceof Node)) return undefined;
  const layer = layers.findLast(
    (each) => each.scope && (each.scope.contains(target) || each.root.contains(target)),
  );
  return layer?.scope ? topOf(layer.scope) : undefined;
}

/** Set at each open and close. A dialog over all of Matter makes everything under <body> but
 *  it and Matter's own cards inert; a window's dialog, everything in that window's body, and
 *  the dialogs under it over that body.
 *  A portal mounted to <body> after that (a menu or popover from the open dialog) stays usable on
 *  purpose. */
function syncInert(): void {
  const wanted = new Map<HTMLElement, boolean>();
  const page = topOf(null);
  if (page)
    for (const child of Array.from(document.body.children))
      if (child instanceof HTMLElement && !child.matches(OVERLAY))
        wanted.set(child, child !== page);
  for (const scope of new Set(layers.map((layer) => layer.scope))) {
    if (!scope) continue;
    const top = topOf(scope);
    for (const child of Array.from(scope.children))
      if (child instanceof HTMLElement) wanted.set(child, true);
    for (const { root } of layers.filter((layer) => layer.scope === scope))
      wanted.set(root, root !== top);
  }
  // The attribute, which `inert` reflects: what a card's check reads and hears.
  inertBefore.forEach((was, element) => {
    if (wanted.has(element)) return;
    element.toggleAttribute("inert", was);
    inertBefore.delete(element);
  });
  wanted.forEach((inert, element) => {
    if (!inertBefore.has(element)) inertBefore.set(element, element.hasAttribute("inert"));
    element.toggleAttribute("inert", inert);
  });
}

/** Where Tab goes while a dialog is open, in turn: the topmost dialog, then each of Matter's own
 *  cards, with their stops; one without any, or that its styles hide (the install card while a
 *  window's dialog shows), is passed by. */
function tabGroups(root: HTMLElement): { within: HTMLElement; stops: HTMLElement[] }[] {
  return [
    root,
    ...[...document.querySelectorAll<HTMLElement>(OVERLAY)].filter(
      (card) => getComputedStyle(card).display !== "none",
    ),
  ]
    .map((within) => ({ within, stops: tabStops(within) }))
    .filter(({ stops }) => stops.length > 0);
}

/** Tab and Shift+Tab go on from the holding dialog's ends to Matter's own cards, and from the
 *  last of those around to the dialog; within each, the browser moves. */
function trapTab(event: KeyboardEvent): void {
  const root = holder(document.activeElement);
  if (event.key !== "Tab" || !root) return;
  const groups = tabGroups(root);
  const backwards = event.shiftKey;
  const current = document.activeElement;
  const at = current ? groups.findIndex(({ within }) => within.contains(current)) : -1;
  // A stop still ahead in the focus's own group: the browser moves there.
  const ahead = backwards ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const inGroup =
    current &&
    groups[at]?.stops.some(
      (stop) => stop !== current && current.compareDocumentPosition(stop) & ahead,
    );
  if (inGroup) return;
  event.preventDefault();
  // From outside every group, Tab starts at the first and Shift+Tab at the last.
  const to = at === -1 ? (backwards ? -1 : 0) : at + (backwards ? -1 : 1);
  const next = groups[(to + groups.length) % groups.length];
  if (!next) {
    focusInto(root);
    return;
  }
  (backwards ? next.stops.at(-1) : next.stops[0])?.focus();
}

/** Focus that lands outside the dialog holding its place, and outside Matter's own cards, goes
 *  back into it. A window's dialog holds its own window alone: the others stay free. */
function holdFocus(event: FocusEvent): void {
  const { target } = event;
  const root = holder(target);
  if (refocusing || !root || inOverlay(target)) return;
  if (target instanceof Node && root.contains(target)) return;
  // In the hand a choice's sheet, opened from inside it or from a card, is drawn beside it.
  if (target instanceof Element && target.closest(".matter-sheets"))
    if ([root, ...document.querySelectorAll(OVERLAY)].some((part) => within(part, target))) return;
  refocusing = true;
  focusInto(root);
  refocusing = false;
}

function listen(on: boolean): void {
  if (on) {
    document.addEventListener("keydown", trapTab, true);
    document.addEventListener("focusin", holdFocus, true);
  } else {
    document.removeEventListener("keydown", trapTab, true);
    document.removeEventListener("focusin", holdFocus, true);
  }
}

function openLayer(
  root: HTMLElement,
  scope: HTMLElement | null,
  active: () => boolean,
): () => void {
  const focused = document.activeElement;
  const layer: Layer = {
    root,
    scope,
    active,
    opener: focused instanceof HTMLElement ? focused : null,
  };
  if (layers.length === 0) listen(true);
  // Strict Mode closes and reopens the same root at once: the opener from before it opened
  // must outlive that, while a different root starts a run of its own.
  if (!topOf(scope) && firsts.get(scope)?.root !== root) firsts.set(scope, layer);
  layers.push(layer);
  syncInert();
  // A window's dialog takes the focus only in the window the person is in, and never from one of
  // Matter's own cards they are answering: a quark opening one elsewhere leaves them where they are.
  if (active() && !(scope && inOverlay(document.activeElement))) focusInto(root);
  return () => closeLayer(layer);
}

function closeLayer(layer: Layer): void {
  const wasTop = topOf(layer.scope) === layer.root;
  const at = layers.lastIndexOf(layer);
  if (at >= 0) layers.splice(at, 1);
  syncInert();
  if (layers.length === 0) listen(false);
  // Deferred, so a Strict Mode reopen of the same root, which follows at once, is seen first:
  // that is not a close at all. Closing a dialog under the topmost of its place moves no focus.
  queueMicrotask(() => {
    if (layers.some((other) => other.root === layer.root)) return;
    // What was opened from inside it goes back where it was opened from instead, across
    // places: a dialog over all of Matter opened from a window's sheet that closed beneath it.
    const back = layer.opener?.isConnected
      ? layer.opener
      : (firsts.get(layer.scope)?.opener ?? layer.opener);
    for (const other of [...layers, ...firsts.values()])
      if (other.opener && layer.root.contains(other.opener)) other.opener = back;
    if (wasTop) returnFocus(layer);
  });
}

/** Focuses `target`, or the sheet that has since opened over it. */
function refocus(target: HTMLElement): void {
  const over = layers.findLast((layer) => layer.scope?.contains(target));
  const top = over?.scope ? topOf(over.scope) : undefined;
  if (top && !top.contains(target)) focusInto(top);
  else focusBack(target);
}

function returnFocus(closed: Layer): void {
  // A window's dialog gives the focus back only in the window the person is in, and not while
  // they answer one of Matter's own cards: they may have moved on.
  if (!closed.active() || (closed.scope && inOverlay(document.activeElement))) {
    if (!topOf(closed.scope)) firsts.delete(closed.scope);
    return;
  }
  const next = topOf(closed.scope);
  const opener = closed.opener?.isConnected ? closed.opener : null;
  if (next) {
    if (opener && next.contains(opener)) focusBack(opener);
    else focusInto(next);
    return;
  }
  const target = opener ?? firsts.get(closed.scope)?.opener;
  firsts.delete(closed.scope);
  if (target?.isConnected) refocus(target);
}

type BackdropProps = {
  children: ReactNode;
  onClose: () => void;
  /** The accessible name of the click-outside area. */
  label?: string;
  /** False holds the dialog open: Escape and the page's Back stop at it, closing nothing,
   * and a click outside passes it by. */
  dismissible?: boolean;
};

/** A dialog's scrim. A dialog drawn in a window covers that window's body, as a sheet, and
 *  leaves Matter's other windows and its own header usable: a quark's, and one of Matter's own
 *  windows' (Settings, Marketplace). One drawn in no window, as Matter's waiting card, or a
 *  quark's outside Matter's window (its own tests), covers all of Matter. In the hand its
 *  panel (`ModalPanel`) is the one sheet, which a finger drags away unless it is held. */
export function ModalBackdrop({
  children,
  onClose,
  label = "Close dialog",
  dismissible = true,
}: BackdropProps) {
  const overlay = useRef<HTMLDivElement>(null);
  const quark = useContext(QuarkScopeContext);
  const frame = useContext(WindowFrameContext);
  // Read when it opens and closes, so the latest the frame said.
  const active = useEffectEvent(() => frame?.active ?? true);
  const sheet = frame?.dialogs?.body ?? null;
  // In a window that isn't drawn yet, the dialog waits for it rather than covering all of
  // Matter for a moment.
  const waiting = frame !== null && frame.dialogs === null;
  // Undismissible (at work), it stays on top and takes Escape, closing nothing.
  useEscapeLayer(onClose, !waiting, () => (sheet ? windowOf(sheet) : null), {
    held: !dismissible,
  });
  useLayoutEffect(() => {
    const root = overlay.current;
    // Over all of Matter, the dialog is where the person is.
    return root ? openLayer(root, sheet, () => !sheet || active()) : undefined;
  }, [sheet]);
  useSheetMotion(overlay, { on: useSheets() && !waiting, held: !dismissible, onClose });
  if (waiting) return null;
  // Over all of Matter it goes on <body>, not inside a window: a glass window has a
  // backdrop-filter, which makes it the containing block of fixed descendants, so an overlay
  // inside it couldn't cover the viewport. A quark's dialog takes the quark's mark, so the
  // quark's scoped CSS still reaches it.
  const mark = quark ? scopeMark(quark.id) : undefined;
  return createPortal(
    <div
      ref={overlay}
      className={`dialog-backdrop matter-modal-backdrop${sheet ? " matter-modal-backdrop--sheet" : ""}`}
      // At work: a card it may wait on stays over it (sheet.css).
      data-held={!dismissible || undefined}
      {...mark}
    >
      <DialogBackdrop label={label} onClose={onClose} dismissible={dismissible} />
      {children}
    </div>,
    frame?.dialogs?.layer ?? document.body,
  );
}

/** A dialog is named by exactly one of a label or the ID of its heading. */
type Named =
  | { "aria-labelledby": string; "aria-label"?: never }
  | { "aria-label": string; "aria-labelledby"?: never };
type PanelOf<Attributes> = Omit<Attributes, "aria-label" | "aria-labelledby"> &
  Named & { width: ModalWidth };
type PanelProps =
  | ({ as?: "div" } & PanelOf<HTMLAttributes<HTMLDivElement>>)
  | ({ as: "form" } & PanelOf<FormHTMLAttributes<HTMLFormElement>>);

export function ModalPanel(props: PanelProps) {
  const handle = useSheets() && <SheetHandle />;
  const dialog = {
    role: "dialog",
    "aria-modal": "true",
    tabIndex: -1,
    className: ["dialog-content", "matter-modal-content", `matter-modal-content--${props.width}`]
      .concat(props.className ? [props.className] : [])
      .join(" "),
  } as const;
  if (props.as === "form") {
    const { as: _form, width: _width, children, ...form } = props;
    return (
      <form {...form} {...dialog}>
        {handle}
        {children}
      </form>
    );
  }
  const { as: _div, width: _width, children, ...div } = props;
  return (
    <div {...div} {...dialog}>
      {handle}
      {children}
    </div>
  );
}
