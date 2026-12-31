import { onLayers, within } from "@matter/ui/host";
import { type RefObject, useSyncExternalStore } from "react";

/** What the person opens over a card in the hand (sheet.css): a sheet, or a
 * dialog they can put away; none in a window under home, which hides them. */
const SHEETS =
  ":root[data-hand] :is(.matter-sheets, .matter-modal-backdrop:not([data-held])):not([data-leaving], [hidden] *, .matter-workspace[data-home] *)";

/** Whether a sheet lies over `card` that isn't its own, as its "…" is. */
export const underSheet = (card: HTMLElement | null) =>
  [...document.querySelectorAll(SHEETS)].some((sheet) => !card || !within(card, sheet));

/** Tells `heard` as a sheet may have come or gone, or a dialog gone to work. */
const onSheets = (heard: () => void) => {
  const stop = onLayers(heard);
  const work = new MutationObserver(heard);
  work.observe(document.body, { subtree: true, attributeFilter: ["data-held"] });
  return () => {
    stop();
    work.disconnect();
  };
};

/** `underSheet`, as it changes. */
export const useUnderSheet = (card: RefObject<HTMLElement | null>): boolean =>
  useSyncExternalStore(onSheets, () => underSheet(card.current));
