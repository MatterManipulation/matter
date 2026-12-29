import type { Dismissed } from "@matter/ui/host";

/**
 * The system's Back on Matter's page (Android's button or edge swipe, which
 * the app's shell asks the page about, `window.matterBack`). What is on top
 * goes first, as Escape's one stack says it (`dismissTop`): closed, or held
 * where it won't close now, Back is taken either way. Else, at a window in
 * front with home not shown, home where its list covers it; its own Back where
 * its view names a parent; its list where it has one; else home. Home showing with nothing over it is the root: the app may leave.
 * Answers whether the page took it.
 */
export function back(
  /** Home, Matter's menu, shows. */
  home: boolean,
  act: {
    /** Dismisses what is on top (`dismissTop`), home's own layer aside. */
    dismiss(): Dismissed;
    /** The drawn window in front's own Back, while its view names a parent. */
    headBack: (() => void) | undefined;
    /** That window's list, where it has one that covers its page (`windowList`). */
    list: { readonly shown: boolean; show(): void } | undefined;
    goHome(): void;
  },
): boolean {
  if (act.dismiss() !== "none") return true;
  if (home) return false;
  if (act.list?.shown) act.goHome();
  else if (act.headBack) act.headBack();
  else if (act.list) act.list.show();
  else act.goHome();
  return true;
}

declare global {
  interface Window {
    /** Back from the app's shell: true when the page took it, false when
     * the app may leave (`back`). */
    matterBack?: () => boolean;
    /** The shell's Back gesture as it moves, from 0 to 1, or null once it is
     * called off: true when the page follows it. Its end is `matterBack`. */
    matterBackPreview?: (progress: number | null) => boolean;
  }
}
