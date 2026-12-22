// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import { type RefObject, useEffect, useRef } from "react";

export function useComposerFocus(
  input: RefObject<HTMLTextAreaElement | null>,
  focus: number,
  open: boolean,
  /** It stays as it is as it opens: the person touches it to type. */
  rests: boolean,
) {
  // Just opened: the cursor goes where the person will type, once they can,
  // after what the box holds.
  const focused = useRef(0);
  useEffect(() => {
    if (focus === focused.current || !open) return;
    focused.current = focus;
    if (rests) return;
    // Typing somewhere else since it opened, or a card over this box that
    // took the keys as it arrived: the keyboard stays there.
    const active = document.activeElement;
    if (active?.matches("input, textarea, [contenteditable='true']")) return;
    const own = input.current?.closest(".conversation");
    if (active?.closest(".conversation-pending") && own?.contains(active)) return;
    const box = input.current;
    if (!box) return;
    box.focus();
    // After the last word: a draft that was put in ends where the person goes on.
    box.setSelectionRange(box.value.length, box.value.length);
  }, [focus, open, input, rests]);
}
