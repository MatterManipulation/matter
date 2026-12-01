import type { BackgroundProps } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import { useEffect, useMemo, useRef } from "react";
import { createStarfield } from "./starfield.ts";

/** CSS pixels per art pixel: fine, for stars a long way off. */
const PIXEL = 2;
/** The one scatter of stars, in every theme. */
const SEED = 0x5ba7ce;

/** The dark of space with stars in the distance, and nothing else. It is sized to the screen, so
 * resizing the window only crops it; the window's clock recolors any glimmering stars each tick. */
export function Space({ palette, viewport, still, clock }: BackgroundProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = Math.ceil(Math.max(window.screen.width, viewport.width) / PIXEL);
  const height = Math.ceil(Math.max(window.screen.height, viewport.height) / PIXEL);
  const field = useMemo(
    () => createStarfield(palette, width, height, { seed: SEED, far: true }),
    [palette, width, height],
  );
  useEffect(() => {
    if (canvas.current) pixelArt.paint(canvas.current, field.pixels);
  }, [field]);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context || still) return;
    let shown = Number.NaN;
    const tick = (now: number) => {
      if (now === shown) return;
      shown = now;
      for (const { x, y, color } of field.glimmer(now)) {
        context.fillStyle = `rgb(${color.join(" ")})`;
        context.fillRect(x, y, 1, 1);
      }
    };
    tick(clock.now());
    return clock.subscribe(tick);
  }, [field, still, clock]);
  return (
    <div className="backgrounds-stage" aria-hidden="true">
      <canvas
        ref={canvas}
        className="backgrounds-sky"
        style={{ width: width * PIXEL, height: height * PIXEL }}
      />
    </div>
  );
}
