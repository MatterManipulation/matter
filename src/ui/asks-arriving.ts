/** Who hears a card that asks the person arrive where they can answer it. */
const listeners = new Set<(card: HTMLElement) => void>();

/**
 * Says `card` now asks the person, drawn where they can answer it
 * (`useAskShown`). One copy of the kit serves every window of Matter's page,
 * so whatever listens hears it from any of them: an opened page gives way
 * to it. Heard once the commit that drew it is through, which would give
 * the focus back to what had it as that commit began.
 */
export function askArrived(card: HTMLElement): void {
  queueMicrotask(() => {
    for (const listener of [...listeners]) listener(card);
  });
}

/** Hears each card that arrives asking the person, from now until the
 * returned function is called: none that was already there. */
export function onAskArriving(listener: (card: HTMLElement) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
