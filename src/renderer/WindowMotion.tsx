import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { WindowRect } from "../sdk/windows.ts";
import { motionMs, motionStill, motionToken } from "./motion.ts";
import { useStill } from "./use-media.ts";
import { animateWindow, windowFrame } from "./WindowFrame.tsx";
import type { WindowId } from "./window-area.ts";

/** How long a window takes to go to the tray or come back from it. */
const duration = () => motionMs("--matter-motion-move", 220);
/** Windows that go or come back together leave one just after another. */
const STAGGER_MS = 28;

type Box = Pick<WindowRect, "x" | "y" | "width" | "height">;

/** The transform that puts `a` where `b` is, scaled from `a`'s top-left corner. */
const toward = (a: Box, b: Box) =>
  `translate(${b.x - a.x}px, ${b.y - a.y}px) scale(${b.width / a.width}, ${b.height / a.height})`;

const boxOf = (element: Element): Box => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
};

const chipOf = (id: WindowId) => document.querySelector(`[data-window-chip="${CSS.escape(id)}"]`);
const chipsOf = (ids: readonly WindowId[]) =>
  new Map(
    ids.flatMap((id) => {
      const chip = chipOf(id);
      return chip ? [[id, boxOf(chip)] as const] : [];
    }),
  );

/** An outline of a window flies from where it was into its tray chip and is
 * gone: the window itself is hidden already, so nothing waits on the motion. */
function flyToTray(from: Box, to: Box, delay: number): Animation {
  const ghost = document.createElement("div");
  ghost.className = "window-ghost";
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    left: `${from.x}px`,
    top: `${from.y}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
  });
  document.body.append(ghost);
  const motion = ghost.animate(
    [
      { transform: "none", opacity: 1 },
      { transform: toward(from, to), opacity: 0.15 },
    ],
    {
      duration: duration(),
      delay,
      easing: motionToken("--matter-ease-in") || "ease-in",
      fill: "both",
    },
  );
  const gone = () => ghost.remove();
  motion.addEventListener("finish", gone);
  motion.addEventListener("cancel", gone);
  return motion;
}

/** The name of a window's motion back from the tray, which its web pages wait
 * out (`page-placement.ts`). */
export const WINDOW_FLIGHT = "matter-window-flight";

/** A window back from the tray grows out of its chip into its place. */
const flyFromTray = (frame: HTMLElement, from: Box, to: Box, delay: number): Animation =>
  animateWindow(
    frame,
    [
      { transformOrigin: "0 0", transform: toward(to, from), opacity: 0.15 },
      { transformOrigin: "0 0", transform: "none", opacity: 1 },
    ],
    {
      id: WINDOW_FLIGHT,
      duration: duration(),
      delay,
      easing: motionToken("--matter-ease-out") || "ease-out",
      fill: "backwards",
    },
  );

/**
 * Windows going to the tray and coming back from it, drawn as they go: each
 * flies into its chip, or out of it into its place. It reads where windows
 * are from the area as drawn, and where chips are when a window goes or
 * comes back and when Matter's window is resized, so it costs nothing while
 * nothing moves. A window's motion ends when another starts for it, and all
 * of them when motion stops being wanted.
 */
export function WindowMotion({
  frames,
  minimized,
}: {
  /** Every open window as drawn now, with where it is. */
  frames: readonly { id: WindowId; rect: Box; onScreen: boolean }[];
  minimized: readonly WindowId[];
}) {
  /** Where each window shown was, as last drawn. */
  const shown = useRef(new Map<WindowId, Box>());
  /** Where each chip is, as last measured. */
  const chips = useRef(new Map<WindowId, Box>());
  /** The windows in the tray, as last drawn; none before the first draw. */
  const before = useRef<readonly WindowId[] | null>(null);
  /** Each window's motion under way. */
  const motions = useRef(new Map<WindowId, Animation>());
  /** Hears a chip change size, as a title or the font can make it, which
   * moves the chips after it: they are measured again. */
  const watching = useRef<ResizeObserver | undefined>(undefined);

  const still = useStill();
  useEffect(() => {
    if (!still) return;
    for (const motion of [...motions.current.values()]) motion.cancel();
    motions.current.clear();
  }, [still]);

  useEffect(() => {
    const running = motions.current;
    const stopAll = () => {
      for (const motion of [...running.values()]) motion.cancel();
      running.clear();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") stopAll();
    };
    const resized = () => {
      chips.current = chipsOf(before.current ?? []);
    };
    if (typeof ResizeObserver === "function") {
      const watch = new ResizeObserver(resized);
      watching.current = watch;
      // The chips drawn before it was made.
      for (const id of before.current ?? []) {
        const chip = chipOf(id);
        if (chip) watch.observe(chip);
      }
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("resize", resized);
      watching.current?.disconnect();
      stopAll();
    };
  }, []);

  const layoutKey = `${minimized.join("\0")}|${frames
    .map((frame) =>
      frame.onScreen
        ? `${frame.id}:${frame.rect.x},${frame.rect.y},${frame.rect.width},${frame.rect.height}`
        : frame.id,
    )
    .join("\0")}`;

  const syncLayout = useEffectEvent(() => {
    const was = before.current;
    before.current = minimized;
    const changed =
      was !== null &&
      (was.length !== minimized.length || was.some((id, at) => id !== minimized[at]));
    const open = new Set(frames.map((frame) => frame.id));
    // A window closed while it flies: its motion goes with it.
    for (const [id, motion] of motions.current)
      if (!open.has(id)) {
        motion.cancel();
        motions.current.delete(id);
      }
    if (was === null || changed) {
      const went = was ? minimized.filter((id) => !was.includes(id) && open.has(id)) : [];
      const back = was ? was.filter((id) => !minimized.includes(id) && open.has(id)) : [];
      // A window's earlier motion ends first, so its frame is measured where it is.
      for (const id of [...went, ...back]) {
        motions.current.get(id)?.cancel();
        motions.current.delete(id);
      }
      const moving = !motionStill();
      // Every measure, then every motion: one layout, however many windows move.
      const to = moving ? chipsOf(went) : new Map<WindowId, Box>();
      const returning = moving
        ? back.flatMap((id) => {
            const frame = windowFrame(id);
            const from = chips.current.get(id);
            if (!frame || !from) return [];
            const box = boxOf(frame);
            return box.width && box.height ? [{ id, frame, from, to: box }] : [];
          })
        : [];
      chips.current = chipsOf(minimized);
      const watch = watching.current;
      if (watch) {
        watch.disconnect();
        for (const id of minimized) {
          const chip = chipOf(id);
          if (chip) watch.observe(chip);
        }
      }
      const start = (id: WindowId, motion: Animation) => {
        motions.current.set(id, motion);
        const done = () => {
          if (motions.current.get(id) === motion) motions.current.delete(id);
        };
        motion.addEventListener("finish", done);
        motion.addEventListener("cancel", done);
      };
      went.forEach((id, index) => {
        const from = shown.current.get(id);
        const chip = to.get(id);
        if (from && chip) start(id, flyToTray(from, chip, index * STAGGER_MS));
      });
      returning.forEach(({ id, frame, from, to: box }, index) => {
        start(id, flyFromTray(frame, from, box, index * STAGGER_MS));
      });
    }
    shown.current = new Map(
      frames.flatMap((frame) => (frame.onScreen ? [[frame.id, frame.rect] as const] : [])),
    );
  });

  useLayoutEffect(() => {
    void layoutKey;
    syncLayout();
  }, [layoutKey]);
  return null;
}
