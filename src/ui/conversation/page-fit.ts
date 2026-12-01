/** The most of a page's height the conversation fits its frame to: any page
 * shows whole, as part of the reply, and this stops only one whose height
 * follows its frame's (a box in `vh`), which scrolls inside from here. */
export const PAGE_HEIGHT_FIT = 20_000;

/** How soon a page must answer a change of its frame for the answer to count
 * as the frame's doing. A person's toggle takes longer; a page whose height
 * follows its frame's answers within a few frames. */
export const FLIP_MS = 1_000;

/** A page's height as its frame fits it: the last it laid out to, the height
 * the check drew it at, the change before and when it was made, the report a
 * page whose height follows its frame's would give next, and whether fitting
 * has stopped. */
export type PageFit = {
  height: number;
  drawn: number;
  left?: { height: number; at: number };
  next?: number;
  settled?: true;
};

/** A page's fit before it has laid out in its frame: the height the check drew it at. */
export const fitFrom = (drawn: number): PageFit => ({ height: drawn, drawn });

/** The fit once the page reports `reported` at `at`. Fitting converges
 * whatever the page does:
 * - A report of the frame's own height is the frame talking, not the page (a
 *   page in `height: 100%`, or `min-height: 100vh`, fills whatever it is
 *   given): it changes nothing. A page that grows to fill the frame's spare
 *   pixel fits it exactly.
 * - A page that grows again at once by just what its frame grew (a box in
 *   `vh` under other content) follows its frame: it stands at the height the
 *   check drew it at, scrolls inside, and isn't fitted again.
 * - A page that goes back at once to the height it just left (a media query
 *   on height) keeps the larger of the two, scrolls inside, and isn't fitted again. */
export function fitPage(fit: PageFit, reported: number, at: number): PageFit {
  if (fit.settled) return fit;
  // What a frame-following page would answer holds for its next report alone.
  const { next, ...now } = fit;
  if (reported === fit.height || reported === frameHeight(fit)) return now;
  const recent = fit.left !== undefined && at - fit.left.at < FLIP_MS;
  if (recent && reported === next) return { height: fit.drawn, drawn: fit.drawn, settled: true };
  if (recent && reported === fit.left?.height)
    return { height: Math.max(fit.height, reported), drawn: fit.drawn, settled: true };
  return {
    height: reported,
    drawn: fit.drawn,
    left: { height: fit.height, at },
    next: reported + (reported - fit.height),
  };
}

/** The height of a page's frame in the conversation: the page's own, so it
 * reads whole as part of the reply, up to `PAGE_HEIGHT_FIT`, past which it
 * scrolls inside, and a pixel more. A page reports its height rounded, so
 * without that pixel one that fits could be left a fraction of one to scroll,
 * and a wheel over it would scroll that fraction and stop; with nothing to
 * scroll, the wheel goes on to the conversation, as over any frame. */
export const frameHeight = (fit: PageFit) => Math.min(Math.max(fit.height, 1), PAGE_HEIGHT_FIT) + 1;
