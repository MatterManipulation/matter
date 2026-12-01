// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { streamInks } from "../src/renderer/nucleus-streams.ts";
import { CONTEXT_FRAMES, IntroDirector } from "../src/renderer/onboarding/intro/director.ts";
import {
  type Frame,
  Layer,
  pixelRatio,
  Renderer,
} from "../src/renderer/onboarding/intro/renderer.ts";
import { GRAIN_FLOATS } from "../src/renderer/particles/grains.ts";
import { parsePalette } from "../src/sdk/appearance.ts";
import { themeFile } from "./appearance-fixture.ts";

const FOUR_K = 3840 * 2160;

test("the intro draws a screen at its own pixels, up to 2× and no more pixels than a 4K screen has", () => {
  // A laptop at 2× and a 4K screen at 1.5× draw at their own.
  expect(pixelRatio(1512, 982, 2)).toBe(2);
  expect(pixelRatio(2560, 1440, 1.5)).toBe(1.5);
  expect(pixelRatio(1280, 800, 3)).toBe(2);
  // A 5K and a 6K screen at 2× draw a 4K screen's worth, scaled up.
  for (const [width, height] of [
    [2560, 1440],
    [3008, 1692],
  ] as const) {
    const ratio = pixelRatio(width, height, 2);
    expect(ratio).toBeLessThan(2);
    expect(width * ratio * height * ratio).toBeCloseTo(FOUR_K, -1);
  }
});

/**
 * A WebGL2 context that draws nothing and writes down the way each draw is made: the program, the
 * framebuffer (null for the canvas), the blending and the vertex array, which together are what a
 * GPU makes a pipeline for; the canvas's clear colour; and each draw that samples the texture it
 * draws into, which WebGL refuses (GL_INVALID_OPERATION, a feedback loop).
 */
function recordingGl() {
  const ids = new Map<unknown, number>();
  const id = (object: unknown) => {
    if (object === null) return "canvas";
    if (!ids.has(object)) ids.set(object, ids.size);
    return String(ids.get(object));
  };
  let program: unknown = null;
  let framebuffer: unknown = null;
  let vao: unknown = null;
  let blending = false;
  let blend = "";
  let clearColor = "";
  let unit = "TEXTURE00";
  const sources = new Map<unknown, string>();
  const linked = new Map<unknown, string>();
  const samplerUnits = new Map<unknown, Map<string, number>>();
  const bound = new Map<string, unknown>();
  const attached = new Map<unknown, unknown>();
  const ways: string[] = [];
  const clears: string[] = [];
  /** What the renderer last gave the GPU for Matter's particles. */
  let grains = new Float32Array();
  const loops: string[] = [];
  const draw = (mode: string) => {
    const way = [id(program), id(framebuffer), blending ? blend : "off", id(vao), mode].join(" ");
    ways.push(way);
    const target = attached.get(framebuffer);
    for (const [, name] of (linked.get(program) ?? "").matchAll(/uniform sampler2D (\w+)/g)) {
      const at = samplerUnits.get(program)?.get(name as string) ?? 0;
      if (target && bound.get(`TEXTURE0${at}`) === target) loops.push(way);
    }
  };
  const calls: Record<string, (...args: never[]) => unknown> = {
    getExtension: (name: string) =>
      name === "KHR_parallel_shader_compile"
        ? null
        : name === "WEBGL_lose_context"
          ? {
              // as a GPU that resets or sleeps does: the canvas hears it lost, and back
              loseContext: () =>
                canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })),
              restoreContext: () => canvas.dispatchEvent(new Event("webglcontextrestored")),
            }
          : {},
    getProgramParameter: () => true,
    shaderSource: (shader: unknown, source: string) => {
      sources.set(shader, source);
    },
    attachShader: (attachedTo: unknown, shader: unknown) => {
      linked.set(attachedTo, (linked.get(attachedTo) ?? "") + (sources.get(shader) ?? ""));
    },
    getUniformLocation: (of: unknown, name: string) => ({ of, name }),
    uniform1i: (location: { of: unknown; name: string }, value: number) => {
      const units = samplerUnits.get(location.of) ?? new Map<string, number>();
      units.set(location.name, value);
      samplerUnits.set(location.of, units);
    },
    useProgram: (used: unknown) => {
      program = used;
    },
    bindFramebuffer: (_target: unknown, to: unknown) => {
      framebuffer = to ?? null;
    },
    framebufferTexture2D: (_t: unknown, _a: unknown, _tt: unknown, texture: unknown) => {
      attached.set(framebuffer, texture);
    },
    deleteFramebuffer: (deleted: unknown) => {
      if (deleted === framebuffer) framebuffer = null;
    },
    activeTexture: (which: string) => {
      unit = which;
    },
    bindTexture: (kind: string, texture: unknown) => {
      if (kind === "TEXTURE_2D") bound.set(unit, texture);
    },
    bindVertexArray: (to: unknown) => {
      vao = to;
    },
    enable: (what: string) => {
      if (what === "BLEND") blending = true;
    },
    disable: (what: string) => {
      if (what === "BLEND") blending = false;
    },
    blendFunc: (...factors: string[]) => {
      blend = factors.join(",");
    },
    blendFuncSeparate: (...factors: string[]) => {
      blend = factors.join(",");
    },
    clearColor: (...rgba: number[]) => {
      clearColor = rgba.join(",");
    },
    clear: () => {
      if (framebuffer === null) clears.push(clearColor);
    },
    bufferData: (_target: unknown, data: unknown) => {
      if (data instanceof Float32Array && data.length >= 9000 * GRAIN_FLOATS) grains = data.slice();
    },
    drawArrays: (mode: string) => draw(mode),
    drawArraysInstanced: (mode: string) => draw(mode),
  };
  const gl = new Proxy(
    {},
    {
      get: (_, key: string) =>
        calls[key] ??
        // constants are their own names; whatever is created is a new object; the rest does nothing
        (/^[A-Z][A-Z0-9_]*$/.test(key) ? key : key.startsWith("create") ? () => ({}) : () => {}),
    },
  );
  const canvas = document.createElement("canvas");
  canvas.getContext = (() => gl) as unknown as typeof canvas.getContext;
  return { canvas, ways, clears, loops, grains: () => grains };
}

const layerOf = (count: number) => {
  const layer = new Layer();
  for (let i = 0; i < count; i++) layer.put(0, 0, 0, 10, [1, 1, 1], 1);
  return layer;
};

/** Every frame the renderer can be asked for: each of its choices on and off. */
function everyFrame(): Frame[] {
  const choices = [
    "touring",
    "stars",
    "soft",
    "lensing",
    "volume",
    "shafts",
    "dust",
    "back",
    "hole",
    "front",
    "top",
    "grains",
  ] as const;
  return Array.from({ length: 2 ** choices.length }, (_, bits) => {
    const on = (choice: (typeof choices)[number]) => (bits & (1 << choices.indexOf(choice))) !== 0;
    return {
      touring: on("touring"),
      stars: on("stars"),
      soft: on("soft"),
      lensing: on("lensing"),
      volume: on("volume"),
      shafts: on("shafts") ? { x: 1, y: 1, radius: 1, strength: 1, color: [1, 1, 1] } : null,
      dust: on("dust") ? 1 : 0,
      layers: {
        back: layerOf(on("back") ? 1 : 0),
        hole: layerOf(on("hole") ? 1 : 0),
        front: layerOf(on("front") ? 1 : 0),
        top: layerOf(on("top") ? 1 : 0),
      },
      grains: on("grains")
        ? {
            data: new Float32Array(GRAIN_FLOATS * 4),
            from: [0, 0],
            to: [0, 0],
            zoom: 1,
            time: 0,
            ink: [1, 1, 1],
            glint: [1, 1, 1],
            fade: 1,
            darkening: false,
            inkWas: [1, 1, 1],
            glintWas: [1, 1, 1],
            wave: 1,
          }
        : null,
      scene: {},
      post: { exposure: 1, bloom: 1, chroma: 0, ripples: [], shadow: [0, 0, 0], grain: 0, time: 0 },
    };
  });
}

/** Warms `renderer` to its end, answering the ways each call drew. */
function warmed(renderer: Renderer, ways: string[]) {
  const steps: string[][] = [];
  for (let at = ways.length; renderer.warm(); at = ways.length) steps.push(ways.slice(at));
  return steps;
}

describe("before the story, the intro draws each way it will draw once", () => {
  test("every way any frame draws was met by the warm-up or the word's first frame, and none samples what it draws into", () => {
    const { canvas, ways, loops } = recordingGl();
    const renderer = new Renderer(canvas);
    renderer.resize(1440, 891, 2);
    const warm = new Set(warmed(renderer, ways).flat());
    expect(loops).toEqual([]);
    // the word's first frame: still dust, nothing else
    const frames = everyFrame();
    const word = frames.find(
      (frame) =>
        frame.grains &&
        Object.values(frame).every((value) => value !== true) &&
        !frame.shafts &&
        !frame.dust &&
        Object.values(frame.layers).every((layer) => !layer.count),
    );
    if (!word) throw new Error("no frame of the word alone");
    ways.length = 0;
    renderer.render(word);
    for (const way of ways) warm.add(way);
    ways.length = 0;
    // twice over, so each frame follows one that left its textures bound
    for (const frame of [...frames, ...frames]) renderer.render(frame);
    const drawn = new Set(ways);
    expect(drawn.size).toBeGreaterThan(20);
    expect([...drawn].filter((way) => !warm.has(way))).toEqual([]);
    expect(loops).toEqual([]);
  });

  test("a pass a frame, into each of its targets, and the canvas left blank", () => {
    const { canvas, ways, clears } = recordingGl();
    const renderer = new Renderer(canvas);
    renderer.resize(1440, 891, 2);
    const steps = warmed(renderer, ways);
    // one program and one blending each: the bloom passes into each level, the noise each layer
    const pass = (way: string) =>
      way
        .split(" ")
        .filter((_, at) => at !== 1)
        .join(" ");
    for (const step of steps) expect(new Set(step.map(pass)).size).toBe(1);
    expect(steps.length).toBeLessThan(20);
    expect(clears).toEqual(steps.map(() => "0,0,0,1"));
    expect(renderer.warm()).toBe(false);
  });
});

const palette = parsePalette(readFileSync(themeFile("tokyo-night"), "utf8"));
const inks = streamInks(palette, { warn: "#e0af68", danger: "#f7768e" });
const director = () =>
  new IntroDirector(inks, palette, 120, "sans-serif", () => ({ word: null, line: null }));
const ALL = { intro: true, page: true };

describe("the intro's word waits for its warm-up", () => {
  afterEach(() => vi.restoreAllMocks());

  test("the page multiplying the sky by the blank canvas, then the passes, then the word", () => {
    const { canvas, ways, clears } = recordingGl();
    const intro = director();
    intro.attach(canvas);
    const frames: { darkening: boolean; drew: number }[] = [];
    for (let at = ways.length, now = intro.prepare(ALL); now; ) {
      frames.push({ darkening: now.darkening, drew: ways.length - at });
      at = ways.length;
      now = intro.prepare(ALL);
    }
    const darkened = frames.filter((frame) => frame.darkening);
    expect(darkened.length).toBeGreaterThan(0);
    // first, drawing nothing, the canvas white
    expect(frames.slice(0, darkened.length)).toEqual(darkened);
    expect(darkened.every((frame) => frame.drew === 0)).toBe(true);
    expect(clears.slice(0, darkened.length)).toEqual(darkened.map(() => "1,1,1,1"));
    const passes = frames.slice(darkened.length);
    expect(passes.length).toBeGreaterThan(10);
    expect(passes.every((frame) => frame.drew > 0 && !frame.darkening)).toBe(true);
    expect(intro.prepare(ALL)).toBeNull();
  });

  test("past a second, the word shows and the rest is drawn beside it", () => {
    const { canvas, ways } = recordingGl();
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const intro = director();
    intro.attach(canvas);
    expect(intro.prepare(ALL)).toEqual({ darkening: true });
    expect(intro.prepare(ALL)).toEqual({ darkening: true });
    expect(intro.prepare(ALL)).toEqual({ darkening: false });
    clock += 1000;
    const before = ways.length;
    expect(intro.prepare(ALL)).toBeNull();
    intro.show("");
    expect(intro.prepare(ALL)).toBeNull();
    expect(ways.length).toBeGreaterThan(before);
  });

  test("a trial without them shows the word at once", () => {
    const { canvas, ways } = recordingGl();
    const intro = director();
    intro.attach(canvas);
    expect(intro.prepare({ intro: false, page: false })).toBeNull();
    expect(ways).toEqual([]);
  });
});

describe("the particles draw at 60 a second only before the story", () => {
  test("waiting to begin, it may skip frames; before its word, and from the story on, it draws each", () => {
    const intro = director();
    expect(intro.waiting()).toBe(false);
    intro.show("");
    expect(intro.waiting()).toBe(true);
    intro.pick(null);
    expect(intro.waiting()).toBe(false);
    intro.skip();
    intro.toCards(new DOMRect(400, 200, 620, 400), {
      ink: [1, 1, 1],
      glint: [1, 1, 1],
      darkening: false,
    });
    expect(intro.waiting()).toBe(false);
    // as it was, for comparing: the end and the cards at 60 a second
    expect(intro.waiting(false)).toBe(true);
  });
});

/** A 2D context whose every pixel is ink, so a word written in the particles has grains. */
function inkEverywhere() {
  const real = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
    ...rest: unknown[]
  ) {
    if (kind !== "2d") return (real as (...args: unknown[]) => unknown).call(this, kind, ...rest);
    let size = 10;
    return {
      canvas: this,
      set font(face: string) {
        size = Number(/(\d+(?:\.\d+)?)px/.exec(face)?.[1] ?? 10);
      },
      measureText: (text: string) => ({ width: text.length * size * 0.6 }),
      fillText: () => {},
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(255),
      }),
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext);
}

describe("the first open's end", () => {
  afterEach(() => vi.restoreAllMocks());

  /** An intro on the agent card, as Next finds it. */
  function onTheLastCard() {
    inkEverywhere();
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const gl = recordingGl();
    const intro = director();
    intro.attach(gl.canvas);
    while (intro.prepare({ intro: false, page: false })) clock += 8;
    const frames = (seconds: number, each?: () => void) => {
      for (let t = 0; t < seconds; t += 1 / 120) {
        clock += 1000 / 120;
        intro.draw(clock / 1000);
        each?.();
      }
    };
    intro.show("Sam");
    frames(1);
    intro.skip();
    const card = new DOMRect(202, 60, 620, 560);
    intro.toCards(card, { ink: [1, 1, 1], glint: [1, 1, 1], darkening: false });
    frames(3);
    return { intro, card, frames, grains: gl.grains };
  }
  /** Each grain that shows in what the renderer was last given: where, and whether it shows. */
  const shown = (data: Float32Array) => {
    const all: { x: number; y: number }[] = [];
    for (let i = 0; i < data.length; i += GRAIN_FLOATS)
      if ((data[i + 3] as number) > 0.02 && (data[i + 2] as number) > 0.15)
        all.push({ x: data[i] as number, y: data[i + 1] as number });
    return all;
  };
  const home = { x: 40, y: 22 };

  test("Next sends the name home with the rest: nothing is left under the card", () => {
    const { intro, card, frames, grains } = onTheLastCard();
    const outside = () => shown(grains()).filter((grain) => grain.y > card.bottom);
    expect(outside().length).toBeGreaterThan(100);
    // what Next does: they go home, and nothing is written in their place
    intro.leave(home);
    frames(0.6);
    expect(outside()).toEqual([]);
  });

  test("they reach the galaxy where it is and are gone with the intro's last frame", () => {
    const { intro, frames, grains } = onTheLastCard();
    intro.leave(home);
    let goneAfter = 0;
    frames(2, () => {
      if (!intro.gone()) goneAfter += 1 / 120;
    });
    // the flight takes its time, about as long as before, and ends
    expect(goneAfter).toBeGreaterThan(1);
    expect(goneAfter).toBeLessThan(1.7);
    expect(shown(grains())).toEqual([]);
  });

  test("on the way, everything still showing is near the galaxy as the flight ends", () => {
    const { intro, frames, grains } = onTheLastCard();
    intro.leave(home);
    frames(1.2);
    const far = shown(grains()).filter(
      (grain) => Math.hypot(grain.x - home.x, grain.y - home.y) > 30,
    );
    expect(far).toEqual([]);
  });
});

describe("a lost graphics context", () => {
  afterEach(() => vi.restoreAllMocks());

  /** An intro playing on a canvas whose GPU can take its context away, a frame at a time as the
   * page runs it: prepared, then drawn. */
  function playing() {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const gl = recordingGl();
    const intro = director();
    intro.attach(gl.canvas);
    const frame = () => {
      clock += 1000 / 60;
      const waiting = intro.prepare(ALL);
      if (!waiting) intro.draw(clock / 1000);
      return waiting;
    };
    while (frame());
    intro.show("Sam");
    const lose = gl.canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context");
    if (!lose) throw new Error("no WEBGL_lose_context");
    return { intro, canvas: gl.canvas, ways: gl.ways, frame, lose };
  }

  test("lost in the story and given back: nothing of it shows meanwhile, and the story goes on from its place", () => {
    const { intro, canvas, ways, frame, lose } = playing();
    intro.pick(null);
    for (let i = 0; i < 120; i++) frame();
    const at = intro.elapsed();
    const kept = { lost: false };
    canvas.addEventListener("webglcontextlost", (event) => {
      kept.lost = event.defaultPrevented;
    });
    lose.loseContext();
    expect(kept.lost).toBe(true);
    for (let i = 0; i < 30; i++) {
      const drawn = ways.length;
      expect(frame()).not.toBeNull();
      expect(canvas.hidden).toBe(true);
      expect(ways.length).toBe(drawn);
    }
    lose.restoreContext();
    const darkened: boolean[] = [];
    let back = 0;
    for (; back < 10; back++) {
      const drawn = ways.length;
      darkened.push(frame()?.darkening === true);
      if (ways.length > drawn && !canvas.hidden) break;
    }
    expect(back).toBeLessThan(10);
    // where it was, and on: no story from the start, no warm-up's show again
    expect(intro.elapsed()).toBeGreaterThan(at + 0.5);
    expect(darkened).not.toContain(true);
    expect(intro.withoutContext()).toBe(false);
  });

  test("lost at a card and not given back: it stays unseen, and after about a second the first open goes on without it", () => {
    const { intro, canvas, frame, lose } = playing();
    intro.skip();
    intro.toCards(new DOMRect(202, 60, 620, 560), {
      ink: [1, 1, 1],
      glint: [1, 1, 1],
      darkening: false,
    });
    for (let i = 0; i < 30; i++) frame();
    lose.loseContext();
    for (let i = 0; i < CONTEXT_FRAMES; i++) {
      expect(intro.withoutContext()).toBe(false);
      frame();
      expect(canvas.hidden).toBe(true);
    }
    expect(intro.withoutContext()).toBe(true);
  });
});
