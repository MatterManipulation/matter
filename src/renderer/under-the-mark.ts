import type { FinishedCard } from "../sdk/desktop.ts";
import type { UnseenNotification } from "../sdk/notifications.ts";
import { installsAsk, type UnwatchedInstalls } from "./InstallCard.tsx";

/** What the small bar could say now. */
export interface MarkFacts {
  /** The workspace shows: while the first open has the screen, nothing does. */
  shows: boolean;
  /** Something waits for the person's answer, and they haven't put it away. */
  waiting: boolean;
  /** On a phone, the page in front asks something itself, where a line would lie
   * over its answers: news and installs wait until that is answered. */
  asksInPlace: boolean;
  /** The installs no window shows. */
  installs: UnwatchedInstalls | undefined;
  /** Matter's agent was asked to fix one, in its conversation in front: the
   * installs step aside while the person talks about them there. */
  installsStepAside: boolean;
  /** Their line, under way, has been read: it left by itself, or was put away. */
  installsRead: boolean;
  /** A quark's notification, shown as it arrived. */
  notification: UnseenNotification | null;
  /** A turn that ended in a conversation not in front. */
  finished: FinishedCard | null;
}

/** The one card on the small bar. */
export type UnderTheMark =
  | { readonly kind: "waiting" }
  | { readonly kind: "failedInstall"; readonly installs: UnwatchedInstalls }
  | { readonly kind: "notification"; readonly notification: UnseenNotification }
  | { readonly kind: "finished"; readonly finished: FinishedCard }
  /** Installs that only report: one line, which leaves by itself. */
  | { readonly kind: "installing"; readonly installs: UnwatchedInstalls }
  | { readonly kind: "none" };

/**
 * Which card the small bar is: one, the first of these that has something
 * to say, in order of how much it waits on the person. What waits for an
 * answer; an install that failed; a notification; a finished turn; installs
 * that only report. The others wait their turn, as they are, and show once
 * those before them have gone.
 */
export function underTheMark(facts: MarkFacts): UnderTheMark {
  const { installs, installsStepAside } = facts;
  const ownInstalls = installsStepAside ? undefined : installs;
  if (!facts.shows) return { kind: "none" };
  if (facts.waiting) return { kind: "waiting" };
  if (facts.asksInPlace) return { kind: "none" };
  if (ownInstalls && installsAsk(ownInstalls))
    return { kind: "failedInstall", installs: ownInstalls };
  if (facts.notification) return { kind: "notification", notification: facts.notification };
  if (facts.finished) return { kind: "finished", finished: facts.finished };
  if (ownInstalls && !facts.installsRead) return { kind: "installing", installs: ownInstalls };
  return { kind: "none" };
}
