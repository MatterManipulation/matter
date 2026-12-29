import { type RefObject, useEffect, useEffectEvent, useLayoutEffect } from "react";
import { useEscapeToClose } from "../escape-stack.ts";
import { holdFocus } from "../focus-back.ts";
import { useFinger } from "./use-finger.ts";

/** A conversation's message box on a compact page, resting as one line until
 * the person opens it: whether it is open, kept by the conversation. */
export interface Rest {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

/** The least a page grows by as a phone's keyboard goes: more than a
 * browser's own bars fold away. */
const KEYBOARD_LEAST = 100;

/** How long after the page turned it may still grow as the turn's own: the
 * keyboard goes as the page turns, a moment after it has its new width. */
const TURN_SETTLES_MS = 1000;

/** The page as the keyboard leaves it, on any phone: where the page itself
 * keeps its size under the keyboard, this view of it doesn't. The screen's own
 * width says a turn the page hasn't its width for yet. */
const pageSize = () => ({
  width: window.visualViewport?.width ?? window.innerWidth,
  height: window.visualViewport?.height ?? window.innerHeight,
  screen: window.screen.width,
});

/**
 * What opens and closes the box of `element`. Its `words` open it as they take
 * the focus, and a touch on its line beside them does. It closes at Back and
 * Escape, at a tap on the transcript, and as the keyboard is dismissed while
 * nothing else of the box is in use. Open is state, never where the focus is:
 * a menu of the box takes the focus, and a phone hides its keyboard with the
 * focus kept. Without `rest` (a page with room, a conversation not started
 * yet) the box is always whole.
 */
export function useResting(
  rest: Rest | undefined,
  element: HTMLElement | null,
  words: RefObject<HTMLTextAreaElement | null>,
) {
  const finger = useFinger();
  const rests = rest !== undefined;
  const open = rest?.open === true;
  const resting = rests && !open;
  const touched = useEffectEvent((target: EventTarget | null) => {
    // A control of the line does its own.
    if (target instanceof Element && target.closest("button, [role='dialog']")) return;
    rest?.setOpen(true);
    words.current?.focus();
  });
  useEffect(() => {
    if (!resting || !element) return;
    const touch = (event: Event) => touched(event.target);
    element.addEventListener("click", touch);
    return () => element.removeEventListener("click", touch);
  }, [resting, element]);
  const close = useEffectEvent(() => {
    rest?.setOpen(false);
    // The words let the keyboard go, so the next touch brings it back.
    if (element?.contains(document.activeElement)) holdFocus(element.closest(".conversation"));
  });
  useEscapeToClose(
    () => close(),
    open,
    () => element,
  );
  // The person types in it as the page becomes compact: it stays open.
  const inUse = useEffectEvent(() => element?.contains(document.activeElement));
  useLayoutEffect(() => {
    if (rests && inUse()) rest?.setOpen(true);
  }, [rests, rest?.setOpen]);
  // Heard as the click, the press over: a box that shrank under a press would
  // move what is pressed. A drag through the transcript is no click.
  useEffect(() => {
    if (!open) return;
    const conversation = element?.closest(".conversation");
    const tapped = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest(".conversation-dock")) close();
    };
    conversation?.addEventListener("click", tapped);
    return () => conversation?.removeEventListener("click", tapped);
  }, [open, element]);
  /** A menu of the box is open, or the focus is on a control of it other than
   * its words, or in a dialog or a sheet it opened. */
  const holds = useEffectEvent(() => {
    const held = document.activeElement;
    return (
      element?.querySelector('[aria-expanded="true"]') != null ||
      (element?.contains(held) === true && held !== words.current) ||
      held?.closest('[aria-modal="true"], .matter-sheets') != null
    );
  });
  useEffect(() => {
    if (!open || !finger) return;
    let least = pageSize();
    let turned = Number.NEGATIVE_INFINITY;
    const resized = () => {
      const now = pageSize();
      if (now.width !== least.width || now.screen !== least.screen) {
        turned = performance.now();
        least = now;
        return;
      }
      const grew = now.height - least.height;
      if (grew > 0 && grew <= KEYBOARD_LEAST) return;
      least = now;
      if (grew > 0 && performance.now() - turned > TURN_SETTLES_MS && !holds()) close();
    };
    const view = window.visualViewport;
    window.addEventListener("resize", resized);
    view?.addEventListener("resize", resized);
    return () => {
      window.removeEventListener("resize", resized);
      view?.removeEventListener("resize", resized);
    };
  }, [open, finger]);
}
