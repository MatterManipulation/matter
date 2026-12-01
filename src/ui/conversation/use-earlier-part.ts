import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { earlierRow } from "./drawing.ts";
import type { EarlierRead } from "./earlier.ts";
import type { Row } from "./flow-types.ts";
import { laidOutTop } from "./transcript-geometry.ts";

/** A fling has rested once the view moved no more for this long. */
const REST = 150;

/** The last record that starts in view: what is drawn above leaves it in place. */
function lastInView(scroller: HTMLElement, content: HTMLElement, height: number) {
  const inSight = (each: HTMLElement) =>
    laidOutTop(each, scroller) < scroller.scrollTop + height && each.offsetParent !== null;
  const row = [...content.querySelectorAll<HTMLElement>(":scope > [data-row]")].findLast(inSight);
  return row && ([...row.querySelectorAll<HTMLElement>("[data-entry]")].findLast(inSight) ?? row);
}

/** Reads the part of the journal before what is held, as the person reads up
 * to it, asks for it, or finds in the conversation, and draws it with what is
 * in view left where it is. */
export function useEarlierPart({
  earlier,
  rows,
  from,
  calm,
  setFirst,
  scroller,
  content,
  inView,
  following,
  kept,
  keep,
  finding,
}: {
  earlier: EarlierRead | undefined;
  rows: readonly Row[];
  from: number;
  calm: RefObject<boolean>;
  setFirst: Dispatch<SetStateAction<string | undefined>>;
  scroller: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  inView(): number;
  following: RefObject<boolean>;
  kept: RefObject<{ row: HTMLElement; at: number } | undefined>;
  keep(element: HTMLElement, row: HTMLElement): void;
  finding: boolean;
}) {
  const asked = useRef(false);
  /** A finger moves the words, or its fling goes on: putting the view anywhere
   * then fights it, so what is above is drawn once it rests. */
  const moving = useRef(false);
  const down = useRef(false);
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [rests, setRests] = useState(0);
  /** A part read up to isn't drawn yet, come or not: its line keeps its room. */
  const [coming, setComing] = useState(false);
  const rest = () => {
    clearTimeout(resting.current);
    if (!moving.current || down.current) return;
    resting.current = setTimeout(() => {
      moving.current = false;
      setRests((count) => count + 1);
    }, REST);
  };
  const finger = (on: EventTarget) => {
    down.current = true;
    moving.current = true;
    const up = (event: Event) => {
      down.current = (event as TouchEvent).touches.length > 0;
      rest();
    };
    // Heard on what it touched, which may be drawn away meanwhile.
    for (const end of ["touchend", "touchcancel"]) on.addEventListener(end, up, { once: true });
  };
  /** Where what is in view is now, for when the part comes: a turn it cut in
   * two is drawn again whole. A wheel at the top, which scrolls nothing, lets
   * go of `kept` alone. */
  const held = useRef<{ row: HTMLElement; at: number }>(undefined);
  const holdWhileAsked = () => {
    const element = scroller.current;
    const inner = content.current;
    if (!asked.current || following.current || !element || !inner) return;
    const row = lastInView(element, inner, inView());
    if (row) held.current = { row, at: laidOutTop(row, element) - element.scrollTop };
  };
  const askEarlier = () => {
    if (!earlier || earlier.loading) return;
    asked.current = true;
    setComing(from === 0);
    // Held first, it stays first drawn until the part is.
    if (!following.current) setFirst((first) => first ?? rows[from]?.key);
    holdWhileAsked();
    void earlier.load();
  };
  /** Read up to within a window of the first row drawn, earlier ones are drawn
   * above it, or the part before them is read. */
  const readUp = () => {
    const element = scroller.current;
    const inner = content.current;
    rest();
    if (!element || !inner || following.current || element.scrollTop >= element.clientHeight)
      return;
    const firstDrawn = inner.querySelector<HTMLElement>(":scope > [data-row]");
    if (from === 0 || !firstDrawn) {
      if (!earlier?.problem) askEarlier();
    } else if (!moving.current) {
      keep(element, firstDrawn);
      calm.current = true;
      setFirst(earlierRow(rows, from));
    }
  };
  const rested = useEffectEvent(readUp);
  useLayoutEffect(() => {
    if (rests > 0) rested();
  }, [rests]);
  // It came, and the person is still near where it goes: a batch of it draws.
  useLayoutEffect(() => {
    if (!asked.current || earlier?.loading || moving.current) return;
    asked.current = false;
    setComing(false);
    const element = scroller.current;
    if (!element || following.current) return;
    kept.current = held.current;
    calm.current = true;
    if (from === 0 || element.scrollTop > element.clientHeight) return;
    setFirst(earlierRow(rows, from));
  });
  const findEarlier = useEffectEvent(askEarlier);
  const ready = earlier !== undefined && !earlier.loading && !earlier.problem;
  useEffect(() => {
    if (finding && ready) findEarlier();
  }, [finding, ready]);
  return { askEarlier, holdWhileAsked, readUp, finger, coming };
}
