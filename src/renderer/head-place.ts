import { createContext, useContext, useEffectEvent, useLayoutEffect } from "react";
import type { WindowTitle } from "./window-places.ts";

/** Where one of Matter's own windows is, as a phone's pill says it: the
 * place after the window's name ("Settings · Code"), and Back to the place
 * it is part of, where it is part of one. */
export interface HeadPlace {
  readonly place: string;
  readonly back?: { readonly label: string; onBack(): void };
  /** The computer the place is of, where nothing on its page names it. */
  readonly computer?: WindowTitle["computer"];
}

/** Says `place` in the window's pill until the returned function is called
 * (`WindowFrame`): none outside a window. */
export const HeadPlaceContext = createContext<((place: HeadPlace) => () => void) | null>(null);

/** Names the window's place in its pill while `place` is given and the view
 * is drawn: a compact window's, which has no head row of its own. */
export function useHeadPlace(
  place: string | undefined,
  back?: HeadPlace["back"],
  computer?: WindowTitle["computer"],
) {
  const show = useContext(HeadPlaceContext);
  const label = back?.label;
  const { name, icon } = computer ?? {};
  const onBack = useEffectEvent(() => back?.onBack());
  useLayoutEffect(() => {
    if (!show || place === undefined) return;
    return show({
      place,
      ...(label === undefined ? {} : { back: { label, onBack: () => onBack() } }),
      ...(name === undefined ? {} : { computer: { name, ...(icon ? { icon } : {}) } }),
    });
  }, [show, place, label, name, icon]);
}
