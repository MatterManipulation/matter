import type { WindowLocation } from "@matter/ui/host";
import { isJsonValue } from "../sdk/json.ts";
import { viewsOf } from "../sdk/views.ts";
import {
  isMatterWindow,
  notAllowed,
  type ShellRequest,
  unknownQuark,
  type WindowFailure,
  windowFailure,
} from "../sdk/windows.ts";
import type { FramedQuark } from "./connections.ts";
import {
  freshWindow,
  locationIn,
  ownerOf,
  type QuarkWindowOpening,
  quarkWindowId,
  type Reached,
  shownIn,
  type WindowArea,
  type WindowId,
  type WindowPage,
} from "./window-area.ts";
import { placementsFor, type WindowLayout } from "./window-layout.ts";
import { samePlace } from "./window-places.ts";

/** A request to open a quark's window, and, when the page knows it, the
 * computer whose quark it is: a window's own `open` names its window's.
 * `item` is for a caller with a thing of the quark's in hand (a card, a
 * notification, a draft), which may name no place for it: in the hand the
 * window shows its item then too. */
export type OpenRequest = Extract<ShellRequest, { action: "open" }> & {
  readonly computer?: string;
  readonly item?: true;
  /** The page of the hand it is for, where that isn't the item's. */
  readonly page?: WindowPage;
};
type OpenOptions = { layout: WindowLayout; quarks: Reached };

/** What a request to open a quark's window comes to: a refusal, or the
 * window to bring forward or open, and the place it moves to when the
 * request names one. */
type OpenPlan =
  | { ok: false; failure: WindowFailure }
  | {
      ok: true;
      quark: FramedQuark;
      /** One of the quark's open windows, or a new one of its. */
      target: WindowId | QuarkWindowOpening;
      id: WindowId;
      place?: WindowLocation;
    };

const refused = (failure: WindowFailure): OpenPlan => ({ ok: false, failure });

/** The most a window's place holds: its params' JSON, in characters. Every
 * open window's place is saved with the window area, in a store of a few
 * megabytes for the whole page. */
export const PLACE_PARAMS_MOST = 4096;

/** Why `place` can't be a window's place, if it can't: params the window
 * area can't save, as values JSON doesn't write or more of it than a place
 * holds. A view keeps an ID in its params and the rest in its quark's state. */
export function placeRefusal(place: WindowLocation): WindowFailure | undefined {
  const params = place.params ?? {};
  if (!isJsonValue(params))
    return windowFailure(
      "INVALID_PARAMS",
      "A window's place holds only what JSON writes.",
      "Pass params of strings, numbers, booleans, null, arrays and plain objects.",
    );
  const size = JSON.stringify(params).length;
  if (size > PLACE_PARAMS_MOST)
    return windowFailure(
      "INVALID_PARAMS",
      `A window's place holds at most ${PLACE_PARAMS_MOST} characters of params as JSON; these are ${size}.`,
      "Keep an ID in the params and the rest in the quark's state.",
    );
  return undefined;
}

/** Of `ids`, in the order shown, the window the person is in, else was in last, else the first. */
const lastOf = (now: WindowArea, ids: readonly WindowId[]): WindowId | undefined =>
  now.active && ids.includes(now.active)
    ? now.active
    : (now.recent.findLast((id) => ids.includes(id)) ?? ids[0]);

/** The quark's window the person is in, or was in last, of those shown and `wanted`. */
function lastWindow(
  now: WindowArea,
  quark: FramedQuark,
  quarks: Reached,
  wanted: (id: WindowId) => boolean = () => true,
): WindowId | undefined {
  return lastOf(
    now,
    shownIn(now, quarks).filter((id) => ownerOf(now, id, quarks) === quark && wanted(id)),
  );
}

/** The quark a request opens: of the computer it names, or of the window it
 * names, else Matter's own computer's when it runs there (`Reached` lists
 * those first), else the first computer's that has it. */
function quarkFor(
  now: WindowArea,
  reached: Reached,
  request: OpenRequest,
): FramedQuark | undefined {
  const computer =
    request.computer ?? (request.window === undefined ? undefined : now.computers[request.window]);
  return reached.quarks.find(
    (entry) =>
      entry.manifest.id === request.quark &&
      (computer === undefined || entry.computer === computer),
  );
}

/**
 * Decides a request to open a quark's window, an agent's, a menu tile's or a
 * view's `open`, from the area as the last change left it, drawn yet or not,
 * so two requests that arrive together each see what the other did. A named
 * window moves; a named place comes forward where a window of the quark
 * already shows exactly it, and opens beside the others where none does,
 * unless its view has one window, which then moves there if it is open; with
 * neither, the quark itself: its last window at its first view, where a new
 * window opens, comes forward, or a new one opens. A placement the layout
 * can't take changes nothing.
 */
export function planOpen(
  now: WindowArea,
  request: OpenRequest,
  { layout, quarks }: OpenOptions,
): OpenPlan {
  const placements = placementsFor(layout);
  if (request.placement && !placements.includes(request.placement))
    return refused(
      windowFailure(
        "PLACEMENT_UNAVAILABLE",
        `The window area's layout (${layout}) has no ${request.placement} place.`,
        `Ask for one of ${placements.join(", ")}; the layout is the person's.`,
      ),
    );
  const quark = quarkFor(now, quarks, request);
  if (!quark)
    return refused(
      isMatterWindow(request.quark) ? notAllowed(request.quark) : unknownQuark(request.quark),
    );
  const shown = shownIn(now, quarks);
  const mine = (id: WindowId) => ownerOf(now, id, quarks) === quark;
  const place =
    request.view !== undefined ? { view: request.view, params: request.params ?? {} } : undefined;
  let target: WindowId | QuarkWindowOpening;
  if (request.window !== undefined) {
    if (isMatterWindow(request.window)) return refused(notAllowed(request.window));
    // Known only once it is one of the quark's windows shown now.
    const id = shown.find((open) => open === request.window);
    if (id === undefined || !mine(id))
      return refused(
        windowFailure(
          "UNKNOWN_WINDOW",
          `No ${quark.manifest.title} window is ${request.window}.`,
          "Name one of its windows from matter_windows, or leave window out to open one.",
        ),
      );
    target = id;
  } else if (place) {
    const at = (here: (location: WindowLocation | null) => boolean) =>
      shown.filter((id) => mine(id) && here(locationIn(now, id, quarks)));
    let there = at((location) => samePlace(location, place));
    // A view with one window: the window that shows it, at whatever params.
    if (!there.length && viewsOf(quark.manifest)[place.view]?.oneWindow)
      there = at((location) => location?.view === place.view);
    target = lastOf(now, there) ?? freshWindow(now, quark.manifest.id, quark.computer);
  } else {
    // Not one of its other places, such as an agent's own window.
    const first = Object.keys(viewsOf(quark.manifest))[0];
    const atFirst = (id: WindowId) => {
      const at = locationIn(now, id, quarks);
      return at === null || at.view === first;
    };
    const last = lastWindow(now, quark, quarks, atFirst);
    if (last) return { ok: true, quark, target: last, id: last };
    // A closed window of the number it takes reopens where it was when that
    // is at the first view; otherwise the new one opens there.
    const fresh = freshWindow(now, quark.manifest.id, quark.computer);
    const id = quarkWindowId(fresh);
    const held = now.places[id];
    return first === undefined || held === undefined || held.view === first
      ? { ok: true, quark, target: fresh, id }
      : { ok: true, quark, target: fresh, id, place: { view: first, params: {} } };
  }
  const id = typeof target === "string" ? target : quarkWindowId(target);
  if (!place) return { ok: true, quark, target, id };
  if (!viewsOf(quark.manifest)[place.view])
    return refused(
      windowFailure("UNKNOWN_VIEW", `${quark.manifest.title} has no view ${place.view}.`),
    );
  const unsaved = placeRefusal(place);
  if (unsaved) return refused(unsaved);
  return { ok: true, quark, target, id, place };
}

/** Where a notification, a place picked in the palette, or Open on a card or
 * a held item takes the person: as planOpen decides, except that where no
 * window of the quark shows its place (or, with no place, none is at its
 * first view), the quark's window the person is in, or was in last, comes
 * forward, at the place when one is named, rather than another opening
 * beside it. One opens only where none of the quark's windows shows. */
export function planReusing(now: WindowArea, request: OpenRequest, options: OpenOptions): OpenPlan {
  const exact = planOpen(now, request, options);
  if (!exact.ok || typeof exact.target === "string") return exact;
  const last = lastWindow(now, exact.quark, options.quarks);
  return last ? planOpen(now, { ...request, window: last }, options) : exact;
}

/** Where a quark's tile takes the person, at any width: to the window of the
 * quark they were in last, on whichever computer and wherever it is (a
 * thread's place too), found before any computer is chosen to open on, so a
 * tile never opens a second one beside it; with none, or for a place, as
 * planOpen decides. A quark that wants another window has its own New. */
export function planOneAtATime(
  now: WindowArea,
  request: OpenRequest,
  options: OpenOptions,
): OpenPlan {
  if (request.view !== undefined || request.window !== undefined)
    return planOpen(now, request, options);
  const its = (id: WindowId) => {
    const owner = ownerOf(now, id, options.quarks);
    return (
      owner?.manifest.id === request.quark &&
      (request.computer === undefined || owner.computer === request.computer)
    );
  };
  const last = lastOf(now, shownIn(now, options.quarks).filter(its));
  const quark = last && ownerOf(now, last, options.quarks);
  return last && quark
    ? { ok: true, quark, target: last, id: last }
    : planOpen(now, request, options);
}
