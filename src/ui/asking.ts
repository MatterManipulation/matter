import { useArrives, useSeen } from "./frame.tsx";

/**
 * Says `card` waits for the person's answer where it is drawn, as a card that
 * asks them does (a proposal, an approval, a question), never a notice. The
 * first time they can answer it there, drawn, not hidden or under a dialog, in
 * a window in sight, it has arrived: a page opened full size gives way to it,
 * and the person's keys go to it. Once per card: one already there when the
 * page opened doesn't close it.
 */
export function useAsking(card: HTMLElement | null): void {
  useArrives(card, useSeen(card));
}
