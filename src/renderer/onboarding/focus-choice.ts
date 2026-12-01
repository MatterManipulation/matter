/** Puts the focus on a set of choices as a card shows it: on its pressed
 * one, else its first, never on one that is disabled. */
export function focusChoice(group: Element | null | undefined) {
  const choice =
    group?.querySelector<HTMLElement>('button[aria-pressed="true"]:not(:disabled)') ??
    group?.querySelector<HTMLElement>("button:not(:disabled)");
  choice?.focus({ preventScroll: true });
}
