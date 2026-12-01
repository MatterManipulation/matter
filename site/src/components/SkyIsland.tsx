import { useEffect, useState } from "react";
import { currentTick, onTick, TICK_MS } from "../../../src/renderer/clock.ts";
import { useStill } from "../../../src/renderer/use-media.ts";
import type { ThemePalette } from "../../../src/sdk/appearance.ts";
import { Sky } from "../lib/sky.ts";
import { useChoice } from "../lib/use-choice.ts";

/** Matter's animation clock, as the app gives it to a background. */
const CLOCK = { ms: TICK_MS, now: currentTick, subscribe: onTick };

function useViewport() {
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return viewport;
}

/** The sky behind every page, in the visitor's theme. */
export function SkyIsland({
  palettes,
  fallback,
}: {
  palettes: Record<string, ThemePalette>;
  fallback: string;
}) {
  const { theme } = useChoice({ built: false });
  const viewport = useViewport();
  const still = useStill();
  const palette = palettes[theme] ?? palettes[fallback];
  if (!palette) return null;
  return (
    <Sky
      palette={palette}
      viewport={viewport}
      titleRow={{ left: 0, right: viewport.width }}
      compact={false}
      still={still}
      clock={CLOCK}
    />
  );
}
