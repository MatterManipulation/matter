import type { BackgroundProps } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import { type CSSProperties, useEffect, useMemo, useRef } from "react";
import {
  createPlanet,
  createSky,
  PLANET_CANVAS,
  paintQuasar,
  QUASAR,
  QUASAR_CENTER,
} from "./sky-art.ts";
import { SMALL_PIXEL, smallStage } from "./small-stage.ts";

/** CSS pixels per art pixel. */
const PIXEL = 5;

/** The stage's pixel sky, a spinning quasar and a planet in the foreground,
 * all painted once per theme. The sky is sized to the screen, so resizing the
 * window only crops it until the stage is small. The window's clock then steps the quasar a frame, turns
 * the planet a map column and recolors any glimmering stars each tick, so the
 * sky behind glass changes on that one clock. */
export function Sky({ palette, viewport, still, clock }: BackgroundProps) {
  const skyCanvas = useRef<HTMLCanvasElement>(null);
  const planetCanvas = useRef<HTMLCanvasElement>(null);
  const quasar = useRef<HTMLDivElement>(null);
  const small = smallStage(viewport);
  const pixel = small ? SMALL_PIXEL : PIXEL;
  const width = Math.ceil(Math.max(window.screen.width, viewport.width) / pixel);
  const height = Math.ceil(Math.max(window.screen.height, viewport.height) / pixel);
  const sky = useMemo(() => createSky(palette, width, height), [palette, width, height]);
  const planet = useMemo(() => createPlanet(palette, small), [palette, small]);
  const strip = useMemo(() => {
    const canvas = document.createElement("canvas");
    pixelArt.paint(canvas, paintQuasar(palette, small));
    return canvas.toDataURL();
  }, [palette, small]);
  useEffect(() => {
    if (skyCanvas.current) pixelArt.paint(skyCanvas.current, sky.pixels);
  }, [sky]);
  useEffect(() => {
    const skyContext = skyCanvas.current?.getContext("2d");
    const planetContext = planetCanvas.current?.getContext("2d");
    if (!skyContext || !planetContext) return;
    const { pixels } = planet;
    planetContext.canvas.width = pixels.width;
    planetContext.canvas.height = pixels.height;
    const image = new ImageData(pixels.data, pixels.width, pixels.height);
    let shown = Number.NaN;
    const step = QUASAR.width * pixel;
    const tick = (now: number) => {
      if (now === shown) return;
      shown = now;
      if (quasar.current)
        quasar.current.style.backgroundPositionX = `${-(now % QUASAR.frames) * step}px`;
      planet.draw(now);
      planetContext.putImageData(image, 0, 0);
      if (still) return;
      for (const { x, y, color } of sky.glimmer(now)) {
        skyContext.fillStyle = `rgb(${color.join(" ")})`;
        skyContext.fillRect(x, y, 1, 1);
      }
    };
    tick(clock.now());
    if (still) return;
    return clock.subscribe(tick);
  }, [sky, planet, pixel, still, clock]);
  const frame = QUASAR.width * pixel;
  return (
    <div className="backgrounds-stage" aria-hidden="true">
      <canvas
        ref={skyCanvas}
        className="backgrounds-sky"
        style={{ width: width * pixel, height: height * pixel }}
      />
      <div
        ref={quasar}
        className="backgrounds-quasar"
        style={
          {
            right: (QUASAR_CENTER.right - QUASAR.width / 2) * pixel,
            top: (QUASAR_CENTER.top - QUASAR.height / 2) * pixel,
            width: frame,
            height: QUASAR.height * pixel,
            backgroundImage: `url(${strip})`,
            backgroundSize: `${frame * QUASAR.frames}px 100%`,
          } as CSSProperties
        }
      />
      <canvas
        ref={planetCanvas}
        className="backgrounds-planet"
        style={{ width: PLANET_CANVAS.width * pixel, height: PLANET_CANVAS.height * pixel }}
      />
    </div>
  );
}
