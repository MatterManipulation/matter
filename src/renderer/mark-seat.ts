import { useLayoutEffect, useState, useSyncExternalStore } from "react";

/** Where a card keeps a place for Matter's mark, which is drawn there while
 * the card shows (`MarkSeat`, Nucleus.tsx). The card is drawn in the page's
 * body and the mark in the frame, so the place is told here. */
let seat: HTMLElement | null = null;
const listeners = new Set<() => void>();
const set = (next: HTMLElement | null) => {
  if (next === seat) return;
  seat = next;
  for (const listener of [...listeners]) listener();
};

export const markSeat = {
  get: (): HTMLElement | null => seat,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** A card came, or one going stayed: the mark goes to its place. */
  take: set,
  /** The card that keeps `place` goes: the mark goes home, unless another took over. */
  leave(place: HTMLElement | null): void {
    if (place && place === seat) set(null);
  },
};

/** The place `card` keeps for the mark. */
export const seatOf = (card: HTMLElement): HTMLElement | null =>
  card.querySelector<HTMLElement>("[data-mark-seat]");

/** A card's place for the mark: its middle on the page, in CSS pixels, and
 * whether the card asks something, which the mark says by its beam. */
export interface SeatPlace {
  x: number;
  y: number;
  asks: boolean;
}

/** `place` as it is laid out: not where a card still dropping in draws it. */
function placeOf(place: HTMLElement): SeatPlace {
  let x = place.offsetWidth / 2;
  let y = place.offsetHeight / 2;
  for (
    let at: HTMLElement | null = place;
    at;
    at = at.offsetParent instanceof HTMLElement ? at.offsetParent : null
  ) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y, asks: place.dataset.markSeat === "asks" };
}

/** The place a card keeps for the mark (`seated`), kept current as the card,
 * the page or `top` (where the card starts) changes: the last one's once it
 * has gone, as the mark folds there, and `taken` no more. */
export function useSeatPlace(top: number): { taken: boolean; seated: SeatPlace | null } {
  const seat = useSyncExternalStore(markSeat.subscribe, markSeat.get);
  const [place, setPlace] = useState<SeatPlace | null>(null);
  // `top` moves the card without resizing it.
  useLayoutEffect(() => {
    if (!seat) return;
    const read = () => {
      // A card out of sight, as installs are under a dialog, keeps no place.
      const now = seat.offsetParent ? placeOf(seat) : null;
      setPlace((was) =>
        was?.x === now?.x && was?.y === now?.y && was?.asks === now?.asks ? was : now,
      );
    };
    read();
    window.addEventListener("resize", read);
    const card = seat.closest("[data-matter-overlay]");
    const observer =
      typeof ResizeObserver === "undefined" || !card ? null : new ResizeObserver(read);
    if (card) observer?.observe(card);
    return () => {
      window.removeEventListener("resize", read);
      observer?.disconnect();
    };
  }, [seat, top]);
  return { taken: seat !== null, seated: place };
}
