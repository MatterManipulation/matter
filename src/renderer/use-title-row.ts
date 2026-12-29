import { type CSSProperties, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { handMark, rowMark, shownMarkWidth, stageMark } from "./mark-place.ts";
import {
  ROW_CHIP_SIGN,
  rowEnds,
  rowMarkLeft,
  rowMiddle,
  rowWithChip,
  type TitleRowFit,
  titleRowRoom,
} from "./title-row.ts";

/** What Chromium tells a page whose title bar Electron draws the window's
 * buttons over (`titleBarOverlay`, off a Mac); not in TypeScript's DOM types. */
interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}
declare global {
  interface Navigator {
    readonly windowControlsOverlay?: WindowControlsOverlay;
  }
}

function titleBarArea() {
  const overlay = navigator.windowControlsOverlay;
  if (!overlay?.visible) return null;
  const { x, width } = overlay.getTitlebarAreaRect();
  return { x, width };
}

/** The overlay's title bar area, kept current as its geometry changes (a
 * resize, a zoom); none on a Mac. */
function useTitleBarArea() {
  const [area, setArea] = useState(titleBarArea);
  useEffect(() => {
    const overlay = navigator.windowControlsOverlay;
    if (!overlay) return;
    const update = () => setArea(titleBarArea());
    update();
    overlay.addEventListener("geometrychange", update);
    return () => overlay.removeEventListener("geometrychange", update);
  }, []);
  return area;
}

/** The native room, before layout decides whether headers may use it. */
function useTitleRowRoom(
  width: number,
  bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState">,
) {
  const area = useTitleBarArea();
  const [state, setState] = useState(bridge.windowState);
  useEffect(() => bridge.onWindowState(setState), [bridge]);
  const { fullScreen } = state;
  // The traffic lights are the app's window's: a browser's page has none.
  const mac = bridge.inApp && bridge.platform === "darwin";
  const room = titleRowRoom(
    width,
    // A Mac's window has no edges, and its outer width isn't zoomed.
    mac
      ? { mac: true, zoom: window.outerWidth / window.innerWidth, fullScreen }
      : { mac: false, area },
  );
  return room;
}

/** Native geometry is read before layout; withFit reads that layout's one
 * answer to place the chip and keep the headers clear of it. */
export function useTitleRow({
  width,
  height,
  bridge,
  inRow,
  size,
  compact,
  inHand,
}: {
  width: number;
  height: number;
  bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState">;
  inRow: boolean;
  /** The mark's width in the row, as Settings says (`MARK_SIZE`). */
  size: number;
  /** The page draws one window under one row (`isCompact`). */
  compact: boolean;
  /** The page is in the hand: the mark is in the bar at its foot, and nothing
   * of Matter's takes room in the row. */
  inHand: boolean;
}) {
  const room = useTitleRowRoom(width, bridge);
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  const [occupied, setOccupied] = useState(0);
  // The host sizes to its in-flow chip. Fixed cards contribute no width.
  // Its cap comes from the hypothetical layout, independent of this read,
  // so measuring the chip cannot change whether headers use the row.
  useLayoutEffect(() => {
    if (!beside || !inRow) {
      setOccupied(0);
      return;
    }
    const read = () => setOccupied(beside.getBoundingClientRect().width);
    read();
    if (typeof ResizeObserver === "undefined") return;
    // A new chip must keep controls clear in this frame, before Chromium
    // paints and publishes its native drag regions.
    const observer = new ResizeObserver(() => flushSync(read));
    observer.observe(beside);
    return () => observer.disconnect();
  }, [beside, inRow]);
  const inTheRow = rowMark(
    rowMarkLeft(room, compact),
    shownMarkWidth(size, room, compact),
    compact,
  );
  const onStage = stageMark();
  const inTheHand = handMark(height);
  const settled = inHand ? inTheHand : inTheRow;
  const mark = inRow ? settled : onStage;
  // Where what pours from the mark starts, and what goes home to it lands.
  const middle = inRow ? settled.middle : { x: width / 2, y: onStage.middle };
  // What hangs from the mark is drawn apart from the shell (portals), so it
  // reads where to hang from the page's root.
  const { hang } = mark;
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    if (hang === null) {
      root.removeProperty("--mark-hang-left");
    } else {
      root.setProperty("--mark-hang-left", `${hang}px`);
    }
  }, [hang]);
  return {
    middle,
    bare: inHand ? { start: 0, end: width } : rowEnds(room, inTheRow.end, width),
    withFit: (fit: TitleRowFit) => ({
      room,
      mark,
      ends: inHand ? fit.bare : rowWithChip(fit.bare, occupied),
      beside: {
        ...fit.chip,
        // In the hand it stands over the page, where its sign covers least.
        words: fit.chip.words && !inHand,
        ref: setBeside,
        element: inRow ? beside : null,
        style: {
          ...(inHand
            ? { right: inTheHand.hang, top: inTheHand.drop + ROW_CHIP_SIGN / 2 }
            : { left: fit.bare.start, top: rowMiddle(compact), maxWidth: fit.chip.maxWidth }),
          ...({ "--title-row-chip-min": `${ROW_CHIP_SIGN}px` } as CSSProperties),
        },
      },
    }),
  };
}
