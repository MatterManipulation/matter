/** Which conversation Matter's Find command is for: the one place that decides. */

/** Each conversation drawn now, by the area the key reaches it in, its box included. */
const areas = new Map<Element, () => void>();

/** `area` is a conversation drawn now, until the returned function is called. */
export function drawnForFind(area: Element, onFind: () => void): () => void {
  areas.set(area, onFind);
  return () => {
    areas.delete(area);
  };
}

/** Runs the find registered by this conversation. */
export function runFind(area: Element): void {
  areas.get(area)?.();
}

const first = (elements: Element[]) =>
  elements.sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  )[0];

/**
 * The conversation a key pressed at `target` is for. Pressed in one, that one
 * (the innermost, as a side question's inside its owner's). Pressed on the page
 * itself, as after a click on an answer's words or a reload: the first in the
 * window the person is in, a dialog Matter marks `aria-current`, and where no
 * conversation is in a window (a page of one's own), the only one drawn.
 * Pressed anywhere else, as in another window's field, none. One out of reach
 * is none of them, but for what `under` alone hides: the body under its sheet.
 */
export function findOwner(target: EventTarget | null, under?: Element | null): Element | undefined {
  const drawn = [...areas.keys()].filter((area) => {
    const hidden = area.closest('[inert], [aria-hidden="true"]');
    return area.isConnected && (!hidden || (hidden === under && !hidden.matches("[inert]")));
  });
  const page = target === document.body || target === document.documentElement || target === null;
  if (!page) {
    if (!(target instanceof Node)) return undefined;
    const holding = drawn.filter((area) => area.contains(target));
    return holding.find((area) => !holding.some((other) => other !== area && area.contains(other)));
  }
  const windowed = drawn.filter((area) => area.closest('[role="dialog"]'));
  if (!windowed.length) return drawn.length === 1 ? drawn[0] : undefined;
  return first(windowed.filter((area) => area.closest('[role="dialog"][aria-current]')));
}
