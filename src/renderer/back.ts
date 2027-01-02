import type { Dismissed } from "@matter/ui/host";

/** Where Back goes at the window in front. */
interface BackWays {
  /** The drawn window in front's own Back, while its view names a parent. */
  readonly headBack: (() => void) | undefined;
  /** That window's list, where it has one that covers its page or is a page
   * of its own, and what takes away the page over its item (`windowList`). */
  readonly list:
    | { readonly shown: boolean; show(): void; readonly over?: (() => void) | undefined }
    | undefined;
}

/**
 * The one decision for Back: the system's, a head's chevron, a finger from the
 * edge, and each one's preview. What is on top goes first (`top`, as Escape's
 * one stack says it: closed, or held where it won't close now). Else, at a
 * window in front with home not shown, home where its list shows; the page
 * over its item goes; its own Back where its view names a parent; its list
 * where it has one; else home. Home showing with nothing over it is the root:
 * the app may leave.
 */
export function backStep(
  /** Home, Matter's menu, shows. */
  home: boolean,
  top: Dismissed,
  { headBack, list }: BackWays,
): "top" | "over" | "parent" | "list" | "home" | "leave" {
  if (top !== "none") return "top";
  if (home) return "leave";
  if (list?.shown) return "home";
  if (list?.over) return "over";
  if (headBack) return "parent";
  return list ? "list" : "home";
}

/**
 * The system's Back on Matter's page (Android's button or edge swipe, which
 * the app's shell asks the page about, `window.matterBack`), by `backStep`.
 * Answers whether the page took it.
 */
export function back(
  /** Home, Matter's menu, shows. */
  home: boolean,
  act: BackWays & {
    /** Dismisses what is on top (`dismissTop`), home's own layer aside. */
    dismiss(): Dismissed;
    goHome(): void;
  },
): boolean {
  const step = backStep(home, act.dismiss(), act);
  if (step === "over") act.list?.over?.();
  else if (step === "parent") act.headBack?.();
  else if (step === "list") act.list?.show();
  else if (step === "home") act.goHome();
  return step !== "leave";
}

/** A head's chevron: the system's Back, so both go the same way, but for a card
 * over the page, which only the system's puts away first. */
export const goBack = (): void => void window.matterBack?.(true);

declare global {
  interface Window {
    /** Back from the app's shell: true when the page took it, false when
     * the app may leave (`back`). `arrow`: the one in the page's head. */
    matterBack?: (arrow?: boolean) => boolean;
    /** The shell's Back gesture as it moves, from 0 to 1, or null once it is
     * called off: true when the page follows it. Its end is `matterBack`. */
    matterBackPreview?: (progress: number | null) => boolean;
  }
}
