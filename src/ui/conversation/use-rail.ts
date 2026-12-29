// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.tsx

import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffectEvent, useLayoutEffect, useMemo, useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { ROWS_SHOWN } from "./drawing.ts";
import type { Row } from "./flow-types.ts";
import { railReading } from "./rail.ts";
import { laidOutTop } from "./transcript-geometry.ts";
import { turnMarks } from "./turn-lines.ts";

const NO_RAIL: { shown: boolean[]; current: number | undefined } = {
  shown: [],
  current: undefined,
};

export function useRail({
  scroller,
  rows,
  entries,
  from,
  to,
  calm,
  setFirst,
  setFollowing,
  place,
  keep,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  rows: readonly Row[];
  entries: readonly AgentEntry[];
  from: number;
  to: number;
  calm: RefObject<boolean>;
  setFirst: Dispatch<SetStateAction<string | undefined>>;
  setFollowing(now: boolean): void;
  place(element: HTMLElement, top: number): void;
  keep(element: HTMLElement, row: HTMLElement): void;
}) {
  // The rail has a tick for each of the person's messages, in order, and
  // reads which turns are on screen as the conversation scrolls or grows.
  const turns = useMemo(() => turnMarks(rows, entries), [rows, entries]);
  const [rail, setRail] = useState(NO_RAIL);
  const measure = () => {
    const element = scroller.current;
    if (!element) return;
    const view = element.getBoundingClientRect();
    // Where each drawn turn starts in the conversation; one not drawn yet has no start.
    const drawn = new Map(
      [...element.querySelectorAll<HTMLElement>("[data-entry]")].map((holder) => [
        holder.dataset.entry,
        holder,
      ]),
    );
    const starts = turns.map((turn) => {
      const holder = drawn.get(turn.key);
      return holder ? holder.getBoundingClientRect().top - view.top + element.scrollTop : undefined;
    });
    // Drawn from the middle of a turn, its question not drawn: that turn starts at the top.
    const continued = starts.findIndex((start) => start !== undefined);
    const before = (continued < 0 ? turns.length : continued) - 1;
    const drawnFirst = rows[from]?.key;
    if (from > 0 && !turns.some((turn) => turn.key === drawnFirst) && before >= 0)
      starts[before] = 0;
    const { shown, current } = railReading(starts, {
      top: element.scrollTop,
      bottom: element.scrollTop + element.clientHeight,
      end: element.scrollHeight,
    });
    // Only geometry is measured state. Answer words come straight from the
    // journal, so a closed card never causes another transcript render.
    setRail((now) =>
      now.current === current &&
      now.shown.length === shown.length &&
      now.shown.every((value, index) => value === shown[index])
        ? now
        : { shown, current },
    );
  };
  // Read again once the range starts or finishes filling, not on every slice
  // inserted in the gap. A word streaming into the last answer moves no turn's
  // start, so it reads nothing.
  const drawnRows =
    to < rows.length
      ? `${from}`
      : rows
          .slice(from)
          .map((row) => row.key)
          .join("\n");
  const marked = turns.map((turn) => turn.key).join("\n");
  const remeasure = useEffectEvent(measure);
  useLayoutEffect(() => remeasure(), [drawnRows, marked]);
  // Its own observer: the one that holds the view (`use-following.ts`) also
  // watches the content, which grows with every streamed line.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(() => remeasure());
    resized.observe(element);
    return () => resized.disconnect();
  }, [scroller]);
  /** The turn the rail asked for, until it is drawn and in view. */
  const [going, go] = useState<string>();
  const land = () => {
    const element = scroller.current;
    if (!element || going === undefined) return;
    // A turn outside those drawn draws from there first.
    const row = rows.findIndex((each) => each.key === going);
    if (row >= 0 && (row < from || (row >= to && row < rows.length - ROWS_SHOWN))) {
      calm.current = true;
      setFirst(going);
      return;
    }
    const holder = element.querySelector<HTMLElement>(`[data-entry="${CSS.escape(going)}"]`);
    go(undefined);
    if (!holder) return;
    setFollowing(false);
    place(element, laidOutTop(holder, element) - 16);
    keep(element, holder);
  };
  useLayoutEffect(land);
  return {
    rail: {
      marks: turns.map((turn, index) => ({ ...turn, shown: rail.shown[index] ?? false })),
      current: rail.current,
    },
    measure,
    go,
  };
}
