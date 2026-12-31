import { useEffect, useState } from "react";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { handMark, rowMark, shownMarkWidth, stageMark } from "./mark-place.ts";
import { rowEnds, rowMarkLeft, type TitleRowFit, titleRowRoom } from "./title-row.ts";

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

/** Native geometry is read before layout; `withFit` takes that layout's one
 * answer, which keeps the headers clear of the mark. */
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
  return {
    middle,
    bare: inHand ? { start: 0, end: width } : rowEnds(room, inTheRow.end, width),
    withFit: (fit: TitleRowFit) => ({ room, mark, ends: fit.bare }),
  };
}
