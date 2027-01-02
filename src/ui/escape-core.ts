import { useEffect, useEffectEvent } from "react";

/**
 * Escape closes the topmost open layer (a dialog, a menu, a popover) and only that one. A
 * listener per layer would see the same keydown, so a confirm over an open menu would close both;
 * instead one window listener calls the newest closer on this stack. An Escape something nearer
 * the focus already handled (`preventDefault`) closes nothing. A layer held in one window, as a
 * quark's dialog is, takes only the Escape pressed in that window.
 */
interface Closer {
  close(): void;
  within?: () => Element | null;
  /** Open, and not to be closed now (a busy sheet): Escape stops at it, closing nothing. */
  held(): boolean;
  /** A root, the page's (home) or a window's (its list): Escape closes it, the
   * page's Back never does (`dismissTop`). */
  root: boolean;
  /** Over the page and none of it (a phone's card): the page's own arrow passes it by. */
  aside: boolean;
  /** No place to go back from (an opened message box): the page's own arrow closes
   * it on its way, and goes on. */
  onWay: boolean;
}
const closers: Closer[] = [];
let attached = false;
const hearing = new Set<() => void>();
const changed = () => {
  for (const heard of hearing) heard();
};

/** Tells `heard` as each layer comes or goes, until the answer is called. */
export function onLayers(heard: () => void): () => void {
  hearing.add(heard);
  return () => void hearing.delete(heard);
}

/** The newest layer an Escape pressed at `target` closes. */
const topmostFor = (target: EventTarget | null): Closer | undefined =>
  closers.findLast((closer) => {
    const within = closer.within?.();
    return !within || (target instanceof Node && within.contains(target));
  });

function closeTopmost(event: KeyboardEvent): void {
  // An input method's Escape ends its composition: nothing closes on it.
  if (event.isComposing || event.keyCode === 229) return;
  const closer = topmostFor(event.target);
  if (event.key === "Escape" && !event.defaultPrevented && closer) {
    event.preventDefault();
    if (!closer.held()) closer.close();
  }
}

/** A layer on Escape's one stack (`useEscapeToClose`), as Matter's own page uses it
 *  (`@matter/ui/host`). Turning `enabled` off withdraws it without unmounting; `held`, while
 *  true, keeps the layer on top but closes nothing (a sheet at work); `root` marks a
 *  root (home, a window's list), which the page's Back leaves in place (`dismissTop`);
 *  `aside`, one the arrow in the page's head passes by; `onWay`, one it closes as it goes on. */
export function useEscapeLayer(
  onClose: () => void,
  enabled = true,
  within?: () => Element | null,
  {
    held = false,
    root = false,
    aside = false,
    onWay = false,
  }: { held?: boolean; root?: boolean; aside?: boolean; onWay?: boolean } = {},
): void {
  const close = useEffectEvent(onClose);
  const inside = useEffectEvent(() => within?.() ?? null);
  const holding = useEffectEvent(() => held);
  useEffect(() => {
    if (!enabled) return;
    if (!attached) {
      window.addEventListener("keydown", closeTopmost);
      attached = true;
    }
    // One closer per registration, not per render: an outer dialog that re-renders must not
    // climb above an inner one. Turning `enabled` back on does put it on top, which suits the
    // dialogs that toggle it: a confirm is always the topmost surface.
    const closer: Closer = {
      close: () => close(),
      within: () => inside(),
      held: () => holding(),
      root,
      aside,
      onWay,
    };
    closers.push(closer);
    changed();
    return () => {
      const at = closers.lastIndexOf(closer);
      if (at >= 0) closers.splice(at, 1);
      changed();
    };
  }, [enabled, root, aside, onWay]);
}

/** Whether an open layer takes an Escape pressed at `target`. */
export const escapeTakenAt = (target: EventTarget | null): boolean =>
  topmostFor(target) !== undefined;

/** What the page's Back met on top: a layer it closed, one that won't close now, or none. */
export type Dismissed = "closed" | "held" | "none";

/**
 * What is on top for the page's Back, as Escape would find it: the newest
 * layer that isn't held to another place than `scope` (the window in front,
 * whose drawers, sheets and Find are its; none while home shows over every
 * window). One out of reach, under what covers it, is no layer then. None
 * under a root with nothing open in it or over it. For the `arrow` in the
 * page's head, none that is `aside`, nor one it has closed already (`gone`).
 */
function onTop(scope: Element | null, arrow = false, gone?: Closer): Closer | undefined {
  // A window's sheets are drawn beside its frame, in the one place of both.
  const place = scope?.closest("[data-window-id]") ?? scope;
  /** Where a window's root was met: what is under it is out of Back's reach. */
  let root: Element | undefined;
  for (const closer of closers.toReversed()) {
    if (closer === gone || (arrow && closer.aside)) continue;
    const within = closer.within?.();
    if (within?.closest("[inert]")) continue;
    if (within && !(place !== null && (within.contains(place) || place.contains(within)))) continue;
    if (root && !(within && root.contains(within))) continue;
    if (!closer.root) return closer;
    if (!within) return undefined;
    root = within;
  }
  return undefined;
}

/** What `dismissTop` would answer now, closing nothing. */
export function peekTop(scope: Element | null): Dismissed {
  const top = onTop(scope);
  if (!top) return "none";
  return top.held() ? "held" : "closed";
}

/** What the layer on top is held to, as `peekTop` finds it: none for one held to nothing. */
export const topWithin = (scope: Element | null): Element | null =>
  onTop(scope)?.within?.() ?? null;

/** Dismisses what is on top for the page's Back: a layer at work stays and
 * answers `held`; a root, or nothing open, `none`. */
export function dismissTop(scope: Element | null, arrow = false): Dismissed {
  let top = onTop(scope, arrow);
  if (arrow && top?.onWay) {
    top.close();
    top = onTop(scope, arrow, top);
  }
  if (!top) return "none";
  if (top.held()) return "held";
  top.close();
  return "closed";
}
