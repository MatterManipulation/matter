/**
 * The places asking for one web page, in the order they last asked: the last
 * shows it. A place is a lease, told apart by identity: it asks by being
 * drawn and again by Show here, and stops by going, which gives the page back
 * to the place that asked before it.
 */
export const asking = <Ask>(asks: readonly Ask[], ask: Ask): readonly Ask[] => [
  ...asks.filter((each) => each !== ask),
  ask,
];
export const released = <Ask>(asks: readonly Ask[], ask: Ask): readonly Ask[] =>
  asks.filter((each) => each !== ask);

/** The place showing a page: the last asking to show it, not only to keep
 * it drawn out of sight. */
export const showingAt = <Ask>(asks: readonly Ask[], outOfSight: (ask: Ask) => boolean) =>
  asks.findLast((ask) => !outOfSight(ask));

/** Where a page is drawn: at the place showing it (`showingAt`) while that
 * is on screen; else at the last on screen asking only to keep it drawn out
 * of sight, which never takes it from the place showing it but pictures it
 * while that is away, as in a window put away; else where it rests. */
export function drawnAt<Ask>(
  asks: readonly Ask[],
  outOfSight: (ask: Ask) => boolean,
  onScreen: (ask: Ask) => boolean,
): { ask: Ask; seen: boolean } | undefined {
  const showing = showingAt(asks, outOfSight);
  if (showing && onScreen(showing)) return { ask: showing, seen: true };
  const kept = asks.findLast((ask) => outOfSight(ask) && onScreen(ask));
  if (kept) return { ask: kept, seen: false };
  const ask = showing ?? asks.at(-1);
  return ask && { ask, seen: showing !== undefined };
}

/** A window a place is in, as the host names it. */
interface PlaceWindow {
  id: string;
  title: string;
}

/** What a place that asked says while another shows the page: where it is,
 * in Matter's words. `here` and `showing` are each place's window, if it is
 * in one the host knows. */
export function shownWhere(here: PlaceWindow | undefined, showing: PlaceWindow | undefined) {
  if (!showing) return "Shown elsewhere";
  return here?.id === showing.id ? "Shown elsewhere in this window" : `Shown in ${showing.title}`;
}
