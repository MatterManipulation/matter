// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { earlierRow, ROWS_SHOWN, rowRange } from "./drawing.ts";

import type { Row } from "./flow-types.ts";
import type { ConversationPlace } from "./Transcript.tsx";
import { holds } from "./transcript-context.tsx";

/** Only slice when a jump or old open would mount more than this many rows, and
 * only where the browser holds the view still as rows come in above it: without
 * that, each slice would move what the person reads. Apple's WebKit, which its
 * system fonts tell, says it does (iOS 27.2) but then drops a second jump. */
const FILL_OVER = 60;
const holdsView = () =>
  typeof CSS === "undefined" ||
  !CSS.supports ||
  (CSS.supports("overflow-anchor", "auto") && !CSS.supports("font", "-apple-system-body"));
/** Rows painted at once on a jump or old open; the gap to the latest fills in slices. */
const FILL_FIRST = 24;
const FILL_SLICE = 16;

export function useVisibleRows({ rows, spot }: { rows: readonly Row[]; spot: ConversationPlace }) {
  // While the person follows the latest, only the latest rows are drawn, so a
  // streamed word costs the same however long the conversation has grown.
  // Once they scroll up or ask for earlier ones, the row drawn first stays
  // first as new ones come: they may be reading it. A jump or old open paints
  // the first part at once, keeps the latest rows drawn, and fills the gap in slices.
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
  const tailNow = Math.max(0, rows.length - ROWS_SHOWN);
  const [drawn, setDrawn] = useState(() =>
    range.first !== undefined && rows.length - from > FILL_OVER && holdsView()
      ? { forFirst: range.first, count: FILL_FIRST, tail: rows[tailNow]?.key }
      : undefined,
  );
  const prev = useRef({ key: rows[from]?.key, from, to: rows.length });
  // A jump far earlier (or into the unfilled gap) starts fresh from `FILL_FIRST`;
  // normal scroll-up (`<= ROWS_SHOWN` earlier) keeps what was already filled.
  let active = drawn;
  if (range.first === undefined) active = undefined;
  else if (drawn?.forFirst !== range.first) {
    const moved = prev.current.key ? rows.findIndex((row) => row.key === prev.current.key) : -1;
    const prevFrom = moved < 0 ? prev.current.from : moved;
    const prevTo = prevFrom + (prev.current.to - prev.current.from);
    const jumped = prevFrom - from > ROWS_SHOWN || from >= prevTo;
    active =
      jumped && rows.length - from > FILL_OVER && holdsView()
        ? { forFirst: range.first, count: FILL_FIRST, tail: drawn?.tail ?? rows[tailNow]?.key }
        : drawn
          ? { ...drawn, forFirst: range.first, count: drawn.count + Math.max(0, prevFrom - from) }
          : undefined;
  }
  // Keep the tail's starting row drawn while the gap fills, even as new rows arrive at the end.
  const tailKey = active?.tail;
  const keptTail = tailKey ? rows.findIndex((row) => row.key === tailKey) : -1;
  const tail = keptTail >= 0 ? Math.min(tailNow, keptTail) : tailNow;
  if (active && from + active.count >= tail) active = undefined;
  if (active !== drawn) setDrawn(active);
  const to = active ? Math.min(tail, from + active.count) : rows.length;
  useLayoutEffect(() => {
    prev.current = { key: rows[from]?.key, from, to };
  });
  const filling = to < rows.length;
  useEffect(() => {
    if (!filling) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Yield past paint and pending input before filling the next slice.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        setDrawn((now) => (now ? { ...now, count: now.count + FILL_SLICE } : now));
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [filling, drawn]);

  return { first, setFirst, from, to, tail, calm };
}
