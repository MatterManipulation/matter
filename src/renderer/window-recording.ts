import { useMemo, useRef, useState } from "react";
import type { WindowAnswer, WindowRect } from "../sdk/windows.ts";
import { windowRect } from "./WindowFrame.tsx";
import type { WindowId } from "./window-area.ts";

/** How far a window's edge moves before its recording hears it, in CSS pixels. */
const MOVED_PX = 0.5;

/** What a recorded window's rectangle `now` says against the one its
 * recording had, `last`: nothing while it stays, where it moved, or that it
 * is seen no more (minimized, behind another window's tab, under the first
 * open, closed). */
export function areaChange(
  last: WindowRect,
  now: WindowRect | undefined,
): WindowRect | "hidden" | undefined {
  if (!now || now.width <= 0 || now.height <= 0) return "hidden";
  const moved = (["x", "y", "width", "height"] as const).some(
    (side) => Math.abs(now[side] - last[side]) > MOVED_PX,
  );
  return moved ? now : undefined;
}

/** The window an agent records, as the page shows it, and what the server
 * asks of it (`mark`, `area`, `unmark`). */
export interface WindowRecordingShown {
  /** The recorded window, which says so in its frame; none while nothing records. */
  readonly recorded: WindowId | null;
  readonly mark: (id: WindowId) => void;
  readonly unmark: () => void;
  /** The person's Stop: the next answer of `follow` says so. */
  readonly stop: () => void;
  /** Answers once the window is elsewhere than `last`, is seen no more, or
   * is stopped or unmarked. It reads the window's frame each animation
   * frame while it waits: only while a window records, and never while the
   * page is hidden, when nothing moves. */
  readonly follow: (id: WindowId, last: WindowRect) => Promise<WindowAnswer<"area">>;
}

export function useWindowRecording(): WindowRecordingShown {
  const [recorded, setRecorded] = useState<WindowId | null>(null);
  /** Read in each frame of a follow, which outlives the render it began in. */
  const now = useRef<{ id: WindowId; stopped: boolean } | null>(null);
  const handle = useMemo(
    () => ({
      mark: (id: WindowId) => {
        now.current = { id, stopped: false };
        setRecorded(id);
      },
      unmark: () => {
        now.current = null;
        setRecorded(null);
      },
      stop: () => {
        if (now.current) now.current = { ...now.current, stopped: true };
      },
      follow: (id: WindowId, last: WindowRect) =>
        new Promise<WindowAnswer<"area">>((answer) => {
          const look = () => {
            const shown = now.current;
            if (shown?.id !== id || shown.stopped) return answer({ ok: true, ended: "stopped" });
            const change = areaChange(last, windowRect(id));
            if (change === "hidden") return answer({ ok: true, ended: "hidden" });
            if (change) return answer({ ok: true, rect: change });
            requestAnimationFrame(look);
          };
          look();
        }),
    }),
    [],
  );
  return { recorded, ...handle };
}
