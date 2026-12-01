// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import { type KeyboardEvent, useRef, useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { type Browsing, browse, sentMessages } from "./history.ts";

export function useComposerHistory(
  entries: readonly AgentEntry[],
  text: string,
  write: (text: string) => void,
  place: (at: number) => void,
) {
  const [browsing, setBrowsing] = useState<Browsing>(null);
  /** Up or Down from where the caret was before the browser moved it, which
   * goes back through what was sent once the browser shows it was on the
   * first line (Up) or the last (Down): it took the caret to the end of the
   * text there, or couldn't move it. */
  const pressed = useRef<{ key: "ArrowUp" | "ArrowDown"; at: number }>(undefined);
  const recall = (key: "ArrowUp" | "ArrowDown", at: number) => {
    // Up and Down bring back what was sent, newest first, as a terminal does:
    // read as they're pressed, not at every word the agent streams.
    const sent = sentMessages(entries);
    const next = browse(key, { text, caret: { start: at, end: at }, browsing, sent });
    if (!next) return false;
    setBrowsing(next.browsing);
    // Where the next press of the same key goes on: an older one from the start, a newer from the end.
    place(key === "ArrowUp" ? 0 : next.text.length);
    write(next.text);
    return true;
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain) {
      const field = event.currentTarget;
      const { selectionStart: start, selectionEnd: end } = field;
      pressed.current = undefined;
      if (start !== end) return true;
      // From the very start (Up) or end (Down), the text is what goes.
      if (recall(event.key, start)) {
        event.preventDefault();
        return true;
      }
      // On the first line or the last, the browser moves the caret first.
      const line = event.key === "ArrowUp" ? text.slice(0, start) : text.slice(start);
      if (!line.includes("\n")) pressed.current = { key: event.key, at: start };
      return true;
    }
    return false;
  };
  const onKeyUp = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const was = pressed.current;
    pressed.current = undefined;
    if (!was || event.key !== was.key) return;
    const at = event.currentTarget.selectionStart;
    const edge = was.key === "ArrowUp" ? 0 : text.length;
    if (at === edge || at === was.at) recall(was.key, edge);
  };
  return { setBrowsing, onKey, onKeyUp };
}
