import { type RefObject, useEffect, useEffectEvent } from "react";
import { useEscapeToClose } from "./escape-stack.ts";

/** What each popup drawn away from its opener (an action menu in its
 * window's layer) was opened from. */
const openers = new WeakMap<Element, Element>();

/** Says `popup`, drawn elsewhere in the page, was opened from `opener`, until
 * the returned function is called: a press in it counts as a press in its
 * opener, so a popover holding the opener stays open. */
export function drawnFrom(popup: Element, opener: Element): () => void {
  openers.set(popup, opener);
  return () => openers.delete(popup);
}

/** The sheet `opener`'s popover is drawn in, in the hand (`Risen`). */
export const sheetOf = (opener: Element): Element | undefined =>
  [...document.querySelectorAll(".matter-sheets")].find((sheet) => openers.get(sheet) === opener);

/** Whether `target` is in `part`, or in a popup opened from it. */
export function within(part: Element, target: Node | null): boolean {
  let node = target;
  while (node) {
    if (part.contains(node)) return true;
    let opener: Element | undefined;
    for (let at = node instanceof Element ? node : node.parentElement; at; at = at.parentElement) {
      opener = openers.get(at);
      if (opener) break;
    }
    node = opener ?? null;
  }
  return false;
}

/** An open popover closes on a press outside its parts, or on Escape when
 * nothing opened over it since, through `escaped` where Escape does more
 * (gives the focus back to the button that opened it). Its parts are the
 * popover and whatever opened it, such as a button whose own press toggles
 * it; a menu opened from inside a part is part of it. */
export function usePopover(
  parts: readonly RefObject<Element | null>[],
  open: boolean,
  close: () => void,
  escaped: () => void = close,
) {
  useEscapeToClose(escaped, open);
  const pressed = useEffectEvent((target: Node) => {
    if (!parts.some((part) => part.current && within(part.current, target))) close();
  });
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => pressed(event.target as Node);
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
}
