import { useEffect, useEffectEvent } from "react";
import type { PageGrip } from "./page-motion.ts";

/** A window's list that covers its page, a compact page's sidebar: the
 * window's own root, which the page's Back shows before it goes home. */
interface WindowList {
  readonly shown: boolean;
  readonly show: () => void;
  /** Takes away the page over the item, while one shows (the end panel, in the hand). */
  readonly over?: (() => void) | undefined;
  /** In the hand, the pages' motion, which a finger and Back's preview move. */
  readonly pages?: { moving(): boolean; hold(): PageGrip } | undefined;
}
interface Listed {
  readonly within: () => Element | null;
  readonly read: () => WindowList;
}
const lists = new Set<Listed>();

/** Says the window `within` is in has a list there, as `read` tells it each
 * time it is asked. */
export function useWindowList(
  within: () => Element | null,
  enabled: boolean,
  read: () => WindowList,
): void {
  const inside = useEffectEvent(within);
  const now = useEffectEvent(read);
  useEffect(() => {
    if (!enabled) return;
    const list: Listed = { within: () => inside(), read: () => now() };
    lists.add(list);
    return () => void lists.delete(list);
  }, [enabled]);
}

/** The list of the window drawn in `frame`, its outermost. */
export function windowList(frame: Element | null): WindowList | undefined {
  if (!frame) return undefined;
  let found: Listed | undefined;
  for (const list of lists) {
    const at = list.within();
    if (!at || !frame.contains(at)) continue;
    if (!found || at.contains(found.within())) found = list;
  }
  return found?.read();
}
