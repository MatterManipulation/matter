import type { ConversationPlace } from "./Transcript.tsx";
/** Where `element` is laid out in the conversation `scroller` scrolls: rows
 * animate in, and one placed by where it is drawn mid-animation lands off. */
export function laidOutTop(element: HTMLElement, scroller: HTMLElement): number {
  let top = 0;
  for (
    let at: Element | null = element;
    at instanceof HTMLElement && at !== scroller;
    at = at.offsetParent
  )
    top += at.offsetTop;
  return top;
}

/** The drawn row at the top of `scroller`'s view, and how far above the
 * view's top it starts: where the conversation opens again. */
export function topRow(scroller: HTMLElement, content: HTMLElement): ConversationPlace["scroll"] {
  for (const row of content.querySelectorAll<HTMLElement>(":scope > [data-row]")) {
    const top = laidOutTop(row, scroller);
    if (top + row.offsetHeight > scroller.scrollTop)
      return { row: row.dataset.row ?? "", above: scroller.scrollTop - top };
  }
  return undefined;
}

/** `top` on the nearest whole device pixel at `ratio` device pixels a CSS
 * pixel: where the browser puts a scroll position. */
export function onDevicePixel(top: number, ratio: number): number {
  const scale = ratio > 0 ? ratio : 1;
  return Math.round(top * scale) / scale;
}

/** Whether the view, at `view` now and last drawn at `seen`, has moved on
 * from the place `held` keeps: past the room under it, which runs `spare`
 * further, and a pixel of rounding, and drawn there. The person scrolling
 * into that spare room hasn't. */
export function movedOn(view: number, seen: number, held: number, spare: number): boolean {
  const past = held + spare + 1;
  return view > past && seen > past;
}
