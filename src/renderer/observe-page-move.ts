// Adapted from Floating UI (MIT, © 2021 Floating UI contributors): packages/dom/src/autoUpdate.ts, observeMove.

/** The smallest share of a box in view an observer can tell from none: a box
 * that only touches the view's edge intersects it with no share in view. */
const SLIVER = 1e-7;

/**
 * Tells when `element`'s box is no longer where it was, or more or less of it
 * is in view where it stayed (what cuts it changed), without reading it at
 * rest: an IntersectionObserver whose root is cut to the box as it stands, so
 * any move changes how much of the box the root holds. Each change watches
 * again from where the box then is. A box none of which is in view is watched
 * against the whole view instead, for any of it coming in. Unlike its source
 * it starts no timer.
 *
 * Its limit, which callers state: a box larger than what clips it on both
 * sides of an axis can shift along that axis with the same share in view, and
 * is then heard at the next resize, scroll or layout.
 */
export function observePageMove(element: HTMLElement, changed: () => void): () => void {
  const view = element.ownerDocument.documentElement;
  let observer: IntersectionObserver | undefined;
  /** Watches from where the box is now: for the share of it in view changing,
   * or with `"none"` of it in view, for any of it showing. */
  const watch = (inView: number | "none" = 1) => {
    observer?.disconnect();
    const seen = element.getBoundingClientRect();
    const margins =
      inView === "none"
        ? [0, 0, 0, 0]
        : [
            -Math.floor(seen.top),
            -Math.floor(view.clientWidth - seen.right),
            -Math.floor(view.clientHeight - seen.bottom),
            -Math.floor(seen.left),
          ];
    let first = true;
    const mine = new IntersectionObserver(
      (entries) => {
        // A callback queued before it was stopped or replaced.
        if (observer !== mine) return;
        const now = element.getBoundingClientRect();
        const share = entries.at(-1)?.intersectionRatio ?? 0;
        const initial = first;
        first = false;
        if (
          now.x !== seen.x ||
          now.y !== seen.y ||
          now.width !== seen.width ||
          now.height !== seen.height
        ) {
          watch();
          changed();
          return;
        }
        // The box stayed. Watched for any of it showing, some now does.
        if (inView === "none" ? !share : initial && share === inView) return;
        // More or less of it is in view than was watched for: the view around
        // it changed, or what cuts it, even between a watch and its first word.
        // A first word narrows the watch to the share there is; a later one
        // measures again from the box, whose margins are stale.
        watch(inView === "none" || !initial ? 1 : share || "none");
        changed();
      },
      {
        root: element.ownerDocument,
        rootMargin: margins.map((margin) => `${margin}px`).join(" "),
        // A share in view is left by less showing, and by a sliver more.
        threshold: inView === "none" ? [0, SLIVER] : [inView, Math.min(1, inView + SLIVER)],
      },
    );
    observer = mine;
    mine.observe(element);
  };
  watch();
  return () => {
    observer?.disconnect();
    observer = undefined;
  };
}
