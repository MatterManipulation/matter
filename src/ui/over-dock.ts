import { useLayoutEffect } from "react";

/** How far over the dock's top its scrollers are looked for, and where across it. */
const JUST_OVER = 2;
const ACROSS = [0.1, 0.5, 0.9];

/** Marks what scrolls down to the dock (`data-over-dock`), whose words fade
 * out over it (compact.css): the scrollers just over `foot`, a list's and a
 * page's side by side, looked for again as the side or its size changes. What
 * only arrives inside one of them, as an answer being written, is no reason to
 * look: that reads the layout, and an answer brings it many times a second. */
export function useOverDock(foot: HTMLElement | null) {
  useLayoutEffect(() => {
    const side = foot?.parentElement;
    if (!foot || !side || typeof document.elementsFromPoint !== "function") return;
    let marked: readonly HTMLElement[] = [];
    let frame = 0;
    // A foot not drawn, a conversation's, whose box is its own, has nothing over it.
    let drawn = foot.offsetHeight > 0;
    const mark = (found: readonly HTMLElement[]) => {
      for (const each of marked) if (!found.includes(each)) delete each.dataset.overDock;
      for (const each of found) if (!marked.includes(each)) each.dataset.overDock = "";
      marked = found;
    };
    const look = () => {
      frame = 0;
      const at = foot.getBoundingClientRect();
      const over = ACROSS.flatMap(
        (part) =>
          document
            .elementsFromPoint(at.left + at.width * part, at.top - JUST_OVER)
            .find((each) => side.contains(each) && !foot.contains(each)) ?? [],
      );
      // Covered, as by the list, the page has nothing there: its marks stay.
      if (over.length === 0) return;
      mark(over.flatMap((each) => scrollerAt(each, side, at.top) ?? []));
    };
    const again = () => {
      frame ||= requestAnimationFrame(look);
    };
    if (drawn) look();
    const changed = new MutationObserver((changes) => {
      const inside = ({ target }: MutationRecord) => marked.some((each) => each.contains(target));
      if (drawn && !changes.every(inside)) again();
    });
    changed.observe(side, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "inert"],
    });
    const sized = new ResizeObserver((entries) => {
      const own = entries.find(({ target }) => target === foot);
      if (own) drawn = (own.borderBoxSize[0]?.blockSize ?? 0) > 0;
      if (drawn) again();
    });
    sized.observe(side);
    sized.observe(foot);
    // A list eases into its place beside the page.
    side.addEventListener("transitionend", again);
    return () => {
      side.removeEventListener("transitionend", again);
      cancelAnimationFrame(frame);
      changed.disconnect();
      sized.disconnect();
      mark([]);
    };
  }, [foot]);
}

/** The nearest scroller around `from`, within `side`, that ends at `foot`. */
function scrollerAt(from: Element, side: Element, foot: number): HTMLElement | undefined {
  for (let at: Element | null = from; at && side.contains(at); at = at.parentElement) {
    if (!(at instanceof HTMLElement) || !/auto|scroll/.test(getComputedStyle(at).overflowY))
      continue;
    if (Math.abs(at.getBoundingClientRect().bottom - foot) <= JUST_OVER) return at;
  }
  return undefined;
}
