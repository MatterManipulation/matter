import { type RefObject, useLayoutEffect } from "react";

/** Where toasts hang in compact: under the title row (`--notice-top`, compact.css),
 * or below an open title-pill sheet or asking notification card (`--toast-top`). */
export const NOTICE_TOP = { top: "var(--toast-top, var(--notice-top))" };

/** Active compact overlays hanging under the title row whose bottom edge the
 * toast stack clears: the title pill's sheet and asking notification cards. */
const holders = new Set<HTMLElement>();
const roots = new Set<HTMLElement>();
let observer: ResizeObserver | null = null;
let listeningResize = false;

function rootOf(el: HTMLElement): HTMLElement {
  return (
    el.closest<HTMLElement>(".app-root") ??
    document.querySelector<HTMLElement>(".app-root") ??
    document.documentElement
  );
}

/** Untransformed bottom of `el` relative to `root`'s top (so entry animations
 * like `waiting-drop`'s translateY/scale don't report a short height). */
function bottomIn(el: HTMLElement, root: HTMLElement): number {
  const rootTop = root.getBoundingClientRect().top;
  if (getComputedStyle(el).position === "fixed") {
    const fixedBottom = el.offsetTop + el.offsetHeight;
    return el.offsetParent === root ? fixedBottom : fixedBottom - rootTop;
  }
  return el.getBoundingClientRect().bottom - rootTop;
}

function sync(): void {
  const bottoms = new Map<HTMLElement, number>();
  for (const el of holders) {
    if (!el.isConnected || el.closest("[hidden]")) continue;
    const root = rootOf(el);
    if (!root.hasAttribute("data-compact")) continue;
    const bottom = bottomIn(el, root);
    if (bottom > (bottoms.get(root) ?? 0)) bottoms.set(root, bottom);
  }
  for (const [root, bottom] of bottoms) {
    roots.add(root);
    root.style.setProperty(
      "--toast-top",
      `max(var(--notice-top), calc(${Math.ceil(bottom)}px + var(--notice-gap, 8px)))`,
    );
  }
  for (const root of [...roots]) {
    if (!bottoms.has(root)) {
      root.style.removeProperty("--toast-top");
      roots.delete(root);
    }
  }
}

function ensureObservers(): void {
  if (!observer && typeof ResizeObserver !== "undefined") observer = new ResizeObserver(sync);
  if (!listeningResize) {
    window.addEventListener("resize", sync);
    listeningResize = true;
  }
}

function dropObserversIfIdle(): void {
  if (holders.size > 0) return;
  observer?.disconnect();
  observer = null;
  if (listeningResize) {
    window.removeEventListener("resize", sync);
    listeningResize = false;
  }
}

/** Keeps compact toasts starting below `target` (by element ref or DOM id) while
 * `active` is true, updating as it resizes and clearing when it closes. */
export function useToastClearance(
  target: RefObject<HTMLElement | null> | string,
  active: boolean,
  watch?: unknown,
): void {
  useLayoutEffect(() => {
    if (!active) return;
    const el = typeof target === "string" ? document.getElementById(target) : target.current;
    if (!el) return;
    holders.add(el);
    ensureObservers();
    observer?.observe(el);
    sync();
    return () => {
      holders.delete(el);
      observer?.unobserve(el);
      sync();
      dropObserversIfIdle();
    };
  }, [target, active, watch]);
}
