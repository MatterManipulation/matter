import type { WindowLocation } from "@matter/ui/host";
import {
  EMPTY_AREA,
  type QuarkWindow,
  quarkWindowId,
  type WindowArea,
  type WindowId,
  type WindowLayout,
  type WindowPage,
  type WindowRatios,
} from "../contract/window-area.ts";
import { compareVersions } from "../sdk/date-version.ts";
import {
  isMatterWindow,
  type MatterWindow,
  type Placement,
  type WindowRect,
} from "../sdk/windows.ts";
import { type FramedQuark, isKept } from "./connections.ts";
import { swapped } from "./window-layout.ts";
import { floatingHalf } from "./window-places.ts";

export { EMPTY_AREA, quarkWindowId, type WindowArea, type WindowId, type WindowPage };

/** A quark's window as it opens: on the computer whose quark it shows. */
export interface QuarkWindowOpening extends QuarkWindow {
  computer: string;
}
const idOf = (which: MatterWindow | QuarkWindow): WindowId =>
  typeof which === "string" ? which : quarkWindowId(which);

/** What quark windows can show: the quarks with windows on every computer
 * the page holds a connection to, and those computers. A window of a
 * computer among them whose quark isn't there is gone with its quark; one
 * of a computer not among them waits, saying so, until it is. */
export interface Reached {
  readonly quarks: readonly FramedQuark[];
  readonly computers: ReadonlySet<string>;
}

const without = <Id extends string>(ids: readonly Id[], id: Id) =>
  ids.filter((item) => item !== id);

/** The windows open from the start, the last one active. */
export function started(
  windows: readonly (MatterWindow | QuarkWindowOpening)[],
  area: WindowArea = EMPTY_AREA,
): WindowArea {
  return windows.reduce((now, which) => opened(now, which), area);
}

/** With its sidebar put away, or brought back. */
export function withSidebar(area: WindowArea, id: WindowId, collapsed: boolean): WindowArea {
  return {
    ...area,
    collapsed: collapsed ? [...without(area.collapsed, id), id] : without(area.collapsed, id),
  };
}

/** With its sidebar at the width the person dragged it to, or at its view's own. */
export function withSidebarWidth(
  area: WindowArea,
  id: WindowId,
  width: number | undefined,
): WindowArea {
  const { [id]: _, ...others } = area.sidebarWidths;
  return { ...area, sidebarWidths: width === undefined ? others : { ...others, [id]: width } };
}

/** With its end panel put away, or brought back. */
export function withEndPanel(area: WindowArea, id: WindowId, collapsed: boolean): WindowArea {
  return {
    ...area,
    endPanelCollapsed: collapsed
      ? [...without(area.endPanelCollapsed, id), id]
      : without(area.endPanelCollapsed, id),
  };
}

/** With its end panel at the chosen width, or the view's default. */
export function withEndPanelWidth(
  area: WindowArea,
  id: WindowId,
  width: number | undefined,
): WindowArea {
  const { [id]: _, ...others } = area.endPanelWidths;
  return { ...area, endPanelWidths: width === undefined ? others : { ...others, [id]: width } };
}

/** The page a window shows in the hand: its item where none is kept, as in an
 * area saved before windows had pages. */
export const pageOf = (area: WindowArea, id: WindowId): WindowPage => area.pages[id] ?? "item";

/** At `page`: an item it is opened at is over whatever page it was at. */
export function withPage(area: WindowArea, id: WindowId, page: WindowPage): WindowArea {
  return { ...area, pages: { ...area.pages, [id]: page } };
}

/** The quark a window is of, on its computer, among those `reached` with a UI now. */
export function ownerOf(area: WindowArea, id: WindowId, reached: Reached): FramedQuark | undefined {
  const computer = area.computers[id];
  return reached.quarks.find(
    (quark) => quark.computer === computer && quark.manifest.id === area.quarks[id]?.quarkId,
  );
}

/** The first kit whose windows are pages in the hand. */
const HAND_KIT = "2026.12.29.21";

/** Made before windows were pages in the hand: its list is what its sidebar
 * was, which may be nothing a person opens it for (a PDF's comments), and may
 * never say what they picked. */
export const madeBeforeHand = (quark: FramedQuark | undefined): boolean =>
  quark !== undefined && !isKept(quark) && compareVersions(quark.manifest.kit, HAND_KIT) < 0;

/** Whether a quark window's computer is one the page holds no connection to. */
export const awayFrom = (area: WindowArea, id: WindowId, reached: Reached): boolean => {
  const computer = area.computers[id];
  return computer !== undefined && !reached.computers.has(computer);
};

/** The open windows there is something to show in: a quark removed or turned
 * off takes its windows with it, and they come back where they were with it;
 * a window of a computer the page isn't connected to shows that. */
export function shownIn(area: WindowArea, reached: Reached): WindowId[] {
  return area.open.filter(
    (id) =>
      isMatterWindow(id) || ownerOf(area, id, reached) !== undefined || awayFrom(area, id, reached),
  );
}

/** A window's place, as saved; null before it has one. One its quark no
 * longer has stays, and the window says so and offers the start, rather
 * than the place the person left it at being lost. */
export function locationIn(
  area: WindowArea,
  id: WindowId,
  reached: Reached,
): WindowLocation | null {
  const quark = isMatterWindow(id) ? undefined : ownerOf(area, id, reached);
  if (!quark) return null;
  return area.places[id] ?? null;
}

/** Showing its quark on `computer`, in the same window: the place it held
 * was the other computer's, so it starts at its quark's first view. */
export function shownOn(area: WindowArea, id: WindowId, computer: string): WindowArea {
  if (area.computers[id] === computer) return area;
  const { [id]: _other, ...places } = area.places;
  return { ...area, computers: { ...area.computers, [id]: computer }, places };
}

/** At another place in its quark. */
export function navigated(area: WindowArea, id: WindowId, place: WindowLocation): WindowArea {
  return { ...area, places: { ...area.places, [id]: place } };
}

/** Restored, active, and in Focus when another window was. */
export function raised(area: WindowArea, id: WindowId): WindowArea {
  return {
    ...area,
    active: id,
    recent: [...without(area.recent, id), id],
    minimized: without(area.minimized, id),
    zoomed: area.zoomed ? id : null,
  };
}

/** Opened, or raised when it is open, at its list, or at the `item` it was
 * asked for. A quark's window is opened with what it is and its computer, so
 * its quark is always the one that opened it. */
export function opened(
  before: WindowArea,
  which: MatterWindow | QuarkWindowOpening,
  page: WindowPage = "list",
): WindowArea {
  const id = idOf(which);
  const area = withPage(before, id, page);
  if (area.open.includes(id)) return raised(area, id);
  if (typeof which === "string") return raised({ ...area, open: [...area.open, id] }, id);
  const { computer, ...window } = which;
  // A place kept for the window's ID on another computer is that computer's
  // (its thread, its file): the window starts at its quark's first view.
  const was = area.computers[id];
  const { [id]: _other, ...places } = area.places;
  return raised(
    {
      ...area,
      open: [...area.open, id],
      quarks: { ...area.quarks, [id]: window },
      computers: { ...area.computers, [id]: computer },
      places: was === undefined || was === computer ? area.places : places,
    },
    id,
  );
}

/** The first of a quark's windows no open window is, a window of a quark that
 * is gone for now among them, on `computer`. */
export function freshWindow(
  area: WindowArea,
  quarkId: string,
  computer: string,
): QuarkWindowOpening {
  for (let number = 1; ; number += 1)
    if (!area.open.includes(quarkWindowId({ quarkId, number })))
      return { quarkId, number, computer };
}

/** The window shown after `id` goes: the last opened that is shown and not minimized. */
const nextAfter = (area: WindowArea, id: WindowId, shown: readonly WindowId[]) =>
  shown.findLast((item) => item !== id && !area.minimized.includes(item)) ?? null;

/** Closed. The next shown window becomes active, except in a floating area
 * out of Focus, where none is. A focused window takes Focus with it: the
 * rest are laid out as before it. */
export function closed(
  area: WindowArea,
  id: WindowId,
  { shown }: { shown: readonly WindowId[] },
): WindowArea {
  const next = nextAfter(area, id, shown);
  const floating = area.arrangement === "floating";
  const { [id]: _closed, ...quarks } = area.quarks;
  const { [id]: _page, ...pages } = area.pages;
  return {
    ...area,
    open: without(area.open, id),
    minimized: without(area.minimized, id),
    zoomed: area.zoomed === id ? null : area.zoomed,
    active: area.active === id ? (floating && area.zoomed !== id ? null : next) : area.active,
    recent: without(area.recent, id),
    order: without(area.order, id),
    // Closed, it isn't one to bring back: another opened under its id is new.
    away: area.away && without(area.away, id),
    mini: area.mini?.id === id ? null : area.mini,
    quarks,
    pages,
  };
}

/** Without what was kept of computers no longer among `known` (this one and
 * those added here): their open windows close, and the places and computers
 * kept for windows closed earlier go, so none comes back to a computer that
 * is gone. Unchanged when every window's computer is known. */
export function keptTo(
  area: WindowArea,
  known: ReadonlySet<string>,
  { shown }: { shown: readonly WindowId[] },
): WindowArea {
  const gone = Object.keys(area.computers).filter((id) => !known.has(area.computers[id] ?? ""));
  if (gone.length === 0) return area;
  const isGone = (id: string) => gone.includes(id);
  const left = shown.filter((id) => !isGone(id));
  const closedAll = area.open
    .filter(isGone)
    .reduce((now, id) => closed(now, id, { shown: left }), area);
  const keep = <V>(record: Readonly<Record<string, V>>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => !isGone(id)));
  return { ...closedAll, places: keep(closedAll.places), computers: keep(closedAll.computers) };
}

/** With every quark window closed, each keeping its place to reopen at, for a
 * page reloaded because one of them got stuck. Matter's own windows stay. */
export function withoutQuarkWindows(area: WindowArea): WindowArea {
  const isQuark = (id: WindowId) => Object.hasOwn(area.quarks, id);
  const shown = area.open.filter((id) => !isQuark(id));
  return area.open.filter(isQuark).reduce((next, id) => closed(next, id, { shown }), area);
}

export function minimizedWindow(
  area: WindowArea,
  id: WindowId,
  shown: readonly WindowId[],
): WindowArea {
  const next = nextAfter(area, id, shown);
  return {
    ...area,
    minimized: area.minimized.includes(id) ? area.minimized : [...area.minimized, id],
    active: area.active === id ? next : area.active,
    // Put away, a focused window takes Focus with it, as a closed one does.
    zoomed: area.zoomed === id ? null : area.zoomed,
  };
}

/** The ones the toggle brings back now: those it sent that are still in
 * the tray and shown, as a quark's window isn't while its quark is off. */
const comingBack = (area: WindowArea, shown: readonly WindowId[]) =>
  (area.away ?? []).filter((id) => shown.includes(id) && area.minimized.includes(id));

/** Every window shown goes to the tray, remembered for `awayToggled` to
 * bring back together; with none shown, nothing changes. */
export function sentAway(area: WindowArea, shown: readonly WindowId[]): WindowArea {
  const showing = shown.filter((id) => !area.minimized.includes(id));
  if (showing.length === 0) return area;
  return {
    ...area,
    minimized: [...area.minimized, ...showing],
    active: null,
    zoomed: null,
    away: showing,
  };
}

/** With any window shown, every one is sent away; with none shown, those
 * sent away come back (`broughtBack`). */
export function awayToggled(area: WindowArea, shown: readonly WindowId[]): WindowArea {
  const away = sentAway(area, shown);
  return away !== area ? away : broughtBack(area, shown);
}

/** Those sent away come back where they were, the most recent in front. One
 * the person closed meanwhile is forgotten; one whose quark is off waits to
 * come back with the rest. With none to bring back, nothing changes. */
export function broughtBack(area: WindowArea, shown: readonly WindowId[]): WindowArea {
  const back = comingBack(area, shown);
  const front = area.recent.findLast((id) => back.includes(id));
  if (!front) return area;
  const waiting = (area.away ?? []).filter((id) => !back.includes(id));
  return raised(
    {
      ...area,
      minimized: area.minimized.filter((id) => !back.includes(id)),
      away: waiting.length > 0 ? waiting : null,
    },
    front,
  );
}

/** Into Focus, or out of it when it already is. */
export function focusToggled(area: WindowArea, id: WindowId): WindowArea {
  return { ...raised(area, id), zoomed: area.zoomed === id ? null : id };
}

function unzoomed(area: WindowArea): WindowArea {
  return area.zoomed === null ? area : { ...area, zoomed: null };
}

/** Arranged another way, out of Focus. */
export function rearranged(area: WindowArea, arrangement: WindowLayout): WindowArea {
  return { ...unzoomed(area), arrangement };
}

export function divided(area: WindowArea, ratios: Partial<WindowRatios>): WindowArea {
  return { ...area, ratios: { ...area.ratios, ...ratios } };
}

export function moved(area: WindowArea, id: WindowId, rect: WindowRect): WindowArea {
  // The small window keeps where it was moved apart, so it goes back where it was.
  if (area.mini?.id === id) return { ...area, mini: { id, rect } };
  return { ...area, geometry: { ...area.geometry, [id]: rect } };
}

/** `id` as the one small window floating above the others, in front; the one
 * that was goes back to the layout. Out of Focus, if it was in it. */
export function minied(area: WindowArea, id: WindowId): WindowArea {
  if (area.mini?.id === id) return raised(area, id);
  return raised({ ...area, zoomed: area.zoomed === id ? null : area.zoomed, mini: { id } }, id);
}

/** `ids` in tiling order: the order the person or an agent set, then the order they opened. */
export function arranged(area: WindowArea, ids: readonly WindowId[]): WindowId[] {
  return [
    ...area.order.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !area.order.includes(id)),
  ];
}

/** The two trade places in the tiling order; nothing else of either changes. */
export function swappedWindows(
  area: WindowArea,
  a: WindowId,
  b: WindowId,
  shown: readonly WindowId[],
): WindowArea {
  if (!shown.includes(a) || !shown.includes(b)) return area;
  return { ...area, order: swapped(arranged(area, shown), a, b) };
}

/** Where an agent asked, the way the layout reads the name. A floating
 * window takes half the area for a side; tiling fills slots from the left, so
 * `left` is the first slot and `right` the last, and top and bottom leave the
 * window where the layout puts it. */
export function placed(
  area: WindowArea,
  id: WindowId,
  where: Placement,
  { bounds, shown }: { bounds: WindowRect; shown: readonly WindowId[] },
): WindowArea {
  if (where === "mini") return minied(area, id);
  // Any other placement gives the small window back to the layout.
  const back = area.mini?.id === id ? { ...area, mini: null } : area;
  if (where === "maximized") return { ...back, zoomed: id };
  const out = unzoomed(back);
  if (area.arrangement === "floating")
    return where === "tiled" ? out : moved(out, id, floatingHalf(bounds, where));
  const others = without(arranged(out, shown), id);
  if (where === "left") return { ...out, order: [id, ...others] };
  if (where === "right") return { ...out, order: [...others, id] };
  return out;
}
