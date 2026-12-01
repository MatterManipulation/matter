import { useContext, useEffect, useEffectEvent } from "react";
import { escapeTaken } from "./escape-stack.ts";
import { WindowFrameContext } from "./frame.tsx";

/** Whether a key pressed at `target` is typed into a field. */
const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]") !== null;

/**
 * Calls `onKey` for each key pressed while its window is the one the person
 * is in. Every window is on one page, so a listener of its own on `window`
 * would hear the keys meant for the others. It hears none typed into a field,
 * which the field's own handlers take, none something nearer took first
 * (`preventDefault`), and no Escape while a dialog or menu is open to close.
 * Outside Matter's window, as in a quark's own tests, it hears every key.
 */
export function useWindowKeys(onKey: (event: KeyboardEvent) => void): void {
  const active = useContext(WindowFrameContext)?.active ?? true;
  const key = useEffectEvent(onKey);
  useEffect(() => {
    if (!active) return;
    const heard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || typing(event.target)) return;
      if (event.key === "Escape" && escapeTaken(event.target)) return;
      key(event);
    };
    window.addEventListener("keydown", heard);
    return () => window.removeEventListener("keydown", heard);
  }, [active]);
}
