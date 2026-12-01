import type { FinishedCard } from "../sdk/desktop.ts";
import type { UnseenNotification } from "../sdk/notifications.ts";
import { installsAsk, type UnwatchedInstalls } from "./InstallCard.tsx";

/** What could hang from Matter's mark now. */
export interface MarkFacts {
  /** The workspace shows: while the first open has the screen, nothing hangs. */
  shows: boolean;
  /** Something waits for the person's answer, and they haven't put it away. */
  waiting: boolean;
  /** The installs no window shows. */
  installs: UnwatchedInstalls | undefined;
  /** Matter's agent was asked to fix one, in its conversation in front: the
   * installs step aside while the person talks about them there. */
  installsStepAside: boolean;
  /** A quark's notification, shown as it arrived. */
  notification: UnseenNotification | null;
  /** A turn that ended in a conversation not in front. */
  finished: FinishedCard | null;
}

/** The one card that hangs from Matter's mark. */
export type UnderTheMark =
  | { readonly kind: "waiting" }
  | { readonly kind: "failedInstall"; readonly installs: UnwatchedInstalls }
  | { readonly kind: "notification"; readonly notification: UnseenNotification }
  | { readonly kind: "finished"; readonly finished: FinishedCard }
  /** Installs that only report: a line beside the mark, which opens as a card. */
  | { readonly kind: "installing"; readonly installs: UnwatchedInstalls }
  | { readonly kind: "none" };

/**
 * Which card hangs from the mark: one, the first of these that has something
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
  if (ownInstalls && installsAsk(ownInstalls))
    return { kind: "failedInstall", installs: ownInstalls };
  if (facts.notification) return { kind: "notification", notification: facts.notification };
  if (facts.finished) return { kind: "finished", finished: facts.finished };
  if (ownInstalls) return { kind: "installing", installs: ownInstalls };
  return { kind: "none" };
}
