import {
  blankDot,
  colorOf,
  type Frame,
  holeRadius,
  type Ink,
  MARK_DOTS,
  markLayout,
  type PaintedDot,
  paintedDot,
  paintedGlow,
  type StreamInks,
} from "./nucleus-streams.ts";

/** Paints the mark's frames on its canvas. */
export interface MarkPainter {
  /** Paints `frame` for a mark `width` wide at rest, at `ratio` device pixels per CSS pixel;
   * `unseen`, it draws it in each way it blends and leaves the canvas clear, so the GPU has met
   * what draws the mark before it first shows. */
  paint(frame: Frame, inks: StreamInks, width: number, ratio: number, unseen?: boolean): void;
  dispose(): void;
}

/** The painter for `canvas`: on the GPU, or with the canvas's own 2D drawing
 * where the window can't draw it there (no WebGL2, as on a machine whose GPU
 * isn't used, such as a virtual one). `lost` is called when the GPU resets:
 * the canvas then draws nothing more, and the mark needs a new one, with a
 * painter of its own. */
export function markPainter(canvas: HTMLCanvasElement, lost: () => void): MarkPainter {
  return (onGpu() && glPainter(canvas, lost)) || canvasPainter(canvas);
}

/** Whether this window draws the mark on its GPU: it has WebGL2, and the
 * mark's shaders build there. Asked once, on a canvas of its own, since a
 * canvas that gave a WebGL2 context can't draw in 2D. */
let gpu: boolean | undefined;
function onGpu(): boolean {
  if (gpu === undefined) {
    const gl = document.createElement("canvas").getContext("webgl2");
    gpu = gl !== null && linked(gl) !== null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return gpu;
}

/** The mark's canvases lost to GPU resets on this page. After a second one the mark is drawn in
 * 2D until the page loads again, so a GPU that loses each at once isn't tried on every frame. */
let losses = 0;

/** Sizes `canvas` for a mark `width` wide at `ratio`, and says where it draws:
 * the canvas in CSS px, and for this frame's growth the unit and the middle. */
function laidOut(canvas: HTMLCanvasElement, frame: Frame, width: number, ratio: number) {
  const box = markLayout(width, 1).canvas;
  const pixels = { width: Math.round(box.width * ratio), height: Math.round(box.height * ratio) };
  if (canvas.width !== pixels.width || canvas.height !== pixels.height) {
    canvas.width = pixels.width;
    canvas.height = pixels.height;
  }
  const { unit, centre } = markLayout(width, frame.growth);
  return { box, pixels, unit, middle: { x: box.width / 2, y: centre.y } };
}

type Spot = { x: number; y: number };

/** The one dot `layFrame` fills for each in turn: it runs for every dot, every frame. */
const painted = blankDot();

/** Lays `frame` out in the order both painters paint it, so they draw one
 * mark: its glows, the dots behind the black hole, the hole (with how much of
 * it shows, when it shows), the dots in front. `dot` is given one dot, filled
 * again for each: it paints it before the next. */
function layFrame(
  frame: Frame,
  inks: StreamInks,
  unit: number,
  middle: Spot,
  dot: (painted: PaintedDot) => void,
  hole: (shown: number) => void,
): void {
  for (const glow of frame.glows) dot(paintedGlow(glow, unit, middle, inks, painted));
  const shown = frame.shown.blackHole;
  const front = shown > 0 ? Math.min(frame.front, frame.dots.length) : frame.dots.length;
  const { dots } = frame;
  for (let index = 0; index < dots.length; index++) {
    if (index === front) hole(shown);
    dot(paintedDot(dots[index] as (typeof dots)[number], unit, middle, painted, inks.light));
  }
  if (front === frame.dots.length && shown > 0) hole(shown);
}

// Each instance is a quad: a dot, the black hole's disc, or its ring.
const DOT = 0;
const DISC = 1;
const RING = 2;
/** x, y, half its extent (CSS px), kind; r, g, b, opacity; a ring's line width (CSS px). */
const FLOATS = 9;
/** The glows (each shape's, in two colours at most), the dots, and the hole's disc and ring. */
const MOST = 8 + MARK_DOTS + 2;

/** A dot's soft edge: its opacity at two radii (0–1 of its own) between full
 * in the middle and none at the rim, on a dark theme and a light one. The
 * GPU's shader and the sprites stamped without it (paintSprites) both draw it. */
const EDGE = {
  dark: [
    [0.22, 0.9],
    [0.45, 0.28],
  ],
  light: [
    [0.4, 0.85],
    [0.6, 0.25],
  ],
} as const;
const vec2 = ([r, a]: readonly [number, number]) => `vec2(${r.toFixed(3)}, ${a.toFixed(3)})`;

const VERTEX = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA;
layout(location = 2) in vec4 aB;
layout(location = 3) in float aC;
uniform vec2 uBox;   // the canvas, CSS px
uniform float uRatio;
out vec2 vAt;        // where the fragment is from the instance's centre, CSS px
flat out vec4 vA;
flat out vec4 vB;
flat out float vC;
void main() {
  // a pixel's margin, so no edge is cut off by the quad
  float extent = aA.z + 1.0 / uRatio;
  vAt = aCorner * extent;
  vec2 p = aA.xy + vAt;
  gl_Position = vec4(p.x / uBox.x * 2.0 - 1.0, 1.0 - p.y / uBox.y * 2.0, 0.0, 1.0);
  vA = aA;
  vB = aB;
  vC = aC;
}`;

// A dot's alpha falls off through its EDGE, as the sprites' radial gradient
// does; the disc and the ring have a pixel's soft edge, as the canvas
// antialiases a fill and a stroke.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
flat in vec4 vA;
flat in vec4 vB;
flat in float vC;
uniform float uLight;
uniform float uRatio;
out vec4 outColor;
float ramp(float r, vec2 a, vec2 b) {
  return mix(a.y, b.y, clamp((r - a.x) / (b.x - a.x), 0.0, 1.0));
}
void main() {
  float d = length(vAt);
  int kind = int(vA.w + 0.5);
  float pixel = 1.0 / uRatio;
  float v;
  if (kind == ${DOT}) {
    float r = d / vA.z;
    if (r >= 1.0) discard;
    vec2 s1 = uLight > 0.5 ? ${vec2(EDGE.light[0])} : ${vec2(EDGE.dark[0])};
    vec2 s2 = uLight > 0.5 ? ${vec2(EDGE.light[1])} : ${vec2(EDGE.dark[1])};
    v = r < s1.x ? ramp(r, vec2(0.0, 1.0), s1) : r < s2.x ? ramp(r, s1, s2) : ramp(r, s2, vec2(1.0, 0.0));
  } else if (kind == ${DISC}) {
    v = 1.0 - smoothstep(vA.z - pixel / 2.0, vA.z + pixel / 2.0, d);
  } else {
    // a stroke vC wide, centred on the ring
    float ring = vA.z - vC / 2.0 - pixel;
    v = clamp((vC / 2.0 - abs(d - ring)) / pixel + 0.5, 0.0, 1.0);
  }
  float a = vB.a * v;
  outColor = vec4(vB.rgb * a, a);
}`;

/** The mark's program on `gl`, or null when its shaders don't build there. */
function linked(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type) as WebGLShader;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.error("The galaxy's shaders didn't build:", gl.getProgramInfoLog(program));
  return null;
}

/** The mark on the GPU: its dots and the black hole as instanced quads in one
 * pass, the dots behind the hole, then the hole, then those in front. A dark
 * theme's dots add their light ("lighter"), a light theme's lay their ink
 * over what is under them, and the hole covers what is behind it. Null when
 * the window has no WebGL2. */
function glPainter(canvas: HTMLCanvasElement, lost: () => void): MarkPainter | null {
  const context = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!context) return null;
  const gl = context;
  const data = new Float32Array(MOST * FLOATS);

  // On a context lost as it was made, it won't build and paints nothing.
  function build() {
    const program = linked(gl);
    if (!program) return null;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const instances = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    for (const location of [1, 2, 3]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribDivisor(location, 1);
    }
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    return {
      program,
      vao,
      corners,
      instances,
      box: gl.getUniformLocation(program, "uBox"),
      ratio: gl.getUniformLocation(program, "uRatio"),
      light: gl.getUniformLocation(program, "uLight"),
    };
  }
  const parts = build();

  // Not waiting for the context to be restored: after two resets within two minutes Chromium
  // refuses the page WebGL for a while and never restores it, showing a broken picture instead.
  // Said at the next frame: a new canvas painted once before the window can show a frame again
  // leaves the whole window white until something else in it changes.
  let frame = 0;
  const onLost = () => {
    losses += 1;
    if (losses > 1) gpu = false;
    frame = requestAnimationFrame(lost);
  };
  canvas.addEventListener("webglcontextlost", onLost);

  let count = 0;
  /** Writes the next instance into `data`, in place: this runs for every dot, every frame. */
  const put = (
    x: number,
    y: number,
    extent: number,
    kind: number,
    color: readonly number[],
    alpha: number,
    line = 0,
  ) => {
    const at = count * FLOATS;
    data[at] = x;
    data[at + 1] = y;
    data[at + 2] = extent;
    data[at + 3] = kind;
    data[at + 4] = (color[0] ?? 0) / 255;
    data[at + 5] = (color[1] ?? 0) / 255;
    data[at + 6] = (color[2] ?? 0) / 255;
    data[at + 7] = alpha;
    data[at + 8] = line;
    count += 1;
  };

  /** Points the instance attributes at instance `index` on. */
  const startAt = (index: number) => {
    const stride = FLOATS * 4;
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, index * stride);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, index * stride + 16);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, index * stride + 32);
  };

  return {
    paint(frame, inks, width, ratio, unseen = false) {
      if (!parts) return;
      const { box, pixels, unit, middle } = laidOut(canvas, frame, width, ratio);
      count = 0;
      // The hole covers what is under it; the dots on each side of it add their light.
      let behind = -1;
      let covered = -1;
      layFrame(
        frame,
        inks,
        unit,
        middle,
        (dot) => {
          const color = colorOf(inks, dot);
          if (color) put(dot.x, dot.y, dot.size / 2, DOT, color, dot.alpha);
        },
        (shown) => {
          behind = count;
          const { radius, ring, width: line } = holeRadius(unit);
          put(middle.x, middle.y, radius, DISC, inks.hole, shown);
          put(middle.x, middle.y, ring + line / 2 + 1 / ratio, RING, inks.ring, shown * 0.9, line);
          covered = count;
        },
      );
      // With no hole, every dot is drawn as behind it.
      if (behind < 0) behind = covered = count;

      gl.viewport(0, 0, pixels.width, pixels.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(parts.box, box.width, box.height);
      gl.uniform1f(parts.ratio, ratio);
      gl.uniform1f(parts.light, inks.light ? 1 : 0);
      gl.bindVertexArray(parts.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, parts.instances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
      const draw = (start: number, end: number, cover: boolean) => {
        if (end <= start) return;
        if (cover || inks.light) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        else gl.blendFunc(gl.ONE, gl.ONE);
        startAt(start);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, end - start);
      };
      draw(0, behind, false);
      draw(behind, covered, true);
      draw(covered, count, false);
      if (!unseen) return;
      draw(0, count, true);
      draw(0, count, false);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    // The context stays the canvas's, for a painter made for it again: a
    // canvas gives only the context it first gave.
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost);
      cancelAnimationFrame(frame);
      if (!parts) return;
      for (const shader of gl.getAttachedShaders(parts.program) ?? []) gl.deleteShader(shader);
      gl.deleteProgram(parts.program);
      gl.deleteVertexArray(parts.vao);
      gl.deleteBuffer(parts.corners);
      gl.deleteBuffer(parts.instances);
    },
  };
}

type Sprites = Record<Ink, HTMLCanvasElement[]>;

/** A soft dot for each step of each ramp, drawn once per theme and stamped:
 * the mark's dots where it has no GPU, and the motes Matter pours. `inMemory`,
 * a GPU reset can't clear them. */
export function paintSprites(inks: StreamInks, inMemory = false): Sprites | null {
  const one = (color: readonly number[]) => {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = 32;
    const context = sprite.getContext("2d", { willReadFrequently: inMemory });
    if (!context) return null;
    const [r, g, b] = color;
    const glow = context.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, `rgba(${r},${g},${b},1)`);
    for (const [at, alpha] of EDGE[inks.light ? "light" : "dark"])
      glow.addColorStop(at, `rgba(${r},${g},${b},${alpha})`);
    glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
    context.fillStyle = glow;
    context.fillRect(0, 0, 32, 32);
    return sprite;
  };
  const sprites: Partial<Sprites> = {};
  for (const ink of ["accent", "warn", "danger"] as const) {
    const ramp = inks.paints[ink].map(one);
    if (ramp.some((sprite) => sprite === null)) return null;
    sprites[ink] = ramp as HTMLCanvasElement[];
  }
  return sprites as Sprites;
}

/** The mark with the canvas's own 2D drawing: the dots stamped as sprites,
 * the black hole's disc and ring between those behind it and those in front. */
function canvasPainter(canvas: HTMLCanvasElement): MarkPainter {
  let sprites: { inks: StreamInks; sprites: Sprites | null } | undefined;
  return {
    paint(frame, inks, width, ratio, unseen = false) {
      // its 2D drawing has no GPU pipeline of its own to meet early
      if (unseen) return;
      if (sprites?.inks !== inks) sprites = { inks, sprites: paintSprites(inks, true) };
      const stamps = sprites.sprites;
      // In memory: on the GPU, a reset would clear it and tell no one.
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!stamps || !context) return;
      const { box, unit, middle } = laidOut(canvas, frame, width, ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, box.width, box.height);
      // As the GPU lays them: a light theme's ink over what is under it, which WebGL can't
      // multiply in one pass over a clear canvas, so both draw the one look.
      const blend = inks.light ? "source-over" : "lighter";
      context.globalCompositeOperation = blend;
      layFrame(
        frame,
        inks,
        unit,
        middle,
        (dot) => {
          const sprite = stamps[dot.ink][dot.step];
          if (!sprite) return;
          context.globalAlpha = dot.alpha;
          context.drawImage(sprite, dot.x - dot.size / 2, dot.y - dot.size / 2, dot.size, dot.size);
        },
        (shown) => {
          const { radius, ring, width: line } = holeRadius(unit);
          const [r, g, b] = inks.hole;
          const [rr, rg, rb] = inks.ring;
          context.globalCompositeOperation = "source-over";
          context.globalAlpha = shown;
          context.fillStyle = `rgb(${r},${g},${b})`;
          context.beginPath();
          context.arc(middle.x, middle.y, radius, 0, Math.PI * 2);
          context.fill();
          context.globalAlpha = shown * 0.9;
          context.strokeStyle = `rgb(${rr},${rg},${rb})`;
          context.lineWidth = line;
          context.beginPath();
          context.arc(middle.x, middle.y, ring, 0, Math.PI * 2);
          context.stroke();
          context.globalCompositeOperation = blend;
        },
      );
      context.globalAlpha = 1;
      context.globalCompositeOperation = "source-over";
    },
    dispose() {},
  };
}
