import { useAtomValue } from "@effect/atom-react/Hooks";
import { onKeyboardGone } from "@matter/ui/host";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Device } from "./bridges.ts";
import { closesKeyboardByTap, followKeyboard, leaveField } from "./keyboard.ts";
import { usePours } from "./Pour.tsx";
import { heardWaitingAtom } from "./shell/facts.ts";
import { handOf, useAskTouch } from "./touch.ts";
import { useCoarse } from "./use-media.ts";
import { useTitleRow } from "./use-title-row.ts";
import { fullHeight, isCompact } from "./window-layout.ts";

/** In the hand, a field lets the focus go as the keyboard is dismissed: the
 * mark, which stepped aside for it, is back, and the next tap there brings the
 * keyboard again. A tap beside the field dismisses it, and the bar goes with it. */
function useKeyboardGoes(inHand: boolean) {
  useEffect(() => {
    if (!inHand) return;
    return onKeyboardGone(leaveField);
  }, [inHand]);
  useEffect(() => (inHand ? closesKeyboardByTap() : undefined), [inHand]);
  useEffect(() => (inHand ? followKeyboard() : undefined), [inHand]);
}

/**
 * The frame the page draws in: the viewport (its full height kept as a
 * keyboard covers part of it), whether it is touched and compact, and so in
 * the hand (`inHand`), what answers a touch (`hand`), the title row with the
 * mark in it, and what pours into the mark.
 */
export function useFrame({
  device,
  workspaceShows,
  markSize,
}: {
  device: Device;
  /** Whether the first open is over and the windows show: the mark sits in the row then. */
  workspaceShows: boolean;
  /** The mark's width in the row, as Settings says (`MARK_SIZE`). */
  markSize: number;
}) {
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    full: window.innerHeight,
  }));

  useEffect(() => {
    const resize = () => {
      const page = { width: window.innerWidth, height: window.innerHeight };
      setViewport((was) => {
        const full = fullHeight(was, page);
        // In the hand the page's own styles give a window its height, as a keyboard comes
        // and goes: nothing is drawn for it.
        const inHand = document.documentElement.hasAttribute("data-hand");
        if (inHand && page.width === was.width && full === was.full) return was;
        return { ...page, full };
      });
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const coarse = useCoarse();
  // The device's touch and share, for the shared parts: under a finger only.
  const hand = useMemo(() => handOf(device, coarse), [device, coarse]);
  // A card that waits for the person, arriving while Matter is in front, answers in the hand.
  useAskTouch(useAtomValue(heardWaitingAtom), hand);
  const compact = isCompact({ width: viewport.width, height: viewport.full }, coarse);
  // The one place that says so; on <html> too, for what is drawn outside the page's root.
  const inHand = compact && coarse;
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-hand", inHand);
    return () => document.documentElement.removeAttribute("data-hand");
  }, [inHand]);
  useKeyboardGoes(inHand);
  const titleRow = useTitleRow({
    width: viewport.width,
    height: viewport.height,
    bridge: device,
    inRow: workspaceShows,
    size: markSize,
    compact,
    inHand,
  });
  const { pours, pour, pourHome, done: poured } = usePours(titleRow.middle, !inHand);
  return { viewport, coarse, hand, compact, inHand, titleRow, pours, pour, pourHome, poured };
}
