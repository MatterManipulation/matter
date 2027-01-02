// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import type { RefObject } from "react";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { focusBack } from "../focus-back.ts";
import type { ConversationMatch } from "./find.ts";
import { drawnForFind } from "./find-owner.ts";
import { laidOutTop } from "./transcript-geometry.ts";

export function useTranscriptFind({
  scroller,
  inView,
  inInk,
  setFollowing,
  kept,
  place,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  /** How much of the conversation is in view: what its box leaves. */
  inView(): number;
  /** The part of it that is read whole. */
  inInk(): { top: number; bottom: number };
  setFollowing(now: boolean): void;
  kept: RefObject<{ row: HTMLElement; at: number } | undefined>;
  place(element: HTMLElement, top: number): void;
}) {
  /** How often the person asked to find in the conversation while it was
   * open, which selects what they typed again; none while it is closed. */
  const [finding, setFinding] = useState(0);
  const [findMatch, setFindMatch] = useState<ConversationMatch>();
  const [findState, setFoundFold] = useState({ keys: new Set<string>(), at: 0 });
  /** What had the focus as find opened, which gets it back as it closes. */
  const foundFrom = useRef<Element | null>(null);
  /** A match comes into view a third of the way down, leaving the end. */
  const showMatch = useCallback(
    (range: Range) => {
      const element = scroller.current;
      if (!element || !range || typeof range.getBoundingClientRect !== "function") return;
      setFollowing(false);
      kept.current = undefined;
      const match = range.getBoundingClientRect();
      const top = match.top - element.getBoundingClientRect().top;
      const ink = inInk();
      // Its lines whole.
      if (top < ink.top || top + Math.max(24, match.height) > ink.bottom)
        place(element, element.scrollTop + top - inView() / 3);
    },
    [inView, inInk, place, setFollowing, kept, scroller],
  );
  /** On a compact page Find has room of its own over the first words, which
   * comes and goes with it: what is read stays where it is, or the row already
   * kept there. */
  const stay = () => {
    const element = scroller.current;
    if (kept.current || !element?.closest("[data-compact]")) return;
    const row = [...element.querySelectorAll<HTMLElement>("[data-row]")].find(
      (each) => laidOutTop(each, element) + each.offsetHeight > element.scrollTop,
    );
    if (row) kept.current = { row, at: laidOutTop(row, element) - element.scrollTop };
  };
  /** Matter's Find command, for this conversation (`findOwner`): it searches
   * it, earlier rows included. The shell's shortcut registry decides when. */
  const findKey = useEffectEvent(() => {
    setFollowing(false);
    if (finding === 0) {
      foundFrom.current = document.activeElement;
      stay();
    }
    setFinding((times) => times + 1);
  });
  useEffect(() => {
    const area = scroller.current?.closest(".conversation") ?? scroller.current?.parentElement;
    if (!area) return;
    return drawnForFind(area, findKey);
  }, [scroller]);

  const selectMatch = (match: ConversationMatch | undefined) => {
    setFindMatch(match);
    setFoundFold((before) => ({ keys: new Set(match?.folds ?? []), at: before.at + 1 }));
  };
  const closeFind = () => {
    stay();
    setFinding(0);
    setFindMatch(undefined);
    setFoundFold((before) => ({ keys: new Set(), at: before.at + 1 }));
    if (foundFrom.current?.isConnected) focusBack(foundFrom.current);
  };
  return { finding, findMatch, findState, showMatch, selectMatch, closeFind };
}
