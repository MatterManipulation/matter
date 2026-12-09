import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { paintSprites } from "./mark-painter.ts";
import { usePixelRatio } from "./Nucleus.tsx";
import type { StreamInks } from "./nucleus-streams.ts";
import {
  leaning,
  type Mote,
  moteAt,
  motesFor,
  motesHome,
  POUR_SECONDS,
  WINDOW_ARRIVAL,
} from "./pour.ts";
import { useStill } from "./use-media.ts";
import { animateWindow, windowFrame } from "./WindowFrame.tsx";

/** One window being poured into: its motes, and when the pour began
 * (seconds, `performance.now()`). */
interface Pouring {
  id: number;
  motes: readonly Mote[];
  start: number;
}

const seconds = () => performance.now() / 1000;

/** The pours under way, and `pour`, which pours from the galaxy into a window
 * once its frame is in the page, and has the window form as the pour lands,
 * from the same frame; it settles once the window has formed, at once when
 * nothing pours: under reduced motion, while Matter's window is hidden, or
 * with the window not drawn. */
export function usePours(mark: { x: number; y: number }) {
  const { x, y } = mark;
  const into = useRef<{ id: string; formed(): void }[]>([]);
  const [askedCount, setAskedCount] = useState(0);
  const count = useRef(0);
  const [pours, setPours] = useState<readonly Pouring[]>([]);
  const still = useStill();
  const flushPours = useEffectEvent(() => {
    const asked = into.current.splice(0);
    if (asked.length === 0) return;
    if (still || document.visibilityState !== "visible") {
      for (const { formed } of asked) formed();
      return;
    }
    const from = { x, y };
    const fresh = asked.flatMap(({ id, formed }) => {
      const frame = windowFrame(id);
      // None where the page can't animate an element, as in a test's document.
      const forming =
        typeof frame?.animate === "function"
          ? animateWindow(frame, WINDOW_ARRIVAL.keyframes, {
              duration: WINDOW_ARRIVAL.ms,
              // Faint from the frame it is asked, before the animation's first.
              fill: "backwards",
              id: WINDOW_ARRIVAL.id,
            })
          : undefined;
      // Formed as it ends, is finished for a capture, or is cancelled.
      if (forming) forming.finished.then(formed, formed);
      else formed();
      if (!frame) return [];
      const { x, y, width, height } = frame.getBoundingClientRect();
      count.current += 1;
      const seed = count.current;
      return [
        { id: seed, motes: motesFor({ x, y, width, height }, from, seed), start: pourStart() },
      ];
    });
    if (fresh.length > 0) setPours((current) => [...current, ...fresh]);
  });
  useEffect(() => {
    if (askedCount === 0) return;
    flushPours();
  }, [askedCount]);
  const pour = useCallback(
    (id: string) =>
      new Promise<void>((formed) => {
        into.current.push({ id, formed });
        setAskedCount((n) => n + 1);
      }),
    [],
  );
  /** A window an agent closes goes home into the galaxy: read before it leaves the page. */
  const pourHome = useCallback(
    (id: string) => {
      const frame = windowFrame(id);
      if (!frame || still || document.visibilityState !== "visible") return;
      const rect = frame.getBoundingClientRect();
      const to = { x, y };
      count.current += 1;
      const seed = count.current;
      setPours((current) => [
        ...current,
        { id: seed, motes: motesHome(rect, to, seed), start: pourStart() },
      ]);
    },
    [still, x, y],
  );
  const done = useCallback(
    (id: number) => setPours((current) => current.filter((each) => each.id !== id)),
    [],
  );
  return { pours, pour, pourHome, done };
}

/** Matter pouring from the galaxy into the windows an agent opens, and back
 * into it from those an agent closes, over the windows and under the galaxy;
 * the motes lean from the pointer. It is there only while motes fly: each pour says it is done
 * once its last mote has faded. */
export function Pour({
  pours,
  inks,
  onDone,
}: {
  pours: readonly Pouring[];
  inks: StreamInks;
  onDone(id: number): void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ratio = usePixelRatio();
  const sprites = useMemo(() => paintSprites(inks), [inks]);
  const done = useEffectEvent(onDone);
  useEffect(() => {
    const target = canvas.current;
    const context = target?.getContext("2d");
    const sprite = sprites?.accent[3];
    if (!target || !context || !sprite) return;
    const ended = new Set<number>();
    let pointer: { x: number; y: number } | null = null;
    const moved = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointermove", moved, { passive: true });
    let frame = 0;
    const draw = () => {
      const width = Math.round(window.innerWidth * ratio);
      const height = Math.round(window.innerHeight * ratio);
      if (target.width !== width || target.height !== height) {
        target.width = width;
        target.height = height;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, window.innerWidth, window.innerHeight);
      context.globalCompositeOperation = inks.light ? "multiply" : "lighter";
      const now = seconds();
      for (const pour of pours) {
        const age = now - pour.start;
        if (age >= POUR_SECONDS) {
          if (!ended.has(pour.id)) {
            ended.add(pour.id);
            done(pour.id);
          }
          continue;
        }
        for (const mote of pour.motes) {
          const at = moteAt(mote, age);
          if (!at) continue;
          const { x, y } = leaning(at, pointer);
          context.globalAlpha = at.alpha;
          context.drawImage(sprite, x - at.size, y - at.size, at.size * 2, at.size * 2);
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", moved);
    };
  }, [pours, sprites, inks, ratio]);
  return <canvas ref={canvas} className="matter-pour" />;
}

const pourStart = seconds;
