import { createContext, type KeyboardEvent, type MouseEvent, useContext, useRef } from "react";

/** One short answer in the hand: `tap` for a pick or a copy, `done` for a
 * message sent, `ask` for a card that waits for the person. */
export type Touch = "tap" | "done" | "ask";

/** What goes out through the system's share sheet: words, a link, or a file
 * by its address under the page's origins, with its name. */
export type Shared =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "file"; readonly address: string; readonly name: string };

/** What the device in the person's hand does for the shared parts: a touch
 * that answers (`touched`, which may do nothing), and sharing out where the
 * device has a share sheet. Matter's page gives it; a quark's view never
 * reaches the device but through these parts. */
export interface Hand {
  touched(touch: Touch): void;
  readonly sharing:
    | { readonly kind: "none" }
    | { readonly kind: "sheet"; share(what: Shared): Promise<boolean> };
}

/** Whether a press came from a finger: a click a touch screen made. A
 * mouse's, a pen's or a key's never touches, so a computer's window makes no
 * touch call at all. */
export const byFinger = (event: { readonly nativeEvent: Event }): boolean =>
  (event.nativeEvent as Partial<PointerEvent>).pointerType === "touch";

/** A hand that answers nothing and shares nothing: a computer's window's, or a test's. */
export const NO_HAND: Hand = { touched: () => {}, sharing: { kind: "none" } };

export const HandContext = createContext<Hand>(NO_HAND);

/** The hand the part is drawn for. */
export const useHand = (): Hand => useContext(HandContext);

/** A card's answer in the hand: `capture` goes on the card and notes whether
 * the press inside it was a finger's (a key's never is); `press`, in its one
 * way an answer goes, takes that press, and what it answers touches `done`
 * once the answer went, for a finger's: one held or refused touches nothing. */
export function useFingerAnswer() {
  const hand = useHand();
  const finger = useRef(false);
  return {
    capture: {
      onClickCapture: (event: MouseEvent) => {
        finger.current = byFinger(event);
      },
      onKeyDownCapture: (_event: KeyboardEvent) => {
        finger.current = false;
      },
    },
    press() {
      const byFinger = finger.current;
      finger.current = false;
      return () => {
        if (byFinger) hand.touched("done");
      };
    },
  };
}
