// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import type { ConversationHost } from "./host.ts";

const noChanges = () => () => {};
const OFF = { on: false, listening: false, writing: false };

export function useComposerDictation(
  host: ConversationHost | null,
  input: RefObject<HTMLTextAreaElement | null>,
) {
  // Dictation, through Matter's page: its mic listens hands-free in this box.
  const dictation = host?.dictation;
  const dictating = useSyncExternalStore(
    dictation?.subscribe ?? noChanges,
    () => dictation?.state() ?? OFF,
  );
  // Whether the take that listens is this box's: the box had the caret when
  // it began, whichever started it. Only its mic turns red.
  const [mine, setMine] = useState(false);
  useEffect(() => {
    setMine(dictating.listening && document.activeElement === input.current);
  }, [dictating.listening, input]);
  return { dictation, dictating, mine };
}
