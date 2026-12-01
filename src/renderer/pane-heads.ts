import { useLayoutEffect, useSyncExternalStore } from "react";
import type { WindowId } from "./window-area.ts";

/** How many controls a window's head holds before its title and after it. */
interface HeadControls {
  readonly before: number;
  readonly after: number;
}

/** Each drawn window's, as its head is now. */
const heads = new Map<WindowId, HeadControls>();
const watchers = new Set<() => void>();
const tell = () => {
  for (const watcher of watchers) watcher();
};
const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
};
const most = (tabs: readonly WindowId[], side: keyof HeadControls) =>
  Math.max(0, ...tabs.map((tab) => heads.get(tab)?.[side] ?? 0));

/** Says what `id`'s head holds beside its title, and answers the most any
 * head of its pane holds on each side: the room every one of them keeps from
 * the tabs, so their strip is one place and width whichever is in front. */
export function useHeadRoom(
  id: WindowId,
  tabs: readonly WindowId[],
  { before, after }: HeadControls,
): HeadControls {
  useLayoutEffect(() => {
    heads.set(id, { before, after });
    tell();
    return () => {
      heads.delete(id);
      tell();
    };
  }, [id, before, after]);
  return {
    before: useSyncExternalStore(watch, () => most(tabs, "before")),
    after: useSyncExternalStore(watch, () => most(tabs, "after")),
  };
}

/** How far the pane of tabs was last scrolled: its strips are one to the
 * person, each window drawing its own. Only one pane holds tabs (`placeWindows`). */
export const paneScroll = { current: 0 };
