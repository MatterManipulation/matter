// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import { useRef, useState } from "react";
import { earlierRow, ROWS_SHOWN, rowRange } from "./drawing.ts";

import type { Row } from "./flow-types.ts";
import type { ConversationPlace } from "./Transcript.tsx";
import { holds } from "./transcript-context.tsx";
export function useVisibleRows({ rows, spot }: { rows: readonly Row[]; spot: ConversationPlace }) {
  // While the person follows the latest, only the latest rows are drawn, so a
  // streamed word costs the same however long the conversation has grown.
  // Once they scroll up or ask for earlier ones, the row drawn first stays
  // first as new ones come: they may be reading it. A conversation sent again
  // without it lets the hold go, draws the latest, and holds again as before.
  // One opened where the person left it draws from a little above that row.
  const aboveLeft = () => {
    const left = spot.scroll ? rows.findIndex((row) => row.key === spot.scroll?.row) : -1;
    return left < 0 ? undefined : earlierRow(rows, left, ROWS_SHOWN / 4);
  };
  const [first, setFirst] = useState(aboveLeft);
  /** Rows are drawn that were there before, as the conversation comes into
   * sight, earlier ones are drawn as the person reads up or the strip goes to an
   * older turn: they appear as they are, where those that arrive while it shows
   * slide in. */
  const calm = useRef(true);
  // A row cut in two where what is held began is whole once its start is read;
  // one no longer held gives way to the row the person is at.
  const whole =
    first === undefined || rows.some((row) => row.key === first)
      ? first
      : (rows.find((row) => holds(row, new Set([first])))?.key ?? aboveLeft());
  const range = rowRange(rows, whole);
  if (first !== range.first) setFirst(range.first);
  const from = range.from;

  return { first, setFirst, from, calm };
}
