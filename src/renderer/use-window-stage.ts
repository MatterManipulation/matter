import { useAtomSet } from "@effect/atom-react/Hooks";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useMemo, useRef } from "react";
import type { Appearance } from "../sdk/appearance.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import type { Placement } from "../sdk/windows.ts";
import type { Device } from "./bridges.ts";
import type { useDrawnConversations } from "./drawn-conversations.ts";
import { OVERVIEW_TAB } from "./quark-page-helpers.ts";
import type { WindowActions } from "./ShownWindow.tsx";
import { runtimeAtom } from "./shell/runtimes.ts";
import type { stageWindows } from "./stage-windows.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import { openWindowsShownAtom, useWindowArea } from "./use-window-area.ts";
import type { WindowsShown } from "./use-window-requests.ts";
import { useWindowRequests } from "./use-window-requests.ts";
import { type SwapArea, useWindowSwap } from "./use-window-swap.ts";
import type { drawnAsks } from "./waiting.ts";
import {
  divided,
  pageOf,
  placed,
  shownIn,
  shownOn,
  swappedWindows,
  type WindowId,
} from "./window-area.ts";
import { windowBands } from "./window-bands.ts";
import type { WindowDivider as Divider } from "./window-layout.ts";
import { useWindowRecording } from "./window-recording.ts";
import { windowView } from "./window-view.ts";

/**
 * The window stage's state: the window area and how it changes
 * (`useWindowArea`), a drag that swaps two tiled windows, agents' window
 * requests answered from the windows as drawn, and the window being
 * recorded. It holds them only: each draw places the windows and tells the
 * swap and the requests what it drew (`placedStage`).
 */
export function useWindowStage(device: Device) {
  /** The window area as this render placed it, for a drag that swaps two windows. */
  const swapArea = useRef<SwapArea | null>(null);
  const { preview: swapPreview, handlers: swapHandlers } = useWindowSwap(swapArea);
  const requests = useWindowRequests(device);
  const windowRecording = useWindowRecording();
  // Matter owns each window's place; the quark's view is drawn at it through defineUi.
  const windows = useWindowArea();
  return { swapArea, swapPreview, swapHandlers, requests, windowRecording, windows };
}

type WindowStage = ReturnType<typeof useWindowStage>;

/** The frame's actions (`WindowActions`), from the window area, the person's opens and the asks. */
export function useWindowActions({
  stage: {
    requests,
    swapHandlers,
    windows: {
      change: changeArea,
      raise: raiseWindow,
      minimize: minimizeWindow,
      toggleFocus,
      close: closeWindow,
      navigate: navigateWindow,
    },
  },
  opens: { focusFront, showQuark, openThere },
  asks,
}: {
  stage: WindowStage;
  opens: ReturnType<typeof usePersonOpens>;
  asks: ReturnType<typeof drawnAsks>;
}): WindowActions {
  const openThereNow = useRef(openThere);
  openThereNow.current = openThere;
  const showOpenWindows = useAtomSet(openWindowsShownAtom);
  // What every window's frame does, the same for the page's life.
  return useMemo<WindowActions>(
    () => ({
      change: changeArea,
      raise: raiseWindow,
      // Entering a window raises it, except while Matter returns focus or
      // keeps the restored front against another window's startup focus.
      focusEntered: (id) => {
        if (!requests.givingFocusBack.current && !requests.keepRestoredFocus(id)) raiseWindow(id);
      },
      minimize: (id) => {
        minimizeWindow(id);
        focusFront();
      },
      toggleFocus,
      close: (id) => {
        closeWindow(id);
        focusFront();
      },
      navigate: navigateWindow,
      about: (quark) => showQuark(quark, OVERVIEW_TAB),
      openWindows: () => showOpenWindows(true),
      // Matter's conversation is another one on each computer: nothing of
      // this one, its unsent words included, goes along.
      showOn: (id, computer) => changeArea((current) => shownOn(current, id, computer)),
      openThere: (quark, computer) => openThereNow.current(quark, computer),
      swap: swapHandlers,
      showAsks: asks.show,
    }),
    [
      changeArea,
      raiseWindow,
      requests.givingFocusBack,
      requests.keepRestoredFocus,
      minimizeWindow,
      focusFront,
      toggleFocus,
      closeWindow,
      navigateWindow,
      showQuark,
      showOpenWindows,
      swapHandlers,
      asks.show,
    ],
  );
}

/**
 * The windows as this draw places them (`windowView`), told to the swap
 * drag (`swapArea`) and to agents' requests (`requests.shown`) as drawn,
 * with what the stage draws of them: their bands, the swap's target, the
 * dividers' ratios and the window in front.
 */
export function placedStage({
  stage: {
    swapArea,
    swapPreview,
    requests,
    windowRecording,
    windows: {
      area,
      windowed,
      change: changeArea,
      layout,
      open,
      minimized,
      setFlash,
      raise: raiseWindow,
      close: closeWindow,
      openQuarkWindow,
    },
  },
  registry,
  viewport,
  compact,
  row,
  workspaceShows,
  buttonsFirst,
  appearance,
  names: { dimensions, describe, title, computerOfWindow },
  drawsIn,
  pour,
  pourHome,
}: {
  stage: WindowStage;
  registry: AtomRegistry.AtomRegistry;
  viewport: Parameters<typeof windowView>[0]["viewport"];
  compact: boolean;
  /** The title row as it stands before the windows are placed (`titleRow.bare`). */
  row: Parameters<typeof windowView>[0]["row"];
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  /** Each window's own buttons lead its header, off a Mac (`WindowFrame`). */
  buttonsFirst: boolean;
  appearance: Appearance;
  names: ReturnType<typeof stageWindows>;
  /** Whether a window draws a quark's conversation now (`useDrawnConversations`). */
  drawsIn: ReturnType<typeof useDrawnConversations>["drawsIn"];
  pour: WindowsShown["pour"];
  pourHome: WindowsShown["pourHome"];
}) {
  const { active, zoomed } = area;
  const {
    placement,
    visible,
    tiled,
    zoomedId,
    frames,
    windows: agentWindows,
    titleRow: rowFit,
    mini,
  } = windowView({
    area,
    open,
    minimized,
    layout,
    viewport,
    compact,
    row,
    workspaceShows,
    buttonsFirst,
    sizeOf: dimensions,
    describe,
  });
  swapArea.current = {
    placement,
    enabled: layout !== "floating" && zoomedId === null && Object.keys(placement.tiles).length > 1,
    swap: (a, b) => {
      const [from, to] = [open.find((id) => id === a), open.find((id) => id === b)];
      if (!from || !to) return;
      changeArea((current) => swappedWindows(current, from, to, shownIn(current, windowed)));
    },
  };
  const swapping = swapArea.current.enabled ? swapPreview : null;
  const swapTarget = open.find((id) => id === swapping?.target);
  const updateRatio = (split: Divider["split"], value: number, fixed?: Divider["fixed"]) =>
    changeArea((current) =>
      divided(current, { [split]: value, ...(fixed ? { [fixed.split]: fixed.ratio } : {}) }),
    );
  /** Takes a window where an agent asked, the way this layout reads the name. */
  const place = (id: WindowId, where: Placement | undefined) => {
    if (where)
      changeArea((current) =>
        placed(current, id, where, {
          bounds: placement.bounds,
          shown: shownIn(current, windowed),
        }),
      );
  };
  requests.shown.current = {
    windows: agentWindows,
    open,
    visible,
    layout,
    workspaceShows,
    title,
    close: closeWindow,
    openQuarkWindow,
    place,
    flash: setFlash,
    raise: raiseWindow,
    recording: windowRecording,
    pour,
    pourHome,
    phaseOf: (installation) => registry.get(runtimeAtom(installation))?.phase,
    quarkOn: (quark, computer) =>
      windowed.quarks.find((each) => each.manifest.id === quark && each.computer === computer),
  };
  const stacked = windowBands(frames, active, mini);
  // Nothing of the stage shows: compact, home or the window in front lies
  // over all of it, and its glass is solid.
  const stageCovered =
    compact &&
    appearance.glass.density >= 1 &&
    ((workspaceShows && area.home) || frames.some((frame) => frame.onScreen));
  // The window drawn on top of those on screen, which Back and home's marked row mean.
  const drawnFront =
    stacked
      .filter((frame) => frame.onScreen)
      .reduce<(typeof stacked)[number] | undefined>(
        (top, frame) => (top && top.band > frame.band ? top : frame),
        undefined,
      )?.id ?? null;
  /** Whether a window in sight shows the conversation on its computer (Matter's,
   * or a quark's window drawing that very one, in the hand on the page it
   * shows): the waiting dialog's `shows`. */
  const showsConversation = (conversation: ShownConversation, computer: string) =>
    frames.some(
      (frame) =>
        frame.inSight &&
        computerOfWindow(frame.id) === computer &&
        (conversation.kind === "matter"
          ? frame.id === "conversation"
          : drawsIn(frame.id, conversation, pageOf(area, frame.id))),
    );
  return {
    active,
    zoomed,
    placement,
    visible,
    tiled,
    zoomedId,
    frames,
    rowFit,
    mini,
    swapping,
    swapTarget,
    updateRatio,
    stacked,
    stageCovered,
    drawnFront,
    showsConversation,
  };
}
