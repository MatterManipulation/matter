import { useLayoutEffect, useSyncExternalStore } from "react";
import type { WindowId } from "./window-area.ts";

/** How many controls a window's head holds before its title and after it,
 * and whether it has the quark's ?, which keeps a wider gap after it. */
interface HeadControls {
  readonly before: number;
  readonly about: number;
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
  { before, about, after }: HeadControls,
): HeadControls {
  useLayoutEffect(() => {
    heads.set(id, { before, about, after });
    tell();
    return () => {
      heads.delete(id);
      tell();
    };
  }, [id, before, about, after]);
  return {
    before: useSyncExternalStore(watch, () => most(tabs, "before")),
    about: useSyncExternalStore(watch, () => most(tabs, "about")),
    after: useSyncExternalStore(watch, () => most(tabs, "after")),
  };
}

/** How far the pane of tabs was last scrolled: its strips are one to the
 * person, each window drawing its own. Only one pane holds tabs (`placeWindows`). */
export const paneScroll = { current: 0 };
