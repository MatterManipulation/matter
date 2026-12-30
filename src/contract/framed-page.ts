// What an agent's page in a frame on a paired device says to Matter's page,
// which can't see into it: its height as it lays out, and the wheel, touch
// and Escape that Matter's page otherwise never hears.

/** The name a framed page's words to Matter's page are under. */
export const FRAMED_WORD = "matterPage";

/**
 * Runs in the page, ahead of its own scripts. The height is the page's own:
 * its content's, though the frame is taller, and past the frame what it
 * scrolls. It is measured as the page loads as well as when it changes size,
 * since a browser doesn't lay out a frame that is still out of sight.
 */
export const FRAMED_SCRIPT = `<script>(() => {
  const root = document.documentElement;
  const say = (word) => parent.postMessage({ ${FRAMED_WORD}: word }, "*");
  const measure = () => say({
    kind: "height",
    height: Math.ceil(root.scrollHeight > innerHeight ? root.scrollHeight : root.getBoundingClientRect().height),
  });
  const sized = new ResizeObserver(measure);
  addEventListener("DOMContentLoaded", () => {
    sized.observe(root);
    if (document.body) sized.observe(document.body);
  });
  addEventListener("load", measure);
  for (const type of ["wheel", "touchmove"])
    addEventListener(type, () => say({ kind: "wheel" }), { passive: true });
  addEventListener("keydown", (event) => { if (event.key === "Escape") say({ kind: "escape" }); });
})()</script>`;
