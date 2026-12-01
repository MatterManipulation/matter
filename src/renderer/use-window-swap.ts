import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WindowId } from "./window-area.ts";
import { type Direction, paneAt, paneToward, type WindowPlacement } from "./window-layout.ts";

/** How far the pointer moves before a press on a title becomes a drag. */
const DRAG_FROM_PX = 6;

const ARROWS: Partial<Record<string, Direction>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

/** Where a dragged window would go, as the window area shows it. */
interface SwapPreview {
  id: WindowId;
  target: WindowId | null;
  x: number;
  y: number;
}

/** The window area as the latest render placed it, which a gesture reads
 * when it happens. */
export interface SwapArea {
  placement: WindowPlacement<WindowId>;
  /** Tiled, with more than one pane, none zoomed. */
  enabled: boolean;
  swap(a: WindowId, b: WindowId): void;
}

/**
 * Moving tiled windows: drag a window's title onto another
 * pane and the two trade places; Option and an arrow trades with the nearest
 * pane that way. Escape, or letting go over no other pane, changes nothing.
 * Off while one window fills the area.
 */
/** What a window's title does to trade places with another pane. */
export type SwapHandlers = ReturnType<typeof useWindowSwap>["handlers"];

export function useWindowSwap(area: RefObject<SwapArea | null>) {
  const drag = useRef<{
    id: WindowId;
    pointer: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const [preview, setPreview] = useState<SwapPreview | null>(null);
  const cancel = useCallback(() => {
    drag.current = null;
    setPreview(null);
  }, []);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      cancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cancel]);
  const handlers = useMemo(
    () => ({
      start(id: WindowId, event: PointerEvent<HTMLElement>) {
        if (!area.current?.enabled || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id,
          pointer: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          moved: false,
        };
      },
      move(event: PointerEvent<HTMLElement>) {
        const current = drag.current;
        const now = area.current;
        if (!current || !now || current.pointer !== event.pointerId) return;
        if (!now.enabled) return cancel();
        if (
          !current.moved &&
          Math.hypot(event.clientX - current.x, event.clientY - current.y) < DRAG_FROM_PX
        )
          return;
        current.moved = true;
        setPreview({
          id: current.id,
          target: paneAt(now.placement, event.clientX, event.clientY, current.id),
          x: event.clientX,
          y: event.clientY,
        });
      },
      /** Lets go: the windows trade places over another pane. The click that
       * follows only brings forward the window that was dragged. */
      finish(event: PointerEvent<HTMLElement>) {
        const current = drag.current;
        const now = area.current;
        cancel();
        if (!current?.moved || !now?.enabled) return;
        const target = paneAt(now.placement, event.clientX, event.clientY, current.id);
        if (target) now.swap(current.id, target);
      },
      cancel,
      keyDown(id: WindowId, event: KeyboardEvent<HTMLElement>) {
        const direction = ARROWS[event.key];
        const now = area.current;
        if (!now?.enabled || !event.altKey || !direction) return;
        event.preventDefault();
        const target = paneToward(now.placement, id, direction);
        if (target) now.swap(id, target);
      },
    }),
    [area, cancel],
  );
  return { preview, handlers };
}
