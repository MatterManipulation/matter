import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layFrame } from "../src/renderer/mark-painter.ts";
import {
  advance,
  colorOf,
  createStreams,
  growthFor,
  holeRadius,
  inkFor,
  type MarkState,
  markHit,
  markLayout,
  paintedDot,
  paintedGlow,
  type Shape,
  STAGE_MARK_WIDTH,
  shapeFor,
  streamInks,
  turnTo,
} from "../src/renderer/nucleus-streams.ts";
import { MARK_SIZE, parsePalette, themeVariables } from "../src/sdk/appearance.ts";
import { themeFile } from "./appearance-fixture.ts";

const resting: MarkState = {
  working: false,
  waiting: false,
  notified: false,
  trouble: undefined,
  pointing: false,
  dictation: undefined,
};
const SHAPES: Shape[] = ["galaxy", "blackHole", "pulsar", "star"];
/** Every width the mark is drawn at: the least and most Settings allows in
 * the title row, and on the stage. */
const WIDTHS = [MARK_SIZE.min, MARK_SIZE.max, STAGE_MARK_WIDTH];

const luminance = (rgb: readonly number[]) =>
  0.2126 * (rgb[0] as number) + 0.7152 * (rgb[1] as number) + 0.0722 * (rgb[2] as number);
const theme = (id: string) => parsePalette(readFileSync(themeFile(id), "utf8"));
const status = { warn: "#e0af68", danger: "#f7768e" };
const INKS = streamInks(theme("tokyo-night"), status);

/** Streams showing `shape` formed, turned to it at 0. */
function formed(shape: Shape) {
  const streams = createStreams(0);
  turnTo(streams, { shape, ink: "accent", growth: 1 }, 0);
  return streams;
}

describe("what the mark shows", () => {
  it("shapes what Matter is doing, waiting first, and colours whether it needs the person", () => {
    expect([shapeFor(resting), inkFor(resting)]).toEqual(["galaxy", "accent"]);
    const working = { ...resting, working: true };
    expect([shapeFor(working), inkFor(working)]).toEqual(["blackHole", "accent"]);
    const waiting = { ...working, waiting: true, trouble: "danger" as const };
    expect([shapeFor(waiting), inkFor(waiting)]).toEqual(["pulsar", "warn"]);
    // Trouble that can wait for the menu keeps the shape and tints it.
    const failed = { ...working, trouble: "danger" as const };
    expect([shapeFor(failed), inkFor(failed)]).toEqual(["blackHole", "danger"]);
    // A note not seen yet tints it too, under any trouble.
    const notified = { ...resting, notified: true };
    expect([shapeFor(notified), inkFor(notified)]).toEqual(["galaxy", "warn"]);
    expect(inkFor({ ...notified, trouble: "danger" })).toBe("danger");
    // Dictation turns it into a star over anything else: red while it listens.
    const listening = { ...waiting, dictation: "listening" as const };
    expect([shapeFor(listening), inkFor(listening)]).toEqual(["star", "danger"]);
    const writing = { ...waiting, dictation: "writing" as const };
    expect([shapeFor(writing), inkFor(writing)]).toEqual(["star", "accent"]);
  });

  it("grows only while the pointer is on it or its menu is open", () => {
    expect(growthFor(resting)).toBe(1);
    expect(growthFor({ ...resting, working: true, waiting: true })).toBe(1);
    expect(growthFor({ ...resting, pointing: true })).toBe(1.3);
  });
});

describe("the streams", () => {
  it("are the same particles every start", () => {
    const one = createStreams(0).particles.map(({ s, lane, phase }) => [s, lane, phase]);
    const two = createStreams(0).particles.map(({ s, lane, phase }) => [s, lane, phase]);
    expect(one).toEqual(two);
  });

  it("flow from where they are into a new shape, along the stream, then show it formed", () => {
    const streams = createStreams(0);
    const position = (frame: { dots: readonly { phase: number; x: number; y: number }[] }) =>
      new Map(frame.dots.map((p) => [p.phase, [p.x, p.y] as const]));
    const before = position(advance(streams, 10, false));
    turnTo(streams, { shape: "blackHole", ink: "accent", growth: 1 }, 10);
    // At the turn nothing has moved yet.
    expect(position(advance(streams, 10, false))).toEqual(before);
    /** Which particles show where the black hole has them at 10 + `after`. */
    const arrived = (after: number) => {
      const goal = createStreams(0);
      turnTo(goal, { shape: "blackHole", ink: "accent", growth: 1 }, 0);
      const formed = position(advance(goal, 10 + after, true));
      return [...position(advance(streams, 10 + after, false))].map(([phase, [x, y]]) => {
        const [fx = 0, fy = 0] = formed.get(phase) ?? [];
        return Math.hypot(x - fx, y - fy) < 1e-9;
      });
    };
    // Part-way, the head of the stream has arrived and its tail hasn't.
    const midway = arrived(1.6);
    expect(midway.some(Boolean)).toBe(true);
    expect(midway.every(Boolean)).toBe(false);
    expect(arrived(2).every(Boolean)).toBe(true);
  });

  it("keep each particle's colour when a colour change is overtaken by another", () => {
    const streams = createStreams(0);
    turnTo(streams, { shape: "galaxy", ink: "danger", growth: 1 }, 0);
    const shown = advance(streams, 0.1, false).dots.map((p) => [p.phase, p.ink] as const);
    turnTo(streams, { shape: "galaxy", ink: "warn", growth: 1 }, 0.1);
    const after = new Map(advance(streams, 0.1, false).dots.map((p) => [p.phase, p.ink]));
    for (const [phase, ink] of shown) expect([ink, "warn"]).toContain(after.get(phase));
    expect(new Set(advance(streams, 1.2, false).dots.map((p) => p.ink))).toEqual(new Set(["warn"]));
  });

  it("run a new colour along the stream, and show it at once when still", () => {
    const streams = createStreams(0);
    turnTo(streams, { shape: "galaxy", ink: "danger", growth: 1 }, 0);
    const inks = (t: number, still = false) =>
      new Set(advance(streams, t, still).dots.map((p) => p.ink));
    expect(inks(0.3)).toEqual(new Set(["accent", "danger"]));
    expect(inks(1)).toEqual(new Set(["danger"]));
    turnTo(streams, { shape: "galaxy", ink: "warn", growth: 1 }, 2);
    expect(inks(2, true)).toEqual(new Set(["warn"]));
  });

  it("paint the black hole's disc between what is behind it and what is in front, and only for it", () => {
    const streams = createStreams(0);
    expect(advance(streams, 5, true).shown.blackHole).toBe(0);
    turnTo(streams, { shape: "blackHole", ink: "accent", growth: 1 }, 5);
    const frame = advance(streams, 9, true);
    expect(frame.shown.blackHole).toBe(1);
    expect(frame.front).toBeGreaterThan(0);
    expect(frame.front).toBeLessThan(frame.dots.length);
    expect(frame.dots.slice(0, frame.front).every((p) => p.z < 0)).toBe(true);
    expect(frame.dots.slice(frame.front).every((p) => p.z >= 0)).toBe(true);
    // Going back, the hole fades as the galaxy forms.
    turnTo(streams, { shape: "galaxy", ink: "accent", growth: 1 }, 9);
    expect(advance(streams, 9.3, false).shown.blackHole).toBeGreaterThan(0);
    expect(advance(streams, 12, false).shown.blackHole).toBe(0);
  });

  it("fade the hole from how much of it shows when a turn is overtaken", () => {
    const streams = createStreams(0);
    turnTo(streams, { shape: "blackHole", ink: "accent", growth: 1 }, 0);
    const appearing = advance(streams, 0.4, false).shown.blackHole;
    turnTo(streams, { shape: "galaxy", ink: "accent", growth: 1 }, 0.4);
    expect(advance(streams, 0.4, false).shown.blackHole).toBeCloseTo(appearing, 9);
    const going = advance(streams, 0.6, false).shown.blackHole;
    expect(going).toBeLessThan(appearing);
    turnTo(streams, { shape: "blackHole", ink: "accent", growth: 1 }, 0.6);
    expect(advance(streams, 0.6, false).shown.blackHole).toBeCloseTo(going, 9);
  });

  it("stay on the mark's canvas in every shape, size and growth, glow included", () => {
    for (const size of WIDTHS)
      for (const growth of [1, 1.3])
        for (const shape of SHAPES) {
          const streams = createStreams(0);
          turnTo(streams, { shape, ink: "accent", growth }, 0);
          const layout = markLayout(size, growth);
          const { canvas } = markLayout(size, 1);
          const centre = { x: canvas.width / 2, y: layout.centre.y };
          const { extent } = layout;
          // The least room any dot leaves on each side of the canvas and of
          // the extent, over two of the pulsar's turns and more.
          let canvasRoom = Number.POSITIVE_INFINITY;
          let extentRoom = Number.POSITIVE_INFINITY;
          for (let t = 3; t < 12; t += 0.05) {
            // The star's flares at their highest: the loudest voice.
            const frame = advance(streams, t, true, 1);
            layFrame(
              frame,
              INKS,
              layout.unit,
              centre,
              ({ x, y, size }) => {
                const r = size / 2;
                canvasRoom = Math.min(
                  canvasRoom,
                  x - r,
                  canvas.width - x - r,
                  y - r,
                  canvas.height - y - r,
                );
                extentRoom = Math.min(
                  extentRoom,
                  extent.width / 2 - Math.abs(x - centre.x),
                  y - r - extent.top,
                  extent.top + extent.height - y - r,
                );
              },
              () => {},
            );
          }
          // Whatever shows lies on the canvas, and within its extent.
          expect(canvasRoom).toBeGreaterThanOrEqual(0);
          expect(extentRoom).toBeGreaterThanOrEqual(0);
          if (shape === "blackHole") {
            const { ring, width } = holeRadius(layout.unit);
            expect(layout.centre.y - ring - width).toBeGreaterThanOrEqual(0);
          }
        }
  });
});

describe("the star", () => {
  /** How far the star's dots reach from its centre, for a voice. */
  const reach = (voice: number) => {
    const streams = createStreams(0);
    turnTo(streams, { shape: "star", ink: "danger", growth: 1 }, 0);
    const { dots } = advance(streams, 9, true, voice);
    return Math.max(...dots.map((p) => Math.hypot(p.x, p.y)));
  };
  it("flares higher the louder the voice", () => {
    expect(reach(1)).toBeGreaterThan(reach(0.3));
    expect(reach(0.3)).toBeGreaterThan(reach(0));
  });
});

describe("the pulsar", () => {
  it("held still, as under reduced motion, shows its beat at its brightest", () => {
    expect(advance(formed("pulsar"), 0, true).glows[0]?.light).toBeCloseTo(1, 5);
  });

  it("glows on a light theme as light, a pale halo of the waiting colour, where the galaxy keeps its ink", () => {
    // As Matter gives it: the warning colour its text is written in.
    const palette = theme("catppuccin-latte");
    const variables = themeVariables(palette);
    const pale = streamInks(palette, {
      warn: variables["--matter-warn"],
      danger: variables["--matter-danger"],
    });
    const painted = (shape: Shape) => {
      const [glow] = advance(formed(shape), 0, true).glows;
      if (!glow) throw new Error(`${shape} has no glow`);
      return (
        colorOf(pale, paintedGlow({ ...glow, ink: "warn" }, 20, { x: 0, y: 0 }, pale)) ?? [0, 0, 0]
      );
    };
    const ink = pale.ramps.warn[2] ?? [0, 0, 0];
    expect(luminance(painted("pulsar"))).toBeGreaterThan(luminance(ink) + 60);
    expect(painted("galaxy")).toEqual(ink);
  });

  it("is light on a light theme, warm colour and never ink, and on a dark one as it was", () => {
    /** The mark's inks in a theme, as Matter gives them. */
    const inksOf = (id: string) => {
      const palette = theme(id);
      const variables = themeVariables(palette);
      return streamInks(palette, {
        warn: variables["--matter-warn"],
        danger: variables["--matter-danger"],
      });
    };
    /** Each dot of `shape` in `inks` as painted: its colour and how bright the particle is. */
    const colours = (shape: Shape, inks: ReturnType<typeof inksOf>) => {
      const streams = createStreams(0);
      turnTo(streams, { shape, ink: "warn", growth: 1 }, 0);
      return advance(streams, 7, true).dots.map((p) => ({
        rgb: colorOf(inks, paintedDot(p, 22, { x: 0, y: 0 }, undefined, inks.light)) ?? [0, 0, 0],
        l: p.l,
      }));
    };
    const chroma = ([r = 0, g = 0, b = 0]: readonly number[]) =>
      Math.max(r, g, b) - Math.min(r, g, b);
    const inks = inksOf("catppuccin-latte");
    const ink = inks.ramps.warn[2] ?? [0, 0, 0];
    const pulsar = colours("pulsar", inks);
    // Nothing in it is deeper than the waiting colour itself: no brown, no near black.
    for (const { rgb } of pulsar) expect(luminance(rgb)).toBeGreaterThan(luminance(ink));
    // Its body, the brightest, is the colour at its fullest: more of it than the ink has.
    const body = pulsar.filter(({ l }) => l >= 0.84);
    expect(body.length).toBeGreaterThan(20);
    for (const { rgb } of body) expect(chroma(rgb)).toBeGreaterThan(chroma(ink));
    // The galaxy in the waiting colour still lays its ink.
    expect(colours("galaxy", inks).some(({ rgb }) => luminance(rgb) <= luminance(ink))).toBe(true);
    // On a dark theme the pulsar's light is its ramp, as it was.
    const dark = inksOf("tokyo-night");
    const shed = (each: ReturnType<typeof inksOf>) => each.paints.warn.slice(-5);
    expect(shed(dark)).toEqual(dark.ramps.warn);
    expect(shed(inks)).not.toEqual(inks.ramps.warn);
  });
});

describe("the frame as both painters lay it", () => {
  /** What `layFrame` lays, in order: a glow (a dot as large as a glow), a dot, or the hole. */
  const laid = (shape: Shape, t: number) => {
    const frame = advance(formed(shape), t, true);
    const unit = 30;
    const glow = Math.min(...frame.glows.map((each) => each.size * unit));
    const order: string[] = [];
    layFrame(
      frame,
      INKS,
      unit,
      { x: 0, y: 0 },
      ({ size }) => order.push(size >= glow ? "glow" : "dot"),
      () => order.push("hole"),
    );
    return { frame, order };
  };

  it("lays the glow first, then the dots, the black hole's disc between those behind it and those in front", () => {
    const galaxy = laid("galaxy", 9);
    expect(galaxy.order.indexOf("glow")).toBe(0);
    expect(galaxy.order.lastIndexOf("glow")).toBe(0);
    expect(galaxy.order.filter((each) => each === "dot")).toHaveLength(galaxy.frame.dots.length);
    expect(galaxy.order).not.toContain("hole");
    const hole = laid("blackHole", 9);
    expect(hole.order.indexOf("hole")).toBe(hole.frame.front);
    expect(hole.order.filter((each) => each === "hole")).toHaveLength(1);
  });

  it("holds each shape still, formed, under reduced motion", () => {
    for (const shape of SHAPES) {
      const streams = formed(shape);
      const one = advance(streams, 0, true);
      const at = one.dots.map((p) => [p.x, p.y, p.l]);
      expect(advance(streams, 0, true).dots.map((p) => [p.x, p.y, p.l])).toEqual(at);
      expect(one.shown[shape]).toBe(1);
    }
  });
});

describe("where the mark takes the pointer", () => {
  it("is the title row alone, so the windows it is drawn over take their own clicks", () => {
    const row = 40;
    for (const size of [MARK_SIZE.max, STAGE_MARK_WIDTH])
      for (const growth of [1, 1.3]) {
        const { extent } = markLayout(size, growth);
        const hit = markHit(size, growth, row);
        // Drawn past the row's foot, it is clicked only above it, at its full width.
        expect(extent.top + extent.height).toBeGreaterThan(row);
        expect(hit.top + hit.height).toBe(row);
        expect(hit.width).toBe(extent.width);
      }
  });
});

describe("the mark's colours", () => {
  const light = luminance;

  it("draw the black hole on a light theme darker than its text, so it reads as a hole", () => {
    const palette = theme("catppuccin-latte");
    const pale = streamInks(palette, status);
    const text = palette.foreground.match(/\w\w/g)?.map((hex) => Number.parseInt(hex, 16)) ?? [];
    expect(light(pale.hole)).toBeLessThan(light(text) * 0.7);
  });
});
