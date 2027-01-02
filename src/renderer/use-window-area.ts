import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type { WindowLocation } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useContext, useEffect, useState } from "react";
import { toast } from "sonner";
import { saveArea } from "../home/window-area.ts";
import { matterFailureOf } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import { viewsOf } from "../sdk/views.ts";
import type { MatterWindow, WindowFailure } from "../sdk/windows.ts";
import { computersAtom } from "./shell/computers.ts";
import { framedQuarksAtom } from "./shell/matter-state.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { leaveSettingsAtom } from "./shell/unsaved.ts";
import {
  awayFrom,
  closed,
  EMPTY_AREA,
  focusToggled,
  keptTo,
  locationIn,
  madeBeforeHand,
  minied,
  minimizedWindow,
  navigated,
  opened,
  ownerOf,
  type QuarkWindowOpening,
  type Reached,
  raised,
  shownIn,
  shownOn,
  type WindowArea,
  type WindowId,
  withPage,
} from "./window-area.ts";
import { windowClosed } from "./window-failures.ts";
import type { WindowLayout } from "./window-layout.ts";
import { nameAt, namedWindow, type WindowName } from "./window-places.ts";
import { type OpenRequest, placeRefusal, planOpen } from "./window-requests.ts";

/** A place the window refused, as the quark's `navigate` or `open` hears it. */
const refusedPlace = ({ code, message, guidance }: WindowFailure) =>
  matterFailureOf({ code, message, ...(guidance ? { guidance } : {}) });

/** The quarks with windows on every computer the page reaches, as each
 * computer's Matter runs them now, and those computers. */
const windowedAtom = Atom.readable(
  (get): Reached => ({
    quarks: get(framedQuarksAtom),
    computers: new Set(get(connectionsAtom).all.map((each) => each.computer.id)),
  }),
);

/** The computers a window may be of, once the device's roster is read: those
 * the page holds (its own computer's among them) and those on the roster, as
 * one key that changes only with them. None before the roster is read, or
 * while it can't be, so nothing is dropped for what isn't known yet. */
export const knownAtom = Atom.readable((get): string | null => {
  const said = get(computersAtom);
  const held = get(connectionsAtom);
  if (!AsyncResult.isSuccess(said) || !said.value.ok) return null;
  const ids = new Set([
    ...held.all.map((each) => each.computer.id),
    ...said.value.computers.map(({ id }) => id),
  ]);
  return JSON.stringify([...ids].sort());
});

/** Whether what is of `computer` names it by that alone: it isn't the one the
 * person is at (a phone's page is at none), while there is another. One at
 * theirs is named only where several have the thing. */
export const isElsewhereAtom = Atom.readable((get) => {
  const here = get(connectionsAtom).here?.computer.id;
  const known = get(knownAtom);
  const several = here !== undefined || (known !== null && JSON.parse(known).length > 1);
  return (computer: string): boolean => several && computer !== here;
});

/** Takes the person to a quark's window as `plan` decides, planOpen unless
 * the caller has its own rule: the window opens, or comes forward, then goes
 * to the place the request names. Every way into a quark's window (a menu
 * tile, a view's `open`, a notification, an agent, a hand-off to a draft)
 * comes through here, so each brings the same window forward on the same
 * computer. In the hand it shows the item when the request names a place or is
 * for an `item`, and else the list, or the item of a quark made before the
 * hand; a window named with no place is only brought forward, as it was.
 * Answers the plan, a refusal saying why nothing changed. */
export function openQuark(
  registry: AtomRegistry.AtomRegistry,
  request: OpenRequest,
  plan: typeof planOpen = planOpen,
) {
  const now = registry.get(windowAreaAtom);
  const planned = plan(now, request, {
    layout: now.arrangement,
    quarks: registry.get(windowedAtom),
  });
  if (planned.ok) {
    const { target, id, place } = planned;
    registry.update(windowAreaAtom, (current) => {
      const shown = typeof target === "string" ? raised(current, target) : opened(current, target);
      const there = place ? navigated(shown, id, place) : shown;
      if (request.view !== undefined || request.item)
        return withPage(there, id, request.page ?? "item");
      if (request.window !== undefined) return there;
      const quark = ownerOf(there, id, registry.get(windowedAtom));
      return withPage(there, id, request.page ?? (madeBeforeHand(quark) ? "item" : "list"));
    });
  }
  return planned;
}

/** Matter's window area: which windows are open, where, and what each
 * shows. The page opens with the one it saved (`ShellAtoms`). */
export const windowAreaAtom = Atom.keepAlive(Atom.make<WindowArea>(EMPTY_AREA));

/** The window the person just opened, however they opened it (the palette,
 * a shortcut, the mark's menu, a notification, a card's Open, a quark asking
 * for its settings), until it takes the focus once drawn (`useFocusPersonOpened`), so the
 * keys go to it and never to the window or page they were in. An agent's
 * window never sets it: the person's focus stays where it was. */
export const personOpenedAtom = Atom.keepAlive(Atom.make<WindowId | null>(null));

/** Whether the sheet of the open windows shows (`OpenWindows`), which holding
 * the mark and a page's … open in the hand. */
export const openWindowsShownAtom = Atom.keepAlive(Atom.make(false));

/**
 * Matter's window area as the page draws and changes it, saved once it
 * rests, with what each quark named its windows. Every change reads the area
 * as the last change left it, rendered or not: two changes before a render
 * both apply, and no window ID is handed out twice. The callbacks are the
 * same for the page's life, reading the quarks as they are when called, so a
 * window isn't drawn again for a change elsewhere.
 */
export function useWindowArea() {
  const registry = useContext(RegistryContext);
  const area = useAtomValue(windowAreaAtom);
  const windowed = useAtomValue(windowedAtom);
  const change = useCallback(
    (next: (current: WindowArea) => WindowArea) => registry.update(windowAreaAtom, next),
    [registry],
  );
  // A computer removed here takes its windows with it, and the saved area
  // brings back none of one no longer in the list: no window waits for a
  // computer that isn't coming back.
  const known = useAtomValue(knownAtom);
  useEffect(() => {
    if (known === null) return;
    const ids = new Set<string>(JSON.parse(known));
    change((current) =>
      keptTo(current, ids, { shown: shownIn(current, registry.get(windowedAtom)) }),
    );
  }, [known, change, registry]);
  // A save that fails says so, one notice however often it fails, and the
  // page goes on as it is: the next change saves again.
  const save = useCallback((value: WindowArea) => {
    try {
      saveArea(value);
    } catch (error) {
      const problem = problemOf(error);
      toast.error(problem.message, {
        id: "window-area-save",
        ...(problem.guidance ? { description: problem.guidance } : {}),
      });
    }
  }, []);
  // Saved once the area rests, so a drag writes once, and as the window goes,
  // so a change just before quitting is kept too.
  useEffect(() => {
    const timer = window.setTimeout(() => save(area), 300);
    return () => window.clearTimeout(timer);
  }, [area, save]);
  useEffect(() => {
    const saveLatest = () => save(registry.get(windowAreaAtom));
    window.addEventListener("pagehide", saveLatest);
    return () => {
      window.removeEventListener("pagehide", saveLatest);
      saveLatest();
    };
  }, [save, registry]);

  const [names, setNames] = useState<Readonly<Record<string, WindowName>>>({});
  const name = useCallback(
    (id: WindowId, given: string | null, at: WindowLocation, ui: object) =>
      setNames((current) => namedWindow(current, id, given, at, ui)),
    [],
  );
  const [flash, setFlash] = useState<{ ids: string[]; at: number } | null>(null);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(timer);
  }, [flash]);

  const layout: WindowLayout = area.arrangement;
  /** The quark a window is of, while it has a UI. */
  const owner = (id: WindowId) => ownerOf(area, id, windowed);
  /** Whether a window's computer is one the page isn't connected to now. */
  const away = (id: WindowId) => awayFrom(area, id, windowed);
  const open = shownIn(area, windowed);
  /** The minimized windows among them; the rest come back minimized with their quark. */
  const minimized = area.minimized.filter((id) => open.includes(id));
  const locationOf = (id: WindowId) => locationIn(area, id, windowed);
  /** What the quark named a window after, while `ui` draws the place it named. */
  const nameOf = (id: WindowId, ui: object | undefined) => nameAt(names, id, locationOf(id), ui);

  const raise = useCallback((id: WindowId) => change((current) => raised(current, id)), [change]);
  const openWindow = useCallback(
    (which: MatterWindow | QuarkWindowOpening) => change((current) => opened(current, which)),
    [change],
  );
  const shown = useCallback(
    (current: WindowArea) => shownIn(current, registry.get(windowedAtom)),
    [registry],
  );
  const close = useCallback(
    (id: WindowId) => {
      if (!registry.get(windowAreaAtom).open.includes(id)) return;
      const leave = () => {
        change((now) => closed(now, id, { shown: shown(now) }));
        setNames(({ [id]: _gone, ...rest }) => rest);
        // Its failures go with it: a window opened later with its ID starts with none.
        windowClosed(id);
      };
      if (id !== "settings") return leave();
      registry.set(leaveSettingsAtom, { part: "window", leave });
      // Still open, it waits for an unsaved change: in front, to say so.
      if (registry.get(windowAreaAtom).open.includes(id)) raise(id);
    },
    [registry, shown, change, raise],
  );
  const minimize = useCallback(
    (id: WindowId) => change((current) => minimizedWindow(current, id, shown(current))),
    [shown, change],
  );
  const toggleFocus = useCallback(
    (id: WindowId) => change((current) => focusToggled(current, id)),
    [change],
  );
  const navigate = useCallback(
    (id: WindowId, next: WindowLocation) => {
      const quark = ownerOf(registry.get(windowAreaAtom), id, registry.get(windowedAtom));
      if (!quark || !(next.view in viewsOf(quark.manifest)))
        throw new Error(`Unknown view: ${next.view}`);
      // The quark's own navigate hears why, as its coded failure.
      const unsaved = placeRefusal(next);
      if (unsaved) throw refusedPlace(unsaved);
      change((current) => navigated(current, id, next));
    },
    [registry, change],
  );
  const openQuarkWindow = useCallback(
    (request: OpenRequest, plan = planOpen) => openQuark(registry, request, plan),
    [registry],
  );
  // Another of the quark's windows at a place on `computer`, as a link would
  // bring the person there: one already there comes forward, otherwise a new one opens.
  const openOn = useCallback(
    (
      id: WindowId,
      computer: string,
      next: WindowLocation,
      options?: { readonly mini?: boolean },
    ) => {
      const quark = ownerOf(registry.get(windowAreaAtom), id, registry.get(windowedAtom));
      if (!quark) return;
      const plan = openQuarkWindow({
        action: "open",
        quark: quark.manifest.id,
        computer,
        view: next.view,
        params: next.params,
      });
      if (!plan.ok) throw refusedPlace(plan.failure);
      if (options?.mini) change((current) => minied(current, plan.id));
    },
    [registry, openQuarkWindow, change],
  );
  // The same on the quark's own computer.
  const openPlace = useCallback(
    (id: WindowId, next: WindowLocation, options?: { readonly mini?: boolean }) => {
      const quark = ownerOf(registry.get(windowAreaAtom), id, registry.get(windowedAtom));
      if (quark) openOn(id, quark.computer, next, options);
    },
    [registry, openOn],
  );
  /**
   * The one rule for showing a place of the quark on another computer, as a
   * row of that computer's does: planned as an open there, so a window that
   * computer already shows it in (its one window, for a view that has one)
   * comes forward at it; otherwise this window shows it there, its computer
   * and its place saved in one update.
   */
  const navigateOn = useCallback(
    (id: WindowId, computer: string, next: WindowLocation) => {
      const now = registry.get(windowAreaAtom);
      const quarks = registry.get(windowedAtom);
      const quark = ownerOf(now, id, quarks);
      if (!quark || !(next.view in viewsOf(quark.manifest)))
        throw new Error(`Unknown view: ${next.view}`);
      if (computer === quark.computer) return navigate(id, next);
      const unsaved = placeRefusal(next);
      if (unsaved) throw refusedPlace(unsaved);
      const plan = planOpen(
        now,
        {
          action: "open",
          quark: quark.manifest.id,
          computer,
          view: next.view,
          params: next.params,
        },
        { layout: now.arrangement, quarks },
      );
      if (!plan.ok) throw refusedPlace(plan.failure);
      change((current) =>
        typeof plan.target === "string"
          ? withPage(navigated(raised(current, plan.target), plan.id, next), plan.id, "item")
          : navigated(shownOn(current, id, computer), id, next),
      );
    },
    [registry, navigate, change],
  );
  return {
    area,
    windowed,
    change,
    layout,
    open,
    minimized,
    owner,
    away,
    locationOf,
    nameOf,
    name,
    flash,
    setFlash,
    raise,
    openWindow,
    close,
    minimize,
    toggleFocus,
    navigate,
    openQuarkWindow,
    openPlace,
    navigateOn,
    openOn,
  };
}
