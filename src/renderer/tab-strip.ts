import { useEffect, useRef } from "react";

/** The scroll that brings the span from `start` to `end` into a strip
 * `room` wide, moving as little as it can; its start wins where it is
 * wider than the strip. */
export const scrollToShow = (scroll: number, room: number, start: number, end: number) =>
  Math.min(Math.max(scroll, end - room), start);

/** Both window and Settings tabs keep the chosen tab in view when the
 * selection, tab list or available width changes. No scroll while idle.
 * `shared` is the scroll of strips that stand for one another: one that comes
 * into sight starts where the last one seen was left. `cover` lies over the
 * strip's end: the strip scrolls that much further, so every tab can be
 * brought clear of it (`--tabs-covered`). */
export function useTabStrip(
  front: number,
  count: number,
  enabled = true,
  shared?: { current: number },
  cover: HTMLElement | null = null,
) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = strip.current;
    if (!enabled || !element || count === 0) return;
    let seen = false;
    let covered = 0;
    const bring = (tab: Element) => {
      const offset = element.getBoundingClientRect().left - element.scrollLeft;
      const { left, right } = tab.getBoundingClientRect();
      const edge =
        Number.parseFloat(getComputedStyle(element).getPropertyValue("--tabs-fade")) || 0;
      element.scrollLeft = scrollToShow(
        element.scrollLeft,
        element.clientWidth - covered,
        left - offset - edge,
        right - offset + edge,
      );
    };
    const show = () => {
      const tab = element.children[front];
      if (!tab) return;
      // Out of sight (behind another tab) it has no place to keep.
      const hidden = element.clientWidth === 0;
      if (hidden) {
        seen = false;
        return;
      }
      if (shared && !seen) element.scrollLeft = shared.current;
      seen = true;
      covered = cover
        ? Math.max(0, element.getBoundingClientRect().right - cover.getBoundingClientRect().left)
        : 0;
      element.style.setProperty("--tabs-covered", `${covered}px`);
      bring(tab);
    };
    // The browser leaves what is partly in sight where it is, under the cover.
    // By the keyboard alone: a press moves nothing under its pointer.
    const focused = ({ target }: FocusEvent) => {
      if (covered === 0 || !(target instanceof Element) || !target.matches(":focus-visible"))
        return;
      const tab = [...element.children].find((each) => each.contains(target));
      if (tab) bring(tab);
    };
    show();
    const keep = () => {
      if (shared && element.clientWidth > 0) shared.current = element.scrollLeft;
    };
    element.addEventListener("scroll", keep, { passive: true });
    element.addEventListener("focusin", focused);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(show);
    observer?.observe(element);
    if (cover) observer?.observe(cover);
    return () => {
      element.removeEventListener("scroll", keep);
      element.removeEventListener("focusin", focused);
      observer?.disconnect();
    };
  }, [enabled, front, count, shared, cover]);
  return strip;
}
