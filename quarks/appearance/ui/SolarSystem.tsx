import type { BackgroundProps } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import { useEffect, useMemo, useRef } from "react";
import { SMALL_PIXEL, smallStage } from "./small-stage.ts";
import { createOrrery, PIXEL, paintSun } from "./solar-art.ts";
import { createStarfield } from "./starfield.ts";

const SEED = 0x5eed;
/** When Matter's window started: the planets start from the real day then. */
const STARTED = Date.now();

/** The Sun and the planets where they really were when Matter started, then a year an hour, over a star
 * field, and the date they stand in. The stars are sized to the screen, so
 * resizing the window only crops them until the stage is small; the orrery fits the window. Each tick
 * of the window's clock repaints only what changed: the Sun's frame, any
 * planet that moved a pixel, the date as it turns, and glimmering stars. */
export function SolarSystem({ palette, viewport, titleRow, still, clock }: BackgroundProps) {
  const starCanvas = useRef<HTMLCanvasElement>(null);
  const orreryCanvas = useRef<HTMLCanvasElement>(null);
  const small = smallStage(viewport);
  const pixel = small ? SMALL_PIXEL : PIXEL;
  // No room for the date: a phone's title row is its window's head.
  const titleRowEnd = small ? 0 : titleRow.right;
  const width = Math.ceil(viewport.width / pixel);
  const height = Math.ceil(viewport.height / pixel);
  // Both canvases centered on the stage, on one grid of art pixels.
  const left = Math.floor((viewport.width - width * pixel) / 2);
  const top = Math.floor((viewport.height - height * pixel) / 2);
  const skyWidth = Math.max(width, Math.ceil(window.screen.width / pixel));
  const skyHeight = Math.max(height, Math.ceil(window.screen.height / pixel));
  const stars = useMemo(
    () =>
      createStarfield(palette, skyWidth, skyHeight, {
        seed: SEED,
        band: { x: skyWidth / 2, y: skyHeight / 2, normal: [0.5, 0.866], core: -skyWidth * 0.28 },
        andromeda: { x: skyWidth * 0.2, y: skyHeight * 0.22, angle: -0.6 },
      }),
    [palette, skyWidth, skyHeight],
  );
  const sun = useMemo(() => paintSun(palette, small), [palette, small]);
  const orrery = useMemo(
    () =>
      createOrrery({
        palette,
        sun,
        width,
        height,
        now: Date.now(),
        started: STARTED,
        titleRowEnd,
        tickMs: clock.ms,
        small,
      }),
    [palette, sun, width, height, titleRowEnd, clock.ms, small],
  );
  useEffect(() => {
    if (starCanvas.current) pixelArt.paint(starCanvas.current, stars.pixels);
  }, [stars]);
  useEffect(() => {
    const starContext = starCanvas.current?.getContext("2d");
    const context = orreryCanvas.current?.getContext("2d");
    if (!starContext || !context) return;
    const { pixels } = orrery;
    context.canvas.width = pixels.width;
    context.canvas.height = pixels.height;
    const image = new ImageData(pixels.data, pixels.width, pixels.height);
    let shown = Number.NaN;
    const tick = (now: number) => {
      if (now === shown) return;
      const changed = orrery.draw(now);
      // Sizing the canvas cleared it, so the first frame puts it whole.
      if (Number.isNaN(shown)) context.putImageData(image, 0, 0);
      else
        for (const { x, y, width, height } of changed)
          context.putImageData(image, 0, 0, x, y, width, height);
      shown = now;
      if (still) return;
      for (const { x, y, color } of stars.glimmer(now)) {
        starContext.fillStyle = `rgb(${color.join(" ")})`;
        starContext.fillRect(x, y, 1, 1);
      }
    };
    tick(clock.now());
    if (still) return;
    return clock.subscribe(tick);
  }, [stars, orrery, still, clock]);
  return (
    <div className="backgrounds-stage" aria-hidden="true">
      <canvas
        ref={starCanvas}
        style={{
          left: left + Math.floor((width - skyWidth) / 2) * pixel,
          top: top + Math.floor((height - skyHeight) / 2) * pixel,
          width: skyWidth * pixel,
          height: skyHeight * pixel,
        }}
      />
      <canvas
        ref={orreryCanvas}
        style={{ left, top, width: width * pixel, height: height * pixel }}
      />
    </div>
  );
}
