import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import type { WindowLocation } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { type OpensOn, openSettingsAtom, SHOWN_NOW } from "./shell/settings.ts";
import { personOpenedAtom, type useWindowArea, windowAreaAtom } from "./use-window-area.ts";
import { focusWindow } from "./WindowFrame.tsx";
import { planOneAtATime, planReusing } from "./window-requests.ts";

type WindowArea = ReturnType<typeof useWindowArea>;

/**
 * What the person opens, and how it takes the focus: one of Matter's own
 * windows, a quark's window on a computer, a quark's page in Settings. Each
 * window opened for the person is named in `personOpenedAtom`, which
 * `useFocusPersonOpened` focuses once it is drawn.
 */
export function usePersonOpens({
  registry,
  windows: { openWindow, openQuarkWindow },
  atHere,
}: {
  registry: AtomRegistry.AtomRegistry;
  windows: WindowArea;
  /** Where what is this computer's opens. */
  atHere: OpensOn;
}) {
  /** Opens one of Matter's windows for the person, which takes the focus:
   * Settings at the page it was at, on the computer shown now. */
  const openForPerson = useCallback(
    (which: "settings" | "marketplace") => {
      if (which === "settings") return registry.set(openSettingsAtom, { on: SHOWN_NOW });
      openWindow(which);
      registry.set(personOpenedAtom, which);
    },
    [openWindow, registry],
  );
  /** A quark's window the person opened, as its plan answers, takes the focus. */
  const openedForPerson = useCallback(
    (plan: ReturnType<typeof openQuarkWindow>) => {
      if (plan.ok) registry.set(personOpenedAtom, plan.id);
      return plan;
    },
    [registry],
  );
  const openSettings = useCallback(() => openForPerson("settings"), [openForPerson]);
  /** The window in front after the person changed which shows, as by
   * Minimize, Close or a layout, takes the focus: theirs went with the one
   * that left, or with the control they used. */
  const focusFront = useCallback(() => {
    const front = registry.get(windowAreaAtom).active;
    if (front) registry.set(personOpenedAtom, front);
  }, [registry]);
  const showSettings = useAtomSet(openSettingsAtom);
  /** This computer's quark's page in Settings, at `tab` and `row`. */
  const showQuark = useCallback(
    (quarkId: string, tab?: string, row?: string) =>
      showSettings({ target: { quark: quarkId, tab, row }, on: atHere }),
    [showSettings, atHere],
  );
  /** Takes the person to a quark's window on `computer`, at `at` when given,
   * as a card's or a held item's Open does: the quark's window they were in
   * last goes there rather than another opening beside it (`planReusing`). */
  const openOn = useCallback(
    (quark: string, computer: string, at?: WindowLocation) => {
      const result = openedForPerson(
        openQuarkWindow({ action: "open", quark, computer, item: true, ...at }, planReusing),
      );
      if (!result.ok) toast.error(result.failure.message);
    },
    [openQuarkWindow, openedForPerson],
  );
  /** Takes the person to `computer`'s own window of the quark, wherever it is
   * (`planOneAtATime`), from another computer's window of it. */
  const openThere = (quark: string, computer: string) => {
    const result = openedForPerson(
      openQuarkWindow({ action: "open", quark, computer }, planOneAtATime),
    );
    if (!result.ok) toast.error(result.failure.message);
  };
  return {
    openForPerson,
    openedForPerson,
    openSettings,
    focusFront,
    showSettings,
    showQuark,
    openOn,
    openThere,
  };
}

/** A window the person opened (`personOpenedAtom`) takes the focus once drawn. */
export function useFocusPersonOpened(registry: AtomRegistry.AtomRegistry): void {
  // A window the person opens takes the focus once drawn (`personOpenedAtom`),
  // after whatever they opened it from, the palette say, gave it back.
  const personOpened = useAtomValue(personOpenedAtom);
  useEffect(() => {
    if (!personOpened) return;
    registry.set(personOpenedAtom, null);
    focusWindow(personOpened);
  }, [personOpened, registry]);
}
