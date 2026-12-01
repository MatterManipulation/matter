import { useEffect, useEffectEvent } from "react";

/** A window's list that covers its page, a compact page's sidebar: the
 * window's own root, which the page's Back shows before it goes home. */
interface WindowList {
  readonly within: () => Element | null;
  readonly shown: boolean;
  readonly show: () => void;
}
const lists = new Set<WindowList>();

/** Says the window `within` is in has a list there, `shown` or put away. */
export function useWindowList(
  within: () => Element | null,
  enabled: boolean,
  shown: boolean,
  show: () => void,
): void {
  const inside = useEffectEvent(within);
  const showNow = useEffectEvent(show);
  useEffect(() => {
    if (!enabled) return;
    const list: WindowList = { within: () => inside(), shown, show: () => showNow() };
    lists.add(list);
    return () => void lists.delete(list);
  }, [enabled, shown]);
}

/** The list of the window drawn in `frame`, its outermost. */
export function windowList(frame: Element | null): Pick<WindowList, "shown" | "show"> | undefined {
  if (!frame) return undefined;
  let found: WindowList | undefined;
  for (const list of lists) {
    const at = list.within();
    if (!at || !frame.contains(at)) continue;
    if (!found || at.contains(found.within())) found = list;
  }
  return found;
}
