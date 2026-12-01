import { tabStops } from "./tab-stops.ts";

/** A marked element takes the first focus only when it can hold it. */
function usable(element: HTMLElement | null): HTMLElement | null {
  return element && element.tabIndex > -1 && !element.hasAttribute("disabled") ? element : null;
}

/** Leaves a focus already inside `root` alone; otherwise focuses the element marked for it,
 *  then an `autofocus` one, then the first stop, then the dialog itself. */
export function focusInto(root: HTMLElement): void {
  const current = document.activeElement;
  if (current instanceof HTMLElement && root.contains(current)) return;
  const marked = (selector: string) => usable(root.querySelector<HTMLElement>(selector));
  const target =
    marked("[data-modal-initial-focus]") ??
    marked("[autofocus]") ??
    tabStops(root)[0] ??
    root.querySelector<HTMLElement>("[role='dialog']");
  target?.focus();
}
