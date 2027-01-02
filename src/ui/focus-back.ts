import { pageInHand } from "./use-compact.ts";

/** Gives `target` the focus as the page moves it, by no key of the person's:
 * in the hand no ring is drawn for it, though what they did last was type. */
export function moveFocus(target: HTMLElement | null | undefined, options?: FocusOptions): void {
  // Not in TypeScript's own `FocusOptions` yet.
  const quiet: FocusOptions & { focusVisible: boolean } = { ...options, focusVisible: false };
  target?.focus(pageInHand() ? quiet : options);
}

/**
 * Gives the focus back to `target`, the element that had it before Matter
 * took it (a card that closed, a window change): only one still in the page
 * and not a page a window draws in a webview of its own, whose focus Electron
 * throws on while it isn't attached, and then to the title of that window. A
 * quark's web page, which Matter keeps outside every window, takes it itself.
 * A focus that throws all the same leaves the focus where it is: giving it
 * back is a courtesy, never worth Matter's page.
 */
export function focusBack(target: Element | null, options?: FocusOptions): void {
  if (!(target instanceof HTMLElement) || !target.isConnected) return;
  const frame = target.closest("webview")?.closest("[data-window-id]");
  const to = frame ? windowTitle(frame) : target;
  try {
    moveFocus(to, options);
  } catch {
    // Left where it is.
  }
}

/** The title of `window`, a `[data-window-id]` element: what takes the
 * focus for the window as a whole. */
export const windowTitle = (window: Element) =>
  window.querySelector<HTMLElement>(".floating-window-drag");

/**
 * Holds the focus on `place` while what had it inside goes, as when the
 * button pressed there is replaced by what it brought: `place` takes the
 * focus until it loses it, so the focus doesn't fall to the page, and Tab
 * goes on from there into what replaced the button. A place that takes the
 * focus only now draws no ring for it.
 */
export function holdFocus(place: Element | null | undefined): void {
  if (!(place instanceof HTMLElement)) return;
  if (!place.hasAttribute("tabindex")) {
    place.tabIndex = -1;
    place.dataset.focusHeld = "";
    place.addEventListener(
      "blur",
      () => {
        place.removeAttribute("tabindex");
        delete place.dataset.focusHeld;
      },
      { once: true },
    );
  }
  place.focus({ preventScroll: true });
}
