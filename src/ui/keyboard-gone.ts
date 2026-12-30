/** The least a page grows by as a phone's keyboard goes: more than a
 * browser's own bars fold away. */
export const KEYBOARD_LEAST = 100;

/** How long after the page turned it may still grow as the turn's own: the
 * keyboard goes as the page turns, a moment after it has its new width. */
const TURN_SETTLES_MS = 1000;

/** The page as the keyboard leaves it, on any phone: where the page itself
 * keeps its size under the keyboard, this view of it doesn't. The screen's own
 * width says a turn the page hasn't its width for yet. */
const pageSize = () => ({
  width: window.visualViewport?.width ?? window.innerWidth,
  height: window.visualViewport?.height ?? window.innerHeight,
  screen: window.screen.width,
});

const hearing = new Set<() => void>();
/** A phone's app says its keyboard goes, where the page keeps its size under it (`onKeyboardGone`). */
export function keyboardGoes(): void {
  for (const gone of hearing) gone();
}

/** Runs `gone` each time a phone's keyboard goes, until the returned stop: it
 * goes with the focus kept in its field, so no blur says it. */
export function onKeyboardGone(gone: () => void): () => void {
  let least = pageSize();
  let turned = Number.NEGATIVE_INFINITY;
  const resized = () => {
    const now = pageSize();
    if (now.width !== least.width || now.screen !== least.screen) {
      turned = performance.now();
      least = now;
      return;
    }
    const grew = now.height - least.height;
    if (grew > 0 && grew <= KEYBOARD_LEAST) return;
    least = now;
    if (grew > 0 && performance.now() - turned > TURN_SETTLES_MS) gone();
  };
  const view = window.visualViewport;
  hearing.add(gone);
  window.addEventListener("resize", resized);
  view?.addEventListener("resize", resized);
  return () => {
    hearing.delete(gone);
    window.removeEventListener("resize", resized);
    view?.removeEventListener("resize", resized);
  };
}
