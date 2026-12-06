---
name: matter-background
description: Use when the person wants a new background for Matter, the art on the stage behind its windows, or wants one changed. Covers how a quark draws one, Matter's house style, and how to find what this person wants. Not for colour themes (matter-theme) or a quark's own windows.
---

# Making a background in Matter's style

A background is a component a quark's UI draws, behind every window.
- `quark.json` names it: `"backgrounds": [{ "name": "drift", "title": "Drift" }]`.
- `ui/index.tsx` draws it: `export default defineUi({ backgrounds: { drift: Drift } })`, with `defineUi` from `@matter/sdk/window` and a component for each name `quark.json` gives.
- It needs no backend and no window. Start from Matter's own, `examples/appearance` in Matter's workshop (`matter_quark_guide` gives its path): copy it to a folder of your own, change `id`, `title` and `description` in `quark.json`, delete its `themes/`, `skills/` and `test/readable.test.ts`, then replace its backgrounds, art, tests and README with yours.
- Install it with `matter_quark_install_folder({folder})`, then apply it with `matter_appearance` (`background: { quark, name }`): the person gets Undo.
- Look at it with `matter_screenshot` (no `id`: all of Matter).

`Drift` gets `BackgroundProps`: `palette` (the theme's colours), `viewport` (the stage in CSS px), `titleRow` (`{ left, right }`, the top row free of the window's buttons), `compact` (Matter's page is one window under one row, as on a phone), `still` (reduced motion) and `clock` (Matter's clock, `{ ms, now(), subscribe(step => …) }`, 8 steps a second, none while hidden or covered). Phones draw it too.

## House style: every background keeps these

- **Pixel art.** Art pixels in a `<canvas>` sized in art pixels, shown 4–5 CSS px each (finer on a small stage, a side under 600 CSS px, where 4–5 crops the art) with `image-rendering: pixelated`. No anti-aliasing, blur, smooth gradients, SVG strokes or CSS effects.
- **Only the theme's colours.** The ground is `palette.darker_background`; every colour is `tint(palette.<key>, share)` with `tint = pixelArt.tinter(palette)`, never a literal. The same art works on a dark and a light theme.
- **Dithered ramps.** Gradients, glows and shading are 4–8 tinted steps chosen with `pixelArt.ramp(steps, value, pixelArt.threshold(x, y))`. The ordered dither is the look.
- **Painted once, little moves on the clock.** Build the pixels in `useMemo` keyed on palette and size, paint with `pixelArt.paint`, and on each step redraw only the rectangles that changed. Subscribe only when not `still`; when `still`, paint one frame.
- **The same every time, and cheap.** `pixelArt.seeded(seed)`, `valueNoise` and `hash(x, y)` for variety; a step costs a few milliseconds (precompute, `pack` pixels into `Uint32Array`; `inkList` and `colored` recolour art per theme with one lookup a pixel).
- **Quiet where the work is.** Windows sit over the middle and Matter's mark at the top: what lies under them stays soft enough for a window's text to read, and nothing bright sits in `titleRow`. On a small stage words lie over all of it, through glass with no blur: every part there lets the theme's text read (`ui/quiet.ts`). Size it to the screen, so resizing only crops it.
- **Honest.** Its README says what is real, what is plausible and what is licence, and credits its sources.

## This person's background

The house style is the frame; the picture is theirs. Find out, before and while you work: its subject, its mood, how busy and how colourful, how it changes over the day, and, when they say "improve it", what to keep. "Improve it" means polish the version they approved, not a new style. Before a costly change of direction, show cheap mock-ups (warps of a render) side by side. Open what you show on their screen (Preview, say): a path in the conversation isn't enough. Remember their taste between sessions.

Defaults that have worked, for them to keep or overrule:
- a real place, process or material in its true shape, seen from one place at its true scale, slow things sped up until they visibly move;
- painted in layers, back to front, each with its own inks, and detail at three scales (the whole across the room, structure at arm's length, sparkle up close);
- if time is its subject, the whole day as the piece: something new over the hours, something moving minute to minute, and nothing vanishing too fast;
- depth in a scene seen from above through layers behind its dark gaps, and structure ranked rather than even.

## Watch for

How pictures fail, and why:
- **Texture at one size reads as a pattern**: same-sized blobs, beads or stripes look like waves or a checkerboard. Mix sizes, and string clumps along the flow they belong to.
- **A hue change draws an edge**: a ramp whose hue turns within a few steps draws a ring; a sharp switch between ramps draws a rim.
- **Colour by region splits the picture into zones**; far-apart hues dithered pixel by pixel give salt-and-pepper. One shared ramp tinted by region, with a halfway ramp where they meet, reads as one picture.
- **An even network reads as a mesh**: a web, lattice or cells drawn evenly look like a honeycomb or fishnet at any size.
- **Lines that keep brightening pile into a wash** where many cross.
- **A dot screen**: dithering between nothing and the lowest ink across a large faint area prints one.
- **Outlines make forms look laid on**; light thins out at a form's edge.
- **Black shadows and loose dark pixels**: shadow is a step or two darker than what it crosses.
- **Sparkle spread like snow**: it bunches into knots.
- **Grey-brown mixes** of everything: each part needs a crisp, hue-pure ink against the ground.
- **One crowded side and one empty** look unfinished.

## Before showing the person

What makes a background good is this loop:
- Look like a critic: take a `matter_screenshot`, crop and zoom into each part, set each beside the same crop of a real reference (one for each stage, if it changes) and of Matter's own, list what's worse, fix it, and repeat until nothing is.
- Keep a copy of every version you show, and set each new one beside the last: a round that fixes one part often loses another.
- Check it under one dark and one light theme, at a small and a large window, and under reduced motion.
- Open a window over its brightest part and look through the glass: its text still reads, and nothing pulls the eye from it.
- Let it run a minute, so no step stutters and memory doesn't grow. If it changes over the day, check the whole story: a contact sheet of frames across it, and a run through each stretch.
- Put pure functions under `test/` (positions, palettes, loops). Never test how it animates.

## Examples

Read them rather than a description of their techniques:
- `examples/appearance/ui/`: Sky (`Sky.tsx`, `sky-art.ts`, `starfield.ts`) for texture, clouds and dust; Solar system (`SolarSystem.tsx`, `solar-art.ts`) for true positions over the day; `test/` for what to test.
- Deep time, where the person has the MatterManipulation marketplace: `ui/galaxy-paint.ts` (layers back to front, ramps whose hue shifts as they brighten, dust and clumps, a share repainted each step), `ui/andromeda-*.ts` (the whole day as one story) and `ui/stage.ts` (a scene composed for a small stage).

The smallest one, a glow rising from a corner:

```tsx
import type { BackgroundProps } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";
import { useEffect, useMemo, useRef } from "react";
const PIXEL = 5;
export function Drift({ palette, viewport, still, clock }: BackgroundProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = Math.ceil(viewport.width / PIXEL), height = Math.ceil(viewport.height / PIXEL);
  const ground = useMemo(() => {
    const tint = pixelArt.tinter(palette);
    const steps = [0, 0.06, 0.12, 0.2].map((share) => tint(palette.blue, share));
    const data = new Uint32Array(width * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        data[y * width + x] = pixelArt.pack(pixelArt.ramp(steps, 1 - Math.hypot(x / width, 1 - y / height), pixelArt.threshold(x, y)));
    return { width, height, data: new Uint8ClampedArray(data.buffer) };
  }, [palette, width, height]);
  useEffect(() => {
    if (canvas.current) pixelArt.paint(canvas.current, ground);
    if (still) return;
    return clock.subscribe((step) => { /* change a few pixels for this step */ });
  }, [ground, still, clock]);
  return <canvas ref={canvas} className="drift" style={{ width: width * PIXEL, height: height * PIXEL }} />;
}
```

Its CSS, in `ui/styles.css` imported by `ui/index.tsx`: `.drift { position: absolute; inset: 0; image-rendering: pixelated; }`.
