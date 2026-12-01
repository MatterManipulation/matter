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
}
const closers: Closer[] = [];
let attached = false;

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
 *  root (home, a window's list), which the page's Back leaves in place (`dismissTop`). */
export function useEscapeLayer(
  onClose: () => void,
  enabled = true,
  within?: () => Element | null,
  { held = false, root = false }: { held?: boolean; root?: boolean } = {},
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
    };
    closers.push(closer);
    return () => {
      const at = closers.lastIndexOf(closer);
      if (at >= 0) closers.splice(at, 1);
    };
  }, [enabled, root]);
}

/** Whether an open layer takes an Escape pressed at `target`. */
export const escapeTakenAt = (target: EventTarget | null): boolean =>
  topmostFor(target) !== undefined;

/** What the page's Back met on top: a layer it closed, one that won't close now, or none. */
export type Dismissed = "closed" | "held" | "none";

/**
 * Dismisses what is on top for the page's Back, as Escape would: the newest
 * layer that isn't held to another place than `scope` (the window in front,
 * whose drawers, sheets and Find are its; none while home shows over every
 * window). One out of reach, under what covers it, is no layer then. A held
 * layer stays and answers `held`; a root with nothing open in it or over it, or
 * nothing open, answers `none`.
 */
export function dismissTop(scope: Element | null): Dismissed {
  /** Where a window's root was met: what is under it is out of Back's reach. */
  let root: Element | undefined;
  for (const closer of closers.toReversed()) {
    const within = closer.within?.();
    if (within?.closest("[inert]")) continue;
    if (within && !(scope !== null && (within.contains(scope) || scope.contains(within)))) continue;
    if (root && !(within && root.contains(within))) continue;
    if (closer.root && !within) return "none";
    if (closer.root && within) root = within;
    else if (closer.held()) return "held";
    else {
      closer.close();
      return "closed";
    }
  }
  return "none";
}
