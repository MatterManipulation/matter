// The intro's renderer: WebGL2, in HDR. Matter's particles come from the director each frame; light
// builds past white and rolls off through ACES, with bloom.

import { GRAIN_FLOATS } from "../../particles/grains.ts";

export type Lin = readonly [number, number, number];

/** Matter's particles this frame, GRAIN_FLOATS each. */
export interface GrainFrame {
  data: Float32Array;
  time: number;
  ink: Lin;
  glint: Lin;
  /** On a light sky, they darken it. */
  darkening: boolean;
  /** The colours they are leaving, and how far across the screen the new ones have come (0-1). */
  inkWas: Lin;
  glintWas: Lin;
  wave: number;
}

/** How the picture is exposed, how strongly its light blooms, and how bright light must be to bloom. */
const EXPOSURE = 1.05;
const BLOOM = 0.55;
const THRESHOLD = 0.9;

const HEADER = "#version 300 es\nprecision highp float;\nprecision highp int;\n";

const GRAIN_VERTEX = /* glsl */ `${HEADER}
layout(location = 0) in vec4 aA; // x, y (CSS px), size (CSS px), how bright
layout(location = 1) in float aPhase;
uniform vec2 uResolution;
uniform float uRatio;
uniform float uTime;
uniform vec3 uInk, uGlint, uInkWas, uGlintWas;
uniform float uWave; // how far across the screen a new colour has come
out vec3 vColor;
out float vLight;
void main() {
  float light = aA.w;
  if (light < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
  float glint = 0.5 + 0.5 * sin(uTime * 2.2 - aA.x * 0.024 + aPhase * 0.002);
  float shine = smoothstep(0.75, 0.9, glint);
  vColor = mix(
    mix(uInkWas, uGlintWas, shine),
    mix(uInk, uGlint, shine),
    smoothstep(0.0, 0.22, uWave * 1.22 - aA.x / uResolution.x)
  );
  float requested = aA.z * uRatio;
  float rendered = max(3.0, requested);
  vLight = light * (0.85 + 0.15 * glint) * 1.5 * pow(requested / rendered, 2.0);
  gl_PointSize = rendered;
  vec2 clip = aA.xy / uResolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;
const GRAIN_FRAGMENT = /* glsl */ `${HEADER}
in vec3 vColor;
in float vLight;
uniform float uDarkening; // 1: what is drawn darkens what is behind it
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float v = (exp(-r2 * 14.0) + 0.09 * exp(-r2 * 3.0)) * vLight;
  outColor = vec4((uDarkening > 0.5 ? vec3(1.0) - vColor : vColor) * v, 1.0);
}
`;

const FULLSCREEN = /* glsl */ `${HEADER}
layout(location = 0) in vec2 aCorner;
out vec2 vUv;
void main() { vUv = aCorner * 0.5 + 0.5; gl_Position = vec4(aCorner, 0.0, 1.0); }
`;

// ── Bloom and the final picture ──
const DOWN_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uThreshold; // > 0 on the first step only
void main() {
  vec3 a = texture(uSource, vUv + uTexel * vec2(-2, -2)).rgb, b = texture(uSource, vUv + uTexel * vec2(0, -2)).rgb,
       c = texture(uSource, vUv + uTexel * vec2(2, -2)).rgb, d = texture(uSource, vUv + uTexel * vec2(-1, -1)).rgb,
       e = texture(uSource, vUv + uTexel * vec2(1, -1)).rgb, f = texture(uSource, vUv + uTexel * vec2(-2, 0)).rgb,
       g = texture(uSource, vUv).rgb, h = texture(uSource, vUv + uTexel * vec2(2, 0)).rgb,
       i = texture(uSource, vUv + uTexel * vec2(-1, 1)).rgb, j = texture(uSource, vUv + uTexel * vec2(1, 1)).rgb,
       k = texture(uSource, vUv + uTexel * vec2(-2, 2)).rgb, l = texture(uSource, vUv + uTexel * vec2(0, 2)).rgb,
       m = texture(uSource, vUv + uTexel * vec2(2, 2)).rgb;
  vec3 color = (d + e + i + j) * 0.125 + (a + c + k + m) * 0.03125 + (b + f + h + l) * 0.0625 + g * 0.125;
  if (any(isnan(color)) || any(isinf(color))) color = vec3(0.0);
  if (uThreshold > 0.0) {
    float bright = max(color.r, max(color.g, color.b));
    float soft = clamp(bright - uThreshold + 0.5, 0.0, 1.0);
    soft = soft * soft * 0.5;
    color *= max(soft, bright - uThreshold) / max(bright, 1e-4);
  }
  outColor = vec4(color, 1.0);
}
`;

const UP_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
void main() {
  vec3 c = texture(uSource, vUv).rgb * 4.0;
  c += (texture(uSource, vUv + uTexel * vec2(-1, 0)).rgb + texture(uSource, vUv + uTexel * vec2(1, 0)).rgb
      + texture(uSource, vUv + uTexel * vec2(0, -1)).rgb + texture(uSource, vUv + uTexel * vec2(0, 1)).rgb) * 2.0;
  c += texture(uSource, vUv + uTexel * vec2(-1, -1)).rgb + texture(uSource, vUv + uTexel * vec2(1, -1)).rgb
     + texture(uSource, vUv + uTexel * vec2(-1, 1)).rgb + texture(uSource, vUv + uTexel * vec2(1, 1)).rgb;
  outColor = vec4(c / 16.0, 1.0);
}
`;

const COMPOSITE_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uExposure, uBloomStrength;
uniform float uDarkening; // 1: the page multiplies this, so what is lit here darkens the sky
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec3 scene = texture(uScene, vUv).rgb;
  vec3 bloom = texture(uBloom, vUv).rgb;
  if (any(isnan(scene)) || any(isinf(scene))) scene = vec3(0.0);
  if (any(isnan(bloom)) || any(isinf(bloom))) bloom = vec3(0.0);
  vec3 energy = (scene + bloom * uBloomStrength) * uExposure;
  // light rolls off through ACES
  vec3 color = aces(energy);
  color = pow(color, vec3(1.0 / 2.2));
  outColor = vec4(uDarkening > 0.5 ? 1.0 - max(color, 0.0) : max(color, 0.0), 1.0);
}
`;

interface Target {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

/** The most pixels the intro draws at, a 4K screen's: its full-screen passes
 * then cost no more however big the screen is, and a bigger one shows the
 * picture scaled up, which its soft light hardly shows. */
const SCREEN_PIXELS = 3840 * 2160;

/** Device pixels per CSS pixel for a `width` × `height` window on a display of
 * `devicePixelRatio`: the display's, up to 2, within SCREEN_PIXELS. */
export function pixelRatio(width: number, height: number, devicePixelRatio: number): number {
  return Math.min(2, devicePixelRatio || 1, Math.sqrt(SCREEN_PIXELS / (width * height)));
}

/** The intro's programs, by name, and what each is linked from. */
const PROGRAMS = {
  grains: [GRAIN_VERTEX, GRAIN_FRAGMENT],
  down: [FULLSCREEN, DOWN_FRAGMENT],
  up: [FULLSCREEN, UP_FRAGMENT],
  composite: [FULLSCREEN, COMPOSITE_FRAGMENT],
} as const;
type Program = keyof typeof PROGRAMS;

/** How a pass lays what it draws over what is there: in its place, or adding its light. */
type Blend = "replace" | "add";

/** The targets the picture is drawn through, each the size `resize` gives it: the picture, in HDR,
 * and its bloom, down to a few pixels, each half the one before. */
interface Targets {
  scene: Target;
  bloom: Target[];
}

interface Uniforms {
  [name: string]: number | readonly number[];
}

export class Renderer {
  gl: WebGL2RenderingContext;
  private linked: Record<Program, WebGLProgram>;
  private grainVao: WebGLVertexArrayObject;
  private grainBuffer: WebGLBuffer;
  private targets?: Targets;
  private screenVao: WebGLVertexArrayObject;
  private float: boolean;
  private locations = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  width = 0;
  height = 0;
  ratio = 1;

  /** Whether every program has compiled: until then, nothing draws, and nothing waits. */
  ready(): boolean {
    if (this.done) return true;
    const parallel = this.parallel;
    if (
      parallel &&
      !this.programs.every((p) => this.gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))
    )
      return false;
    for (const p of this.programs)
      if (!this.gl.getProgramParameter(p, this.gl.LINK_STATUS)) {
        const logs = this.shaders.map((shader) => this.gl.getShaderInfoLog(shader)).filter(Boolean);
        throw new Error(`${this.gl.getProgramInfoLog(p)}\n${logs.join("\n")}`);
      }
    this.done = true;
    return true;
  }
  private programs: WebGLProgram[] = [];
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  private shaders: WebGLShader[] = [];
  private done = false;

  constructor(private canvas: HTMLCanvasElement) {
    // Opaque: the page adds its light to what is behind it (plus-lighter). A GPU that only
    // draws in software (a VM without one) gives no context: it couldn't play the intro at more
    // than a few frames a second, so the first open begins at its cards instead.
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      failIfMajorPerformanceCaveat: true,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error("WebGL2 is unavailable");
    this.gl = gl;
    this.float = !!gl.getExtension("EXT_color_buffer_float");
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    gl.getExtension("OES_texture_float_linear");
    const linked: Partial<Record<Program, WebGLProgram>> = {};
    for (const [name, [vertex, fragment]] of Object.entries(PROGRAMS))
      linked[name as Program] = this.link(vertex, fragment);
    this.linked = linked as Record<Program, WebGLProgram>;

    // a quad, two triangles, for full-screen passes
    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    this.screenVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.screenVao);
    const cornerBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.grainVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.grainVao);
    this.grainBuffer = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, GRAIN_FLOATS * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, GRAIN_FLOATS * 4, 16);
    gl.bindVertexArray(null);
  }

  /** Sizes the canvas for a `width` × `height` window (CSS px) on a display of `devicePixelRatio`. */
  resize(width: number, height: number, devicePixelRatio: number) {
    const ratio = pixelRatio(width, height, devicePixelRatio);
    if (width === this.width && height === this.height && ratio === this.ratio) return;
    this.width = width;
    this.height = height;
    this.ratio = ratio;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (this.targets)
      for (const target of [this.targets.scene, ...this.targets.bloom]) {
        this.gl.deleteFramebuffer(target.framebuffer);
        this.gl.deleteTexture(target.texture);
      }
    const bloom: Target[] = [];
    let cw = Math.ceil(w / 2);
    let ch = Math.ceil(h / 2);
    for (let i = 0; i < 6 && cw > 8 && ch > 8; i++) {
      bloom.push(this.target(cw, ch));
      cw = Math.ceil(cw / 2);
      ch = Math.ceil(ch / 2);
    }
    this.targets = { scene: this.target(w, h), bloom };
  }

  /** Lets the GPU have back everything the intro held. */
  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  /** Shows nothing: the canvas black, which the page adds to the sky as nothing; or `white`,
   * which the page multiplies the sky by as nothing, as it does under a light theme's card. */
  blank(white: boolean) {
    const gl = this.gl;
    this.bind(null);
    gl.clearColor(white ? 1 : 0, white ? 1 : 0, white ? 1 : 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  render(grains: GrainFrame) {
    const targets = this.targets;
    if (!this.ready() || !targets) return;
    const gl = this.gl;
    const { scene, bloom } = targets;
    gl.disable(gl.DEPTH_TEST);

    // ── the particles, in HDR ──
    this.bind(scene);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.use("grains", scene, "add", {
      uResolution: [this.width, this.height],
      uRatio: this.ratio,
      uTime: grains.time,
      uInk: grains.ink,
      uGlint: grains.glint,
      uInkWas: grains.inkWas,
      uGlintWas: grains.glintWas,
      uWave: grains.wave,
      uDarkening: grains.darkening ? 1 : 0,
    });
    gl.bindVertexArray(this.grainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, grains.data, gl.STREAM_DRAW);
    gl.drawArrays(gl.POINTS, 0, grains.data.length / GRAIN_FLOATS);

    // ── bloom: down the chain, then back up, adding as it goes ──
    let source = scene;
    bloom.forEach((level, index) => {
      this.use("down", level, "replace", {
        uSource: 0,
        uTexel: [1 / source.width, 1 / source.height],
        uThreshold: index === 0 ? THRESHOLD : 0,
      });
      this.texture(0, source.texture);
      this.drawScreen();
      source = level;
    });
    for (let i = bloom.length - 1; i > 0; i--) {
      const from = bloom[i] as Target;
      this.use("up", bloom[i - 1] as Target, "add", {
        uSource: 0,
        uTexel: [1 / from.width, 1 / from.height],
      });
      this.texture(0, from.texture);
      this.drawScreen();
    }

    // ── the final picture ──
    this.use("composite", null, "replace", {
      uScene: 0,
      uBloom: 1,
      uExposure: EXPOSURE,
      uBloomStrength: BLOOM,
      uDarkening: grains.darkening ? 1 : 0,
    });
    this.texture(0, scene.texture);
    this.texture(1, (bloom[0] as Target).texture);
    this.drawScreen();
  }

  private drawScreen() {
    const gl = this.gl;
    gl.bindVertexArray(this.screenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** Draws with `program` from here on: into `target` (null, the canvas), blending as `blend` says,
   * with `uniforms`. */
  private use(program: Program, target: Target | null, blend: Blend, uniforms: Uniforms) {
    this.bind(target);
    this.blend(blend);
    this.prepare(this.linked[program], uniforms);
  }

  /** The framebuffer bound, and the blending set, so that a pass drawing where the one before did
   * doesn't bind it again. */
  private bound?: WebGLFramebuffer | null;
  private blending?: Blend;

  /** Draws into `target`, or the canvas's own buffer. */
  private bind(target: Target | null) {
    const gl = this.gl;
    const framebuffer = target?.framebuffer ?? null;
    if (framebuffer !== this.bound) gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    this.bound = framebuffer;
    gl.viewport(0, 0, target?.width ?? this.canvas.width, target?.height ?? this.canvas.height);
  }

  private blend(blend: Blend) {
    if (blend === this.blending) return;
    this.blending = blend;
    const gl = this.gl;
    if (blend === "replace") return gl.disable(gl.BLEND);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
  }

  private texture(unit: number, texture: WebGLTexture | null) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  private target(width: number, height: number): Target {
    const gl = this.gl;
    const texture = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (this.float)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer() as WebGLFramebuffer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    this.bound = framebuffer;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { framebuffer, texture, width, height };
  }

  private link(vertex: string, fragment: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type) as WebGLShader;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      this.shaders.push(shader);
      return shader;
    };
    const program = gl.createProgram() as WebGLProgram;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    this.programs.push(program);
    return program;
  }

  private current?: WebGLProgram;

  /** Uses `program` and sets the uniforms it has; numbers are floats unless named as ints. */
  private prepare(program: WebGLProgram, uniforms: Uniforms) {
    const gl = this.gl;
    if (this.current !== program) {
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
      gl.useProgram(program);
      this.current = program;
    }
    let cache = this.locations.get(program);
    if (!cache) {
      cache = new Map();
      this.locations.set(program, cache);
    }
    for (const name in uniforms) {
      const value = uniforms[name];
      if (value === undefined) continue;
      let location = cache.get(name);
      if (location === undefined) {
        location = gl.getUniformLocation(program, name);
        cache.set(name, location);
      }
      if (!location) continue;
      if (typeof value === "number") {
        if (INTS.has(name)) gl.uniform1i(location, value);
        else gl.uniform1f(location, value);
      } else if (value.length === 2) gl.uniform2fv(location, value as Float32List);
      else if (value.length === 3) gl.uniform3fv(location, value as Float32List);
    }
  }
}

const INTS = new Set(["uSource", "uScene", "uBloom"]);
