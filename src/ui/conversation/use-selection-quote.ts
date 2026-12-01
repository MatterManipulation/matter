// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useEffectEvent, useState } from "react";
import type { Row } from "./flow-types.ts";
import type { ConversationTranscriptProps } from "./Transcript.tsx";
export function useSelectionQuote({
  scroller,
  onQuote,
  name,
  following,
  setFollowing,
  first,
  setFirst,
  rows,
  from,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  onQuote: ConversationTranscriptProps["onQuote"];
  name: string;
  following: RefObject<boolean>;
  setFollowing(now: boolean): void;
  first: string | undefined;
  setFirst: Dispatch<SetStateAction<string | undefined>>;
  rows: readonly Row[];
  from: number;
}) {
  /** The most of a selection one quote carries. */
  const QUOTE_CHARS = 8_000;
  /** Text the person selected in an answer, which they may quote, and where. */
  const [picked, setPicked] = useState<{
    text: string;
    from: string;
    source: string;
    top: number;
    left: number;
  }>();
  const pick = () => {
    const element = scroller.current;
    const selection = document.getSelection();
    const text = selection?.toString().trim() ?? "";
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
    const answer =
      range && element?.contains(range.commonAncestorContainer)
        ? (range.commonAncestorContainer instanceof Element
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement
          )?.closest<HTMLElement>(".conversation-agent")
        : undefined;
    // The record the passage starts in, which the sent quote goes back to.
    const start =
      range?.startContainer instanceof Element
        ? range.startContainer
        : range?.startContainer.parentElement;
    const source = start?.closest("[data-entry]");
    if (!onQuote || !element || !range || !text || !answer || !source || !answer.contains(source))
      return setPicked(undefined);
    const box = range.getBoundingClientRect();
    const view = element.getBoundingClientRect();
    setPicked({
      text: text.slice(0, QUOTE_CHARS),
      source: source.getAttribute("data-entry") ?? "",
      from: answer.getAttribute("aria-label") ?? name,
      top: box.top - view.top + element.scrollTop - 30,
      left: Math.max(0, box.left - view.left + box.width / 2 - 30),
    });
  };
  // What the person selects stays under the pointer, and its Quote with it:
  // selecting leaves the end, as scrolling up does.
  const selected = useEffectEvent(() => {
    const selection = document.getSelection();
    if (!following.current || !selection || selection.isCollapsed) return;
    if (!scroller.current?.contains(selection.anchorNode)) return;
    setFollowing(false);
    if (first === undefined) setFirst(rows[from]?.key);
  });
  useEffect(() => {
    document.addEventListener("selectionchange", selected);
    return () => document.removeEventListener("selectionchange", selected);
  }, []);

  return { picked, setPicked, pick };
}
