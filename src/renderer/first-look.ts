/** Where the page keeps the background it last showed, which the head's
 * script (`matter-first-look`, inline in index.html, which can't import
 * this) paints before the page's first frame, so a dark Matter never starts
 * on the browser's white. */
const FIRST_LOOK_KEY = "matter:first-look";

/** Keeps `background`, in `scheme`, as the page's first paint. A page with no
 * storage (a private window, storage blocked) keeps nothing: its first paint
 * is the system's scheme's (`index.html`), and nothing else depends on it. */
export function rememberFirstLook(background: string, scheme: "light" | "dark"): void {
  try {
    localStorage.setItem(FIRST_LOOK_KEY, JSON.stringify({ background, scheme }));
  } catch {
    // No storage here: the next start paints the system's scheme first.
  }
}
