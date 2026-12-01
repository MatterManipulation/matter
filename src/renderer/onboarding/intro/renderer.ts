// The intro's renderer: WebGL2, in HDR. Stars are simulated in the vertex shader from fixed
// attributes and the director's uniforms; gas and nebulae render at half size and are added in;
// Matter's particles come from the director each frame; light builds past white and rolls off
// through ACES, with bloom.

import { GRAIN_FLOATS } from "../../particles/grains.ts";

export type Lin = readonly [number, number, number];

/** What an effect quad draws. */
export const SHAPE = {
  star: 0,
  haze: 1,
  ring: 2,
  rays: 3,
  disc: 4,
  beam: 6,
  cone: 7,
  face: 8,
  /** A soft glow with a brighter heart, whiter as `extra` goes to 1. */
  glow: 9,
  /** A planet lit by its star: lit toward the quad's turned +x, tilted toward the viewer by
   * `extra` (−1, lit from behind it: a crescent; 1, from in front: full). Its `wobble`, when not
   * 0, draws bands of cloud, whose axis is turned by `wobble` − 1 from that +x. */
  planet: 15,
  /** The near half of a planet's rings (the quad's turned +y; turned half a circle, the far half):
   * bands with a gap between them, which show as it comes close, and the planet's shadow across
   * them, toward `extra` from the quad's +x. */
  rings: 16,
  /** A moon: lit as a planet is, its `wobble` the turn of a cratered face that shows close up. */
  moon: 17,
} as const;

const QUAD_FLOATS = 12;

/** Effect quads for one pass, filled by the director each frame. */
export class Layer {
  data = new Float32Array(1024 * QUAD_FLOATS);
  count = 0;
  /** `size` is the quad's full width in CSS px; `aspect` scales its height. */
  put(
    shape: number,
    x: number,
    y: number,
    size: number,
    color: Lin,
    intensity: number,
    aspect = 1,
    angle = 0,
    extra = 0,
    /** How much a ring bends and breaks up around its circumference (0–1); its
     * angle picks which pattern. */
    wobble = 0,
  ) {
    if (!(intensity > 0.001) || !(size > 0)) return;
    if ((this.count + 1) * QUAD_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const d = this.data;
    const o = this.count * QUAD_FLOATS;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = size / 2;
    d[o + 3] = aspect;
    d[o + 4] = angle;
    d[o + 5] = color[0];
    d[o + 6] = color[1];
    d[o + 7] = color[2];
    d[o + 8] = intensity;
    d[o + 9] = shape;
    d[o + 10] = extra;
    d[o + 11] = wobble;
    this.count++;
  }
  clear() {
    this.count = 0;
  }
  /** Dims every quad put so far by `k`. */
  fade(k: number) {
    for (let i = 0; i < this.count; i++)
      this.data[i * QUAD_FLOATS + 8] = (this.data[i * QUAD_FLOATS + 8] ?? 0) * k;
  }
}

/** The stars' fixed attributes, three vec4s each. */
export const STAR_FLOATS = 12;

interface Uniforms {
  [name: string]: number | readonly number[] | Float32Array;
}

export interface Frame {
  /** Uniforms shared by the star, gas and nebula programs. */
  scene: Uniforms;
  layers: { back: Layer; hole: Layer; front: Layer; top: Layer };
  /** Whether the dust lanes darken the galaxy this frame. */
  dust: number;
  post: {
    exposure: number;
    bloom: number;
    /** How bright light must be to bloom; 0.9 unless given. */
    threshold?: number;
    chroma: number;
    /** Up to four ripples: x, y (CSS px), radius (px), strength. */
    ripples: readonly number[];
    /** A black hole's horizon, x, y and radius (CSS px), kept clear of bloom; radius 0 when none. */
    shadow: readonly number[];
    grain: number;
    time: number;
  };
  /** Draw the simulated gas, nebulae and effects of the tour this frame. */
  touring: boolean;
  /** Draw the simulated stars: through the tour, and while the line they become lasts. */
  stars: boolean;
  /** Whether anything soft shows: the nebulae or the gas. */
  soft: boolean;
  /** Whether a black hole bends light this frame, so its lensed images are drawn. */
  lensing: boolean;
  /** Whether the cloud a star forms in is drawn this frame, as a volume. */
  volume: boolean;
  /** How much of its budget each way it is drawn at: less while the view is inside it, when it is
   * all soft and fills the window, the dearest it ever is. */
  volumeFit?: number;
  /** The star's light breaking through the cloud in rays: where it is (CSS px), how far its
   * glow reaches (px), how strong, its colour; null when it doesn't. */
  shafts: { x: number; y: number; radius: number; strength: number; color: Lin } | null;
  /** Matter's particles, and how they show this frame. */
  grains: GrainFrame | null;
}

/** Matter's particles this frame, GRAIN_FLOATS each. */
export interface GrainFrame {
  data: Float32Array;
  /** The view moving in on one of them: where it was and where it is now (CSS px), how far the view has moved in. */
  from: readonly [number, number];
  to: readonly [number, number];
  zoom: number;
  time: number;
  ink: Lin;
  glint: Lin;
  /** How much of them shows, as the view moves in. */
  fade: number;
  /** On a light sky, they darken it. */
  darkening: boolean;
  /** The colours they are leaving, and how far across the screen the new ones have come (0-1). */
  inkWas: Lin;
  glintWas: Lin;
  wave: number;
}

const HEADER = "#version 300 es\nprecision highp float;\nprecision highp int;\n";

// ── Shared GLSL: the camera, noise ──
const CAMERA = /* glsl */ `
uniform vec2 uCentre;
uniform float uUnit;
uniform vec4 uCamera; // elevation, azimuth, roll, perspective
uniform float uLens;  // the black hole's Einstein radius, in the box's units
uniform float uHole;  // its horizon's radius, in the box's units

// world (x right, y up, z toward the near side of a disk) → camera (x right, y down, depth toward the viewer)
vec3 toCamera(vec3 w) {
  float ca = cos(uCamera.y), sa = sin(uCamera.y);
  vec3 q = vec3(w.x * ca + w.z * sa, w.y, -w.x * sa + w.z * ca);
  float se = sin(uCamera.x), ce = cos(uCamera.x);
  float X = q.x, Y = q.z * se - q.y * ce, D = q.z * ce + q.y * se;
  float cr = cos(uCamera.z), sr = sin(uCamera.z);
  return vec3(X * cr - Y * sr, X * sr + Y * cr, D);
}
float perspective(float depth) { return 1.0 / max(0.25, 1.0 - uCamera.w * depth); }
`;

const NOISE = /* glsl */ `
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  for (int i = 0; i < 6; i++) {
    float band = 1.0 - smoothstep(0.25, 0.75, footprint);
    v += a * mix(0.5, noise(p), band);
    p = p * 2.03 + vec2(1.7, 9.2);
    footprint *= 2.03;
    a *= 0.5;
  }
  return v;
}
// thin threads where the noise crosses its middle, as filaments in a nebula
float ridged(vec2 p) {
  float v = 0.0, a = 0.55;
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  for (int i = 0; i < 4; i++) {
    float band = 1.0 - smoothstep(0.25, 0.75, footprint);
    float ridge = 1.0 - abs(2.0 * noise(p) - 1.0);
    v += a * mix(0.5, ridge * ridge, band);
    p = p * 2.07 + vec2(3.1, 5.7);
    footprint *= 2.07;
    a *= 0.5;
  }
  return v;
}
`;

// ── Stars and gas: every body's place, simulated ──
const BODIES_VERTEX = /* glsl */ `${HEADER}
layout(location = 0) in vec4 aA; // s, lane, depth, speed
layout(location = 1) in vec4 aB; // size, b, phase, kind (0 arm, 1 disk, 2 bulge)
layout(location = 2) in vec4 aC; // role (0 plain, 1 jet, 2 infall, 3 nebula, 4 companion), tint, nebula ink, condense
${CAMERA}
uniform vec2 uResolution;
uniform float uRatio;
uniform float uClock, uT, uU;
uniform int uForm, uWas; // 0 cloud, 1 pulsar, 2 black hole, 3 galaxy
uniform float uGathering, uSpin, uPull, uGrown, uIgnite, uImplode, uBlast, uChange;
uniform float uScale, uDetail, uRising, uDawn, uCloudy;
uniform float uSide;  // -1 behind the lens plane only, 1 in front only, 0 both
uniform float uImage; // 1 the primary image, -1 the lensed secondary image
uniform int uGas;
uniform vec3 uAccent[5];
uniform vec3 uWarm;
uniform vec3 uPink;

out vec3 vColor;
out float vIntensity;
flat out int vShape;

float s, lane, depthJ, speed, size, bright, phase;
int kind, role;

struct Place { vec3 p; float l; float fade; };

float frac(float v) { return v - floor(v); }
float easeOut(float k) { k = clamp(k, 0.0, 1.0); return 1.0 - pow(1.0 - k, 3.0); }
float easeIn(float k) { k = clamp(k, 0.0, 1.0); return k * k * k; }
float easeInOut(float k) { k = clamp(k, 0.0, 1.0); return k * k * k * (10.0 + k * (-15.0 + 6.0 * k)); }
// a stream's visibility, zero-slope at both ends, so nothing pops where it wraps
float cycleFade(float x, float arrive, float leave) { return smoothstep(0.0, arrive, x) * (1.0 - smoothstep(1.0 - leave, 1.0, x)); }
vec3 spinY(vec3 p, float a) { float c = cos(a), q = sin(a); return vec3(p.x * c - p.z * q, p.y, p.x * q + p.z * c); }
vec3 sphere(float up, float around) { float across = sqrt(max(0.0, 1.0 - up * up)); return vec3(across * cos(around), up, across * sin(around)); }

float armFade(float t) { return cycleFade(frac(s + t * 0.015 * speed), 0.06, 0.14); }

// The cloud a star forms from: lumpy and drifting; then falling in, slowly and then all at once,
// turning faster as it shrinks and flattening into a disk, its core heating until it shines.
// The fall is eased at both ends: it gathers pace, then settles into a disk that
// its own spin holds up. Inner matter falls first.
Place cloudAt(float c) {
  float lump = 1.0 + 0.4 * sin(phase * 3.0 + lane * 5.0) * sin(phase * 1.7);
  float r0 = (0.3 + 1.2 * sqrt(s)) * lump;
  float fall = easeInOut(clamp(c * 1.25 - s * 0.25, 0.0, 1.0));
  float r = r0 * mix(1.0, 0.07 + 0.11 * s, fall);
  // spinning up as it shrinks, as a skater pulling in her arms
  float around = phase + uClock * 0.05 + 2.6 * fall * fall + 1.4 * fall * (1.0 - s);
  vec3 p = r * sphere(lane, around);
  p.y *= mix(0.6, 0.3, fall);
  float drift = 0.05 * (1.0 - fall);
  p += drift * vec3(sin(uClock * 0.25 + phase * 7.0), 0.5 * sin(uClock * 0.18 + phase * 3.0), cos(uClock * 0.21 + phase * 5.0));
  return Place(p, 0.06 + 0.3 * fall + 0.5 * pow(fall, 3.0), 1.0);
}

// The pulsar the star leaves, its beams sweeping as it spins and its field a whole shell of loops:
// the story's own, drawn large. The mark's, drawn small in a header, is a still beacon.
Place pulsarAt() {
  float tilt = 1.15;
  vec3 m = vec3(sin(tilt) * cos(uSpin), cos(tilt), sin(tilt) * sin(uSpin));
  float across = length(vec2(m.y, m.x));
  vec3 e1 = vec3(m.y / across, -m.x / across, 0.0);
  vec3 e2 = cross(m, e1);
  vec3 p; float l; float fade = 1.0;
  if (bright < 0.12) {
    float r = 0.05 * sqrt(s);
    p = m * (r * lane) + e1 * (r * cos(phase)) + e2 * (r * sin(phase));
    l = 1.0;
  } else if (bright < 0.52) {
    float d = frac(s + uClock * 0.55 * speed);
    float distance = 0.07 + d;
    float spread = 0.035 * distance;
    p = m * ((lane > 0.0 ? 1.0 : -1.0) * distance) + e1 * (spread * cos(phase)) + e2 * (spread * sin(phase));
    l = 0.25 + 0.8 * (1.0 - d);
    fade = cycleFade(d, 0.05, 0.25);
  } else {
    float th = 3.14159265 * frac(s + uClock * 0.12 * speed);
    float r = 0.48 * (0.55 + 0.45 * abs(lane)) * sin(th) * sin(th);
    p = m * (r * cos(th)) + e1 * (r * sin(th) * cos(phase)) + e2 * (r * sin(th) * sin(phase));
    l = 0.22 + 0.35 * sin(th);
  }
  return Place(p, min(1.0, l), fade);
}

// What the supernova left around the pulsar: a slowly turning shell of wisps, drawn in as it feeds.
Place nebulaAt() {
  float wisp = 1.0 + 0.2 * sin(phase * 5.0 + lane * 9.0 + uClock * 0.35);
  float r = (0.4 + 0.34 * sqrt(s)) * wisp * uGrown * (1.0 - 0.3 * uPull);
  vec3 p = r * sphere(lane, phase + uClock * 0.06 + uPull * 1.6);
  p.y *= 0.85;
  return Place(p, 0.1 + 0.2 * bright + 0.25 * uPull, 0.6);
}

// The black hole's disk; the bending of its light is the lens's, in projection.
Place blackHoleAt() {
  float cycle = s + uClock * 0.045 * speed;
  float k = frac(cycle);
  float r = 3.1 - 1.85 * k;
  // the orbital speed, 2.4 / r^1.5, summed along the fall (as nucleus-streams turns it)
  float factor = 4.8 / (1.85 * 0.045);
  float th = phase + floor(cycle) * factor * (inversesqrt(1.25) - inversesqrt(3.1)) + factor * (inversesqrt(r) - inversesqrt(3.1));
  vec3 p = vec3(r * cos(th), lane * 0.05 * r, r * sin(th)) * 0.26;
  // the side coming toward the viewer is brighter; near the horizon, it reddens and dims
  float l = min(1.0, (0.3 + 0.8 * (1.25 / r)) * (0.7 + 0.45 * max(0.0, cos(th))));
  return Place(p, l, cycleFade(k, 0.1, 0.08));
}
Place jetAt() {
  float d = frac(s + uClock * 0.5 * speed);
  float reach = 0.1 + d * 1.3;
  float spread = 0.01 + 0.05 * d;
  float twist = phase + uClock * 2.5 + d * 6.0;
  return Place(vec3(spread * cos(twist), (lane > 0.0 ? 1.0 : -1.0) * reach, spread * sin(twist)), 0.35 + 0.65 * (1.0 - d),
    cycleFade(d, 0.08, 0.4));
}
Place infallAt() {
  float k = frac(s + uClock * 0.07 * speed);
  float r = mix(6.0, 1.4, pow(k, 0.7));
  float th = phase + 7.0 * k * k + uClock * 0.25;
  vec3 p = vec3(r * cos(th), lane * 0.9 * pow(1.0 - k, 2.0) * 3.0, r * sin(th)) * 0.26;
  return Place(p, 0.15 + 0.6 * k, cycleFade(k, 0.2, 0.12));
}

// The galaxy: on the mark's arms, which turn as one, with a disk the mark has no room for.
Place galaxyAt() {
  if (role == 4) {
    // a small companion at the end of one arm
    float at = 1.1;
    float th = log(at / 0.12) / 0.42 + 0.3 + uClock * 0.3;
    float r = 0.085 * pow(s, 1.6);
    vec3 p = vec3(at * cos(th), 0.0, at * sin(th)) + r * sphere(lane, phase);
    return Place(p, 0.5 + 0.45 * (1.0 - s), 1.0);
  }
  if (kind == 2) {
    float r = 0.01 + 0.14 * pow(s, 1.8);
    vec3 p = r * sphere(lane, phase + uClock * (0.35 / (r + 0.25)));
    p.y *= 0.6;
    return Place(p, 0.7 + 0.3 * bright, 1.0);
  }
  if (kind == 1) {
    float r = 0.1 + 0.98 * pow(s, 0.8);
    float th = (lane > 0.0 ? 0.0 : 3.14159265) + log(r / 0.12) / 0.42 + depthJ * 1.6 + uClock * 0.3;
    return Place(vec3(r * cos(th), (bright - 0.5) * 0.02, r * sin(th)), 0.08 + 0.4 * (1.0 - r), 1.0);
  }
  float k = frac(s + uClock * 0.015 * speed);
  float r = 0.12 + 0.88 * k;
  float wind = log(r / 0.12) / 0.42;
  // most stars on the arm's spine; the arm widens as it goes out
  float across = depthJ * 0.5 * (0.5 + 0.8 * r);
  float l = (0.2 + 0.8 * (1.0 - r) * (0.55 + 0.45 * bright)) * (0.5 + 0.5 * exp(-depthJ * depthJ * 2.5));
  // stars gather in clouds along the arm
  float clouds = pow(0.5 + 0.5 * sin(wind * 7.0 + (lane > 0.0 ? 0.0 : 2.3)) * cos(wind * 3.1 + 1.0), 2.0);
  l *= 0.55 + 0.9 * clouds;
  // a few feather off it in short spurs, wound looser than the arm
  if (bright > 0.72 && r > 0.25) {
    float band = 1.0 / 7.0;
    float offset = fract(phase * 3.1) * band;
    float base = floor((r - offset) / band) * band + offset;
    float along = (r - base) / band;
    wind = log(base / 0.12) / 0.42 + (r - base) * 0.8;
    across = depthJ * 0.1;
    l *= 1.1 * (1.0 - along);
  }
  float th = (lane > 0.0 ? 0.0 : 3.14159265) + wind + across + uClock * 0.3;
  return Place(vec3(r * cos(th), (bright - 0.5) * 0.03 * (1.0 - r), r * sin(th)), l, armFade(uClock));
}

Place formAt(int form) {
  if (form == 0) return cloudAt(uGathering);
  if (form == 1) {
    if (role == 3) return nebulaAt();
    return pulsarAt();
  }
  if (form == 2) {
    if (role == 1) return jetAt();
    if (role == 2) return infallAt();
    return blackHoleAt();
  }
  return galaxyAt();
}

Place between(Place a, Place b, float k) {
  float wa = (1.0 - k) * a.fade;
  float wb = k * b.fade;
  float seen = wa + wb;
  float d = max(seen, 1e-5);
  vec3 p = spinY((a.p * wa + b.p * wb) / d, 0.9 * sin(3.14159265 * k));
  return Place(p, (a.l * wa + b.l * wb) / d, seen);
}

void main() {
  s = aA.x; lane = aA.y; depthJ = aA.z; speed = aA.w;
  size = aB.x; bright = aB.y; phase = aB.z; kind = int(aB.w + 0.5);
  role = int(aC.x + 0.5);
  int tint = int(aC.y + 0.5);
  float nebulaPink = aC.z;
  float condense = aC.w;

  Place to = formAt(uForm);
  Place at = to;
  float k = 1.0, show = 1.0, blast = -1.0;
  bool changing = uWas != uForm && uU < 5.0;
  if (changing) {
    Place from = formAt(uWas);
    if (uForm == 1) {
      if (bright < 0.12) { k = easeOut(uU / 0.8); at = between(from, to, k); }
      else if (role == 3) { k = easeOut((uU - s * 0.05) / 2.2); at = between(from, to, k); }
      else if (uU < uBlast) {
        // the rest of the star is blown out in a glowing shell, cooling as it goes
        // its matter breaks into fingers as it ploughs into what the star shed before
        float fingers = 0.5 + 0.5 * sin(phase * 5.0 + lane * 7.0) * sin(phase * 3.0 - lane * 4.0);
        float reach = (0.25 + 1.5 * (0.55 + 0.45 * s)) * easeOut(uU / 1.5) * (0.82 + 0.36 * fingers * fingers * fingers);
        at = Place(reach * sphere(lane, phase) * vec3(1.0, 0.92, 1.0), 1.0, 1.0);
        k = 0.0; show = pow(1.0 - uU / uBlast, 1.4) * mix(0.004, 0.16, smoothstep(0.0, 0.7, uU)) * (0.3 + 0.7 * s * s); blast = uU;
      } else { show = clamp((uU - uBlast) / 1.2, 0.0, 1.0); }
    } else if (uForm == 2) {
      if (role == 3) { k = easeInOut((uU - 0.1 - clamp(length(to.p) / 0.9, 0.0, 1.0) * 0.8) / 2.4); at = between(from, to, k); }
      else if (role == 1) { show = clamp((uU - 1.4) / 0.9, 0.0, 1.0); at = to; }
      else if (bright >= 0.52) {
        // the field's matter isn't swallowed: it swirls straight into the new disk
        k = easeOut((uU - 0.1 - s * 1.2) / 2.4);
        at = between(from, Place(spinY(to.p, -(1.0 - k) * 1.6), to.l, to.fade), k);
      } else if (uU < uImplode) {
        // the star and its beams fall in on themselves
        float left = 1.0 - easeIn(uU / uImplode);
        at = Place(from.p * left, min(1.0, from.l + 0.6 * (1.0 - left)), from.fade);
        k = 0.0; show = clamp(left / 0.08, 0.0, 1.0);
      } else {
        // what fell in is gone; more of the disk falls in from far out
        k = easeOut((uU - uImplode * 0.6 - s * 1.4) / 2.0);
        at = Place(spinY(to.p, -(1.0 - k) * 2.4) * mix(3.0, 1.0, k), to.l, to.fade);
        show = k;
      }
    } else if (uForm == 3) {
      k = easeInOut((uU - clamp(length(to.p.xz), 0.0, 1.0) * 0.9) / uChange);
      at = between(from, to, k);
      // the black hole's jets go out with it, rather than trailing across the galaxy as it forms
      if (role == 1 && uWas == 2) show = mix(1.0 - smoothstep(0.0, 0.8, uU), 1.0, k);
    }
  } else if (uForm == 2 && role == 1) show = clamp((uU - 1.4) / 0.9, 0.0, 1.0);

  // the cloud's matter: what didn't fall into the star is blown out by its light and wind once it shines
  if (uForm == 0 && uT > uIgnite) {
    float blown = easeOut((uT - uIgnite) / 2.2);
    at.p *= 1.0 + 3.0 * blown;
    show *= pow(1.0 - blown, 2.0);
  }
  // what reaches the heart falls into the star, out of sight
  float accreted = uForm == 0 ? 1.0 - smoothstep(0.12, 0.5, length(to.p)) : 0.0;

  float galaxy = mix(uWas == 3 ? 1.0 : 0.0, uForm == 3 ? 1.0 : 0.0, k);
  float hole = mix(uWas == 2 ? 1.0 : 0.0, uForm == 2 ? 1.0 : 0.0, k);
  bool knot = kind == 0 && bright > 0.975;

  // ── into the camera; light behind the black hole bends around it ──
  vec3 c = toCamera(at.p);
  float magnified = 1.0;
  // a body bends more the further behind the lens it is, so nothing jumps crossing its plane
  float lens = uLens * sqrt(smoothstep(0.0, 0.08, -c.z));
  if (lens > 1e-5) {
    float beta = max(length(c.xy), 1e-4);
    float u = beta / lens;
    float gain = (u * u + 2.0) / (u * sqrt(u * u + 4.0)) / 2.0;
    if (uImage < 0.0) {
      c.xy *= (beta - sqrt(beta * beta + 4.0 * lens * lens)) / 2.0 / beta;
      magnified = clamp(gain - 0.5, 0.0, 4.0);
    } else {
      c.xy *= (beta + sqrt(beta * beta + 4.0 * lens * lens)) / 2.0 / beta;
      magnified = clamp(gain + 0.5, 0.0, 4.0);
    }
  } else if (uImage < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (uSide != 0.0 && (c.z < 0.0 ? -1.0 : 1.0) != uSide) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float near = perspective(c.z);
  vec2 screen = uCentre + uUnit * near * c.xy;

  // ── how it looks ──
  float px, intensity;
  vec3 color;
  int shape = 0;
  float l = at.l;
  vec3 ramp = l < 0.25 ? mix(uAccent[0], uAccent[1], l / 0.25) : l < 0.5 ? mix(uAccent[1], uAccent[2], (l - 0.25) / 0.25)
    : l < 0.75 ? mix(uAccent[2], uAccent[3], (l - 0.5) / 0.25) : mix(uAccent[3], uAccent[4], (l - 0.75) / 0.25);
  if (uGas == 1) {
    shape = 1;
    float bulge = kind == 2 ? galaxy : 0.0;
    bool nebula = role == 3 && (uForm == 1 || (uWas == 1 && k < 0.5));
    float cloud = uForm == 0 ? 1.0 - uGathering * uGathering : 0.0;
    px = uUnit * (0.08 + 0.1 * size) * mix(1.0, 1.3, bulge) * (nebula ? 0.8 : 1.0) * mix(1.0, 2.6, cloud) * near;
    intensity = (0.03 + 0.05 * l) * mix(1.0, 0.75, bulge) * at.fade * show * mix(1.0, 0.3, cloud) * uDawn * uDetail;
    color = blast >= 0.0 ? (blast < 0.6 ? uAccent[3] : uPink)
      : nebula || cloud > 0.2 ? (nebulaPink > 0.5 ? (cloud > 0.2 ? uWarm : uPink) : uAccent[2])
      : bulge > 0.5 ? uWarm : uAccent[2];
    intensity *= 1.6;
    // the remnant's threads are the nebula's to draw; these only soften them
    if (nebula) intensity *= 0.4;
    if (blast >= 0.0) intensity *= 0.3;
    if (changing && k > 0.0 && k < 1.0) intensity *= mix(1.0, 0.25, sin(3.14159265 * k));
    // the cloud is thin and dark; its glow is the nebula's and the core's
    // the cloud's gas is the volume's to draw
    if (uForm == 0) intensity = 0.0;
    // falling matter and jets are threads, not clouds
    if (role == 2) intensity *= 1.0 - hole;
    // gas doesn't follow a pulsar's beams or a black hole's jets: they are thin
    float pulsarGas = mix(uWas == 1 ? 1.0 : 0.0, uForm == 1 ? 1.0 : 0.0, k);
    if (role != 3) intensity *= mix(1.0, 0.06, pulsarGas);
    if (role == 1) intensity *= mix(1.0, 0.25, hole);
    px *= mix(1.0, 0.55, galaxy);
    intensity *= mix(1.0, 0.3, galaxy);
    // the disk is thin, nearly edge on: its gas in fine wisps, so its near side crosses the shadow as a band
    px *= mix(1.0, 0.45, hole);
  } else {
    px = uUnit * 0.05 * (0.35 + 0.55 * size) * (1.0 + 0.25 * clamp(c.z, -1.0, 1.0)) * mix(1.0, kind == 2 ? 0.9 : knot ? 2.2 : 1.0, galaxy) * uScale * near;
    intensity = (0.2 + 0.7 * l) * mix(1.0, kind == 1 ? 0.75 : kind == 2 ? 0.28 : 1.0, galaxy) * at.fade * show
      * (0.85 + 0.15 * sin(uClock * 2.3 + phase)) * uCloudy;
    color = ramp;
    float nebulous = role == 3 && nebulaPink > 0.5 ? mix(uWas == 1 ? 1.0 : 0.0, uForm == 1 ? 1.0 : 0.0, k) : 0.0;
    color = mix(color, uPink, nebulous);
    if (tint == 1) color = mix(color, uWarm, galaxy);
    if (tint == 2) { color = mix(color, uPink, galaxy); intensity *= mix(1.0, 0.65 + 0.35 * sin(uClock * 1.7 + phase), galaxy); }
    // the old stars toward the middle are warm, the young ones on the arms blue-white
    color = mix(color, mix(uWarm, uAccent[3], 0.35), galaxy * (1.0 - smoothstep(0.08, 0.42, length(at.p.xz))) * 0.6);
    if (blast >= 0.0) {
      // thrown out white-hot, cooling as it goes
      vec3 hot = uAccent[4] * mix(1.3, 1.0, smoothstep(0.0, 0.35, blast));
      color = mix(mix(hot, uAccent[3], smoothstep(0.35, 0.9, blast)), uWarm, smoothstep(0.9, 1.5, blast));
      px *= mix(1.8, 1.0, clamp(blast / 1.2, 0.0, 1.0));
    }
    intensity *= mix(1.0, 0.45, hole);
    float pulsar = mix(uWas == 1 ? 1.0 : 0.0, uForm == 1 ? 1.0 : 0.0, k);
    if (role != 3) {
      float dim = bright < 0.12 ? 0.08 : bright < 0.52 ? 0.16 : 0.45;
      intensity *= mix(1.0, dim, pulsar);
      if (bright >= 0.12 && bright < 0.52) px *= mix(1.0, 0.7, pulsar);
    }
    // the cloud's grains are dust: faint, and gone into the star's own light once it shines
    if (uForm == 0) intensity *= mix(0.11, 0.025, smoothstep(0.3, 1.0, uGathering)) * (1.0 - accreted);
    // as the galaxy's arms form, stars are born along them in bursts
    if (uForm == 3 && kind == 0 && bright > 0.9 && k < 1.0) {
      float off = (k - 0.9) / 0.07;
      float burst = exp(-off * off);
      intensity += 0.8 * burst * uDetail;
      px *= 1.0 + 1.6 * burst;
      color = mix(color, uPink, smoothstep(0.2, 0.4, burst));
    }
  }
  intensity *= magnified;
  // only what has crossed the horizon is gone: the near side of the disk passes in front of it, in full view
  if (uHole > 0.0) intensity *= smoothstep(uHole * 0.9, uHole * 1.05, length(at.p));

  intensity *= uDetail;

  vColor = color;
  vIntensity = intensity * uDawn * (uGas == 1 ? 1.0 : 1.25);
  vShape = shape;
  float requested = px * uRatio;
  float rendered = max(3.0, requested);
  vIntensity *= pow(requested / rendered, 2.0);
  gl_PointSize = rendered;
  vec2 clip = screen / uResolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

const BODIES_FRAGMENT = /* glsl */ `${HEADER}
in vec3 vColor;
in float vIntensity;
flat in int vShape;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float v = vShape == 0 ? exp(-r2 * 14.0) + 0.09 * exp(-r2 * 3.0) : exp(-r2 * 4.5) * (1.0 - r2);
  outColor = vec4(vColor * vIntensity * v, 0.0);
}
`;

// ── Effect quads: glows, rings, rays, beams, the horizon ──
const QUAD_VERTEX = /* glsl */ `${HEADER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA; // x, y, radius, aspect
layout(location = 2) in vec4 aB; // angle, r, g, b
layout(location = 3) in vec4 aC; // intensity, shape, extra, wobble
uniform vec2 uResolution;
out vec2 vUv;
out vec3 vColor;
out float vIntensity;
flat out int vShape;
out float vExtra;
out float vWobble;
void main() {
  float c = cos(aB.x), s = sin(aB.x);
  vec2 local = aCorner * vec2(aA.z, aA.z * aA.w);
  vec2 p = aA.xy + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 clip = p / uResolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUv = aCorner;
  vColor = aB.yzw;
  vIntensity = aC.x;
  vShape = int(aC.y + 0.5);
  vExtra = aC.z;
  vWobble = aC.w;
}
`;

const QUAD_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
in vec3 vColor;
in float vIntensity;
flat in int vShape;
in float vExtra;
in float vWobble;
out vec4 outColor;
// a moon's craters: x, y on its face, radius
const vec3 CRATERS[9] = vec3[9](
  vec3(-0.42, 0.28, 0.2), vec3(0.3, -0.38, 0.26), vec3(0.52, 0.34, 0.13),
  vec3(-0.12, -0.62, 0.12), vec3(-0.66, -0.22, 0.15), vec3(0.08, 0.1, 0.09),
  vec3(0.72, -0.1, 0.1), vec3(-0.25, 0.68, 0.11), vec3(0.28, 0.72, 0.07)
);
// light between two stops (r, value) of a radial ramp
float ramp(float r, vec2 a, vec2 b) { return mix(a.y, b.y, clamp((r - a.x) / (b.x - a.x), 0.0, 1.0)); }
void main() {
  float r = length(vUv);
  float pixel = fwidth(r);
  float v;
  if (vShape >= 9) {
    if (r > 1.0) discard;
    vec3 light = vec3(0.0);
    if (vShape == 9) {
      v = (0.74 * exp(-r * r / 0.034) + 0.26 * exp(-r * r / 0.26)) * (1.0 - smoothstep(0.85, 1.0, r));
      light = mix(vColor, vec3(1.0), vExtra * exp(-r * r / 0.012)) * v;
    } else if (vShape == 15 || vShape == 17) {
      // the sphere's face, lit along L; night barely there; a thin atmosphere on the lit limb
      float lz = clamp(vExtra, -1.0, 1.0);
      vec3 L = vec3(sqrt(max(0.0, 1.0 - lz * lz)), 0.0, lz);
      vec3 n = vec3(vUv, sqrt(max(0.0, 1.0 - r * r)));
      float day = smoothstep(-0.06, 0.3, dot(n, L));
      float body = 1.0 - smoothstep(0.9, 1.0, r);
      float limb = smoothstep(0.72, 0.95, r) * body;
      // lit from behind, its air rings the star's side of its limb
      float toward = max(0.0, dot(vUv / max(r, 1e-4), vec2(1.0, 0.0)));
      float backlit = smoothstep(0.8, 0.97, r) * body * toward * max(0.0, -lz);
      // fine only as far as the pixels can show it
      float fine = 1.0 - clamp(pixel * 12.0, 0.0, 1.0);
      float clouds = 1.0;
      if (vShape == 17) {
        // its face turned, squeezed toward the limb as a sphere's is: dark seas, and craters
        // with bright rims and darker floors
        float c = cos(vWobble), s = sin(vWobble);
        vec2 q = vec2(vUv.x * c - vUv.y * s, vUv.x * s + vUv.y * c) * (1.0 + 0.5 * r * r);
        float face = 0.86 + 0.14 * sin(q.x * 4.3 + 1.7 * sin(q.y * 3.1));
        for (int i = 0; i < 9; i++) {
          vec3 crater = CRATERS[i];
          float d = length(q - crater.xy) / crater.z;
          face *= 1.0 - 0.3 * (1.0 - smoothstep(0.65, 1.0, d));
          float rim = (d - 1.05) / 0.16;
          face += 0.12 * exp(-rim * rim);
        }
        clouds = mix(0.92, face, fine);
      } else if (vWobble > 0.5) {
        float a = vWobble - 1.0;
        float lat = dot(vUv, vec2(-sin(a), cos(a))) + 0.4 * n.z;
        // bands of cloud, and the rings' shadow just off its equator
        float shade = (lat - 0.13) / 0.05;
        clouds = mix(1.0, (0.7 + 0.3 * sin(lat * 15.0 + 2.0 * sin(lat * 6.0))) * (1.0 - 0.55 * exp(-shade * shade)), fine);
      }
      light = vColor * (0.06 + 0.94 * day) * clouds * body + vColor * (limb * 0.4 * day + backlit * 0.9);
    } else if (vShape == 16) {
      float fine = 1.0 - clamp(pixel * 20.0, 0.0, 1.0);
      float bands = mix(0.7, 0.55 + 0.45 * sin(r * 70.0 + 1.5 * sin(r * 23.0)), fine);
      float k = (r - 0.82) / 0.012;
      float gap = 1.0 - 0.85 * fine * exp(-k * k);
      float width = smoothstep(0.6, 0.64, r) * (1.0 - smoothstep(0.95, 1.0, r));
      float side = max(fwidth(vUv.y), 1e-4);
      // the planet, 0.43 of the quad across its middle, shades what lies behind it from the star
      vec2 shadow = vec2(cos(vExtra), sin(vExtra));
      float beyond = dot(vUv, shadow);
      float across = abs(dot(vUv, vec2(-shadow.y, shadow.x)));
      float shaded = smoothstep(0.0, 0.05, beyond) * (1.0 - smoothstep(0.38, 0.45, across));
      light = vColor * width * bands * gap * (1.0 - 0.92 * shaded) * smoothstep(-side, side, vUv.y);
    }
    outColor = vec4(light * vIntensity, clamp(vIntensity * max(light.r, max(light.g, light.b)), 0.0, 1.0));
    return;
  }
  if (vShape == 0) { if (r > 1.0) discard; v = exp(-r * r * 14.0) + 0.09 * exp(-r * r * 3.0); }
  else if (vShape == 1) {
    if (r > 1.0) discard;
    v = exp(-r * r * 4.5) * (1.0 - r * r);
  }
  else if (vShape == 2) {
    float requested = max(vExtra, 0.003);
    float w = max(requested, pixel);
    if (r > 1.0) discard;
    float a = atan(vUv.y, vUv.x + 1e-5);
    // its radius bends with a few slow harmonics, and its light gathers in arcs
    float bend = vWobble * (0.05 * sin(a * 2.0 + 1.3) + 0.035 * sin(a * 5.0 + 2.1) + 0.02 * sin(a * 9.0 + 0.4));
    float arcs = mix(1.0, 0.25 + 0.75 * pow(0.5 + 0.5 * sin(a * 3.0 + 0.7) * cos(a * 7.0 + 2.0), 1.5), vWobble);
    float at = 0.9 * (1.0 + bend);
    // squared by multiplying: pow() of a negative number is undefined, NaN here
    float near = (r - at) / w;
    v = (exp(-near * near) + 0.1 * exp(-near * near / 16.0)) * requested / w * arcs;
  }
  else if (vShape == 3) {
    vec2 a = abs(vUv);
    float k = vExtra;
    v = exp(-a.y * a.y * k) * pow(max(0.0, 1.0 - a.x), 3.0) + exp(-a.x * a.x * k) * pow(max(0.0, 1.0 - a.y), 3.0);
    v += exp(-r * r * 40.0) * 2.0;
  }
  else if (vShape == 7) {
    // a lighthouse beam each way: a narrow cone of light out of the middle, thinning as it widens
    vec2 a = abs(vUv);
    float spread = mix(0.06, 1.0, a.y);
    float x = a.x / spread;
    v = (exp(-x * x * 3.0) + 0.25 * exp(-x * x * 30.0)) * pow(max(0.0, 1.0 - a.y), 1.6) * inversesqrt(spread) * 0.35;
  }
  else if (vShape == 8) {
    // a star's face: darker toward its limb, its surface boiling in great cells (extra: the clock)
    if (r > 1.0) discard;
    float t = vExtra;
    float cells = (0.5 + 0.5 * sin(vUv.x * 8.0 + t * 0.7 + 1.5 * sin(vUv.y * 6.0 - t * 0.5)))
      * (0.5 + 0.5 * sin(vUv.y * 9.0 - t * 0.6 + 1.5 * sin(vUv.x * 5.0 + t * 0.4)));
    v = sqrt(max(0.0, 1.0 - r * r)) * (0.45 + 0.55 * cells) * (1.0 - smoothstep(0.95, 1.0, r));
  }
  else if (vShape == 6) {
    // a beam: bright along its axis, fading to its tip and across it
    vec2 a = abs(vUv);
    v = exp(-a.x * a.x * 60.0) * pow(max(0.0, 1.0 - a.y), 1.5) + 0.25 * exp(-a.x * a.x * 6.0) * (1.0 - a.y);
  }
  else { if (r > 1.0) discard; v = 1.0 - smoothstep(0.97, 1.0, r); }
  float a = clamp(vIntensity * v, 0.0, 1.0);
  outColor = vec4(vColor * vIntensity * v, a);
}
`;

// ── Matter's particles: where they are comes from the director; the view moves in on one ──
const GRAIN_VERTEX = /* glsl */ `${HEADER}
layout(location = 0) in vec4 aA; // x, y (CSS px), size (CSS px), how bright
layout(location = 1) in vec2 aB; // a phase, how near (0-1)
uniform vec2 uResolution;
uniform float uRatio;
uniform vec2 uFrom, uTo; // the one the view moves in on: where it is in the particles' own place, where it shows
uniform float uZoom, uTime;
uniform vec3 uInk, uGlint, uInkWas, uGlintWas;
uniform float uWave; // how far across the screen a new colour has come
uniform float uFade; // how much of them shows
out vec3 vColor;
out float vLight;
void main() {
  // the nearer it is, the sooner it flies past, out of focus as it comes
  float spread = pow(uZoom, 0.7 + 0.6 * aB.y);
  vec2 screen = uTo + (aA.xy - uFrom) * spread;
  float gone = 1.0 - smoothstep(9.0, 55.0, spread);
  float light = aA.w * gone * uFade;
  if (light < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
  float glint = 0.5 + 0.5 * sin(uTime * 2.2 - aA.x * 0.024 + aB.x * 0.002);
  float shine = smoothstep(0.75, 0.9, glint);
  vColor = mix(
    mix(uInkWas, uGlintWas, shine),
    mix(uInk, uGlint, shine),
    smoothstep(0.0, 0.22, uWave * 1.22 - screen.x / uResolution.x)
  );
  float requested = aA.z * pow(spread, 0.6) * uRatio;
  float rendered = max(3.0, requested);
  vLight = light * (0.85 + 0.15 * glint) * 1.5 * pow(requested / rendered, 2.0);
  gl_PointSize = rendered;
  vec2 clip = screen / uResolution * 2.0 - 1.0;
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

// ── Nebulae: the collapsing cloud, the supernova's remnant, the galaxy's gas ──
const FULLSCREEN = /* glsl */ `${HEADER}
layout(location = 0) in vec2 aCorner;
out vec2 vUv;
void main() { vUv = aCorner * 0.5 + 0.5; gl_Position = vec4(aCorner, 0.0, 1.0); }
`;

const NEBULA_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
${CAMERA}
${NOISE}
uniform vec2 uResolution; // CSS px
uniform float uClock;
uniform vec4 uRemnant; // amount, radius, the pulsar wind's glow, its ring
uniform vec3 uShock;   // the supernova's shock front: radius, strength, age
uniform vec2 uGalaxy;  // amount, unfolded
uniform float uDust;
uniform vec3 uAccent[5];
uniform vec3 uWarm;
uniform vec3 uPink;
// light of colour "tone", as much as "amount"
vec3 paint(vec3 tone, float amount) { return tone * amount; }
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// Where this pixel's ray meets the plane y = 0 (a disk's, or the galaxy's), and whether it does.
vec2 onPlane(vec2 v, out float visible) {
  float se = sin(uCamera.x), ce = cos(uCamera.x);
  float facing = se + v.y * uCamera.w * ce;
  visible = smoothstep(1e-4, 2e-4, facing);
  float z1 = v.y / max(facing, 1e-4);
  float x1 = v.x * (1.0 - uCamera.w * z1 * ce);
  float ca = cos(uCamera.y), sa = sin(uCamera.y);
  return vec2(x1 * ca - z1 * sa, x1 * sa + z1 * ca);
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uResolution;
  vec2 b = (px - uCentre) / uUnit;
  // undo the roll, for the camera's own axes
  float cr = cos(-uCamera.z), sr = sin(-uCamera.z);
  vec2 v = vec2(b.x * cr - b.y * sr, b.x * sr + b.y * cr);
  vec3 light = vec3(0.0);

  if (uShock.y > 0.0) {
    // ── the supernova's shock front: a thin, torn, lopsided shell racing out, hot behind it ──
    float r = length(v);
    vec2 dir = v / max(r, 1e-4);
    float lopsided = fbm(dir * 2.2 + 1.7);
    float front = uShock.x * (0.82 + 0.4 * lopsided);
    float torn = smoothstep(0.38, 0.72, fbm(v * 5.0 / max(uShock.x, 0.1) + vec2(3.0, uShock.z)));
    // a thin shell seen through: faint across its face, brightest at its limb, where the line
    // of sight runs along it, and gone just outside
    float x = r / max(front, 1e-3);
    float thin = 0.025 + 0.03 * uShock.z;
    float outside = (x - 1.0) / thin;
    float shell = x < 1.0 ? thin / sqrt(max(1.0 - x * x, thin * thin)) : exp(-outside * outside);
    light += paint(mix(uAccent[4], uWarm, smoothstep(0.2, 1.2, uShock.z)), shell * (0.3 + 0.7 * torn) * uShock.y * 1.4);
  }

  if (uRemnant.x > 0.0) {
    // ── the supernova's remnant: a cage of thin glowing threads, expanding ──
    float R = max(uRemnant.y, 0.05);
    vec2 q = v / R;
    float r = length(q);
    vec2 w = vec2(fbm(q * 1.5 + uClock * 0.02), fbm(q * 1.5 + vec2(3.1, 7.7) - uClock * 0.015));
    float web = ridged(q * 2.6 + w * 1.5);
    float shell = smoothstep(0.3, 0.8, r + 0.25 * (w.x - 0.5)) * (1.0 - smoothstep(0.9, 1.2, r + 0.2 * (w.y - 0.5)));
    float threads = web * web * web * shell;
    light += paint(mix(uPink, uWarm, smoothstep(0.75, 1.1, r)), threads * 1.1 * uRemnant.x);
    // ── the pulsar's wind: a blue glow of its own inside the cage ──
    float glow = exp(-r * r * 2.6) * (0.5 + 0.7 * fbm(q * 2.4 - uClock * 0.04));
    light += paint(uAccent[2], glow * 0.2 * uRemnant.z);
    // ── where the wind meets the nebula: a ring around the pulsar's equator, brighter on the side coming toward us ──
    float visible;
    vec2 g = onPlane(v, visible);
    float rr = length(g);
    float off = (rr - 0.17) / 0.05;
    float ring = exp(-off * off) * (0.45 + 0.55 * fbm(g * 22.0 - uClock * 0.3)) * (0.55 + 0.45 * cos(atan(g.y, g.x) + 0.6));
    light += paint(uAccent[3], ring * visible * 0.22 * uRemnant.w);
  }

  if (uGalaxy.x > 0.0) {
    // where this pixel's ray meets the galaxy's plane
    float visible;
    vec2 g = onPlane(v, visible);
    float rr = length(g);
    float th = atan(g.y, g.x + 1e-5);
    float arm = th - log(max(rr, 0.03) / 0.12) / 0.42 - uClock * 0.3;
    float arms = pow(0.5 + 0.5 * cos(2.0 * arm), 4.0);
    float n = fbm(g * 5.0 + vec2(uClock * 0.01, 0.0));
    float reach = 1.0 - smoothstep(0.25 * uGalaxy.y, 1.2 * uGalaxy.y, rr);
    float density = arms * (0.2 + 1.1 * n * n) * reach * smoothstep(0.02, 0.14, rr);
    vec3 gas = paint(uAccent[2], density * 0.42) + paint(uAccent[1], reach * 0.06);
    float disk = exp(-rr * 3.2) * reach;
    gas += paint(mix(uWarm, uAccent[2], smoothstep(0.1, 0.6, rr)), disk * 0.09);
    // the bulge, warm and round
    gas += paint(uWarm, exp(-rr * rr * 90.0) * 0.55 + exp(-rr * rr * 14.0) * 0.07);
    // star-forming knots, pink, along the arms
    float knots = smoothstep(0.73, 0.8, fbm(g * 22.0 + 3.0)) * pow(arms, 1.5) * reach;
    gas += paint(uPink, knots * 0.7);
    // dust on the arms' inner edges
    float lane = pow(0.5 + 0.5 * cos(2.0 * arm - 0.7), 10.0) * smoothstep(0.22, 0.4, rr) * reach;
    gas *= 1.0 - uDust * lane * (0.5 + 0.5 * n);
    light += gas * uGalaxy.x * visible;
  }
  outColor = vec4(light, 1.0);
}
`;

// ── The cloud a star is born in, as a volume: a tiling 3D noise baked once, raymarched each frame ──
const NOISE_SIZE = 64;
/** The most pixels the cloud is drawn at; its rays'. */
const VOLUME_PIXELS = 1_300_000;
const RAYS_PIXELS = 350_000;

const BAKE_FRAGMENT = /* glsl */ `${HEADER}
out vec4 outColor;
uniform float uLayer;
float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
// value noise that tiles every "period" cells
float value(vec3 x, float period) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = hash(mod(i, period)), b = hash(mod(i + vec3(1, 0, 0), period));
  float c = hash(mod(i + vec3(0, 1, 0), period)), d = hash(mod(i + vec3(1, 1, 0), period));
  float e = hash(mod(i + vec3(0, 0, 1), period)), f2 = hash(mod(i + vec3(1, 0, 1), period));
  float g = hash(mod(i + vec3(0, 1, 1), period)), h = hash(mod(i + vec3(1, 1, 1), period));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, f2, u.x), mix(g, h, u.x), u.y), u.z);
}
// the distance to the nearest of a cell's scattered points, tiling every "period" cells
float cells(vec3 x, float period) {
  vec3 i = floor(x), f = fract(x);
  float nearest = 1.0;
  for (int z = -1; z <= 1; z++)
    for (int y = -1; y <= 1; y++)
      for (int k = -1; k <= 1; k++) {
        vec3 o = vec3(float(k), float(y), float(z));
        vec3 c = mod(i + o, period);
        vec3 point = o + vec3(hash(c), hash(c + 19.19), hash(c + 47.47));
        nearest = min(nearest, length(point - f));
      }
  return nearest;
}
void main() {
  vec3 p = vec3(gl_FragCoord.xy, uLayer + 0.5) / ${NOISE_SIZE}.0;
  float soft = value(p * 4.0, 4.0) * 0.5 + value(p * 8.0, 8.0) * 0.3 + value(p * 16.0, 16.0) * 0.2;
  float billows = (1.0 - cells(p * 3.0, 3.0)) * 0.6 + (1.0 - cells(p * 6.0, 6.0)) * 0.28 + (1.0 - cells(p * 12.0, 12.0)) * 0.12;
  float fine = value(p * 32.0, 32.0);
  float wisps = 1.0 - cells(p * 24.0, 24.0);
  outColor = vec4(soft, billows, fine, wisps);
}
`;

const VOLUME_FRAGMENT = /* glsl */ `${HEADER}
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
${CAMERA}
uniform vec2 uResolution; // CSS px
uniform float uClock;
uniform sampler3D uNoise;
uniform vec4 uCloud;      // amount, steps, spin, heat (the protostar's warmth)
uniform float uShow;      // how far it has come up out of the dark
uniform float uCloudFall; // how far through its collapse (0–1)
uniform vec4 uLife;       // the outflow, the cocoon blown away, the disk, the star's light
uniform vec2 uBurst;      // the red supergiant's swelling, and the supernova's light on what is left
uniform vec3 uAccent[5];
uniform vec3 uWarm;
uniform vec3 uPink;
// a nebula's colours, in the theme's: glowing hydrogen and oxygen, gold dust, reflected blue
uniform vec3 uHydrogen, uOxygen, uGold, uReflected;

// camera space (x right, y down, depth toward the viewer) back to the world
vec3 fromCamera(vec3 c) {
  float cr = cos(uCamera.z), sr = sin(uCamera.z);
  float X = c.x * cr + c.y * sr, Y = -c.x * sr + c.y * cr, D = c.z;
  float se = sin(uCamera.x), ce = cos(uCamera.x);
  vec3 q = vec3(X, -Y * ce + D * se, Y * se + D * ce);
  float ca = cos(uCamera.y), sa = sin(uCamera.y);
  return vec3(q.x * ca - q.z * sa, q.y, q.x * sa + q.z * ca);
}

// The cloud, before and as it falls in on itself: all of it contracts, and near the heart
// faster, so what is anywhere came from further out, turned further about the axis and
// flattened toward a disk.
float contraction(float r) {
  float fall = uCloudFall;
  return (1.0 + fall * sqrt(fall) * 0.8) * (1.0 + fall * 0.9 * exp(-r * 2.0));
}
vec3 fallen(vec3 p) {
  float r = length(p);
  float fall = uCloudFall;
  vec3 q = p * contraction(r);
  // it falls in turning, the inner parts ahead of the outer, drawing it out in spiralling arms
  float a = uCloud.z + fall * 4.2 * exp(-r * 1.3);
  float ca = cos(a), sa = sin(a);
  q.xz = vec2(q.x * ca - q.z * sa, q.x * sa + q.z * ca);
  q.y *= 1.0 + fall * 0.9 * exp(-r * 2.4);
  return q;
}
vec3 drift() { return vec3(uClock * 0.005, uClock * 0.0035, -uClock * 0.004); }
// its body, cheaply: sheets where the noise crosses its middle, gathered in clumps, thinning out
// toward an edge that billows at the noise's own broad scale, so it has no spikes; what shadows it
float billows(vec3 q, float open) {
  vec4 a = texture(uNoise, q * 0.3 + drift());
  // and in great lobes, which the broad noise that opens its sheets also gives its outline
  float shape = 1.0 - smoothstep(0.1, 2.3, length(q * vec3(1.0, 1.2, 1.0)) + (a.r - 0.5) * 1.1 + (0.6 - open) * 0.75);
  float ridge = 1.0 - abs(a.r * 2.0 - 1.0);
  ridge *= ridge * open;
  float body = a.g * 0.42 + ridge * 0.8 - 0.43;
  // it thins away with distance, never ending at an edge: a cloud has no surface
  return clamp((body - (1.0 - shape) * 0.42) * 1.25, 0.0, 1.0) * shape * shape;
}
// and the same, its sheets opened into filaments, for a ridge alone closes into cells like foam,
// and worn into wisps
float wispy(vec3 q) {
  // the space itself bent a little, so nothing in it lies along the noise's grid
  vec2 bend = texture(uNoise, q * 0.42 + vec3(3.1, 1.7, 0.6)).rg - vec2(0.5, 0.42);
  q += 0.36 * vec3(bend.x, bend.y, bend.x - bend.y);
  float open = smoothstep(0.26, 0.56, texture(uNoise, q * 0.17 + vec3(0.37, 0.71, 0.13)).r);
  float base = billows(q, open);
  if (base <= 0.0) return 0.0;
  vec4 b = texture(uNoise, q * 0.7 - drift() * 2.0);
  float erosion = b.r * 0.6 + b.a * 0.4;
  float worn = clamp((base - (1.0 - erosion) * 0.35) / 0.65, 0.0, 1.0);
  if (worn <= 0.0) return 0.0;
  // and finer still where there is anything to wear: thin parts fray, thick ones hold
  float frayed = texture(uNoise, q * 1.7 + drift() * 3.0).r * 0.62
    + texture(uNoise, q * 3.7 - drift() * 4.0).r * 0.38;
  return clamp((worn - (1.0 - frayed) * 0.5 * (1.0 - worn)) / (1.0 - 0.5 * (1.0 - frayed) * (1.0 - worn)), 0.0, 1.0);
}
// what the star at the heart has done to it: the hourglass its outflow carves along the poles,
// the core it gathers, and the bubble its light and wind blow out once it shines
float shaped(vec3 p, float d) {
  float r = length(p);
  // what falls in packs tighter, and gathers in a dense core
  d *= min(2.5, pow(contraction(r), 1.2));
  d += uCloudFall * uCloudFall * 1.4 * exp(-r * r / 0.014) * (0.7 + 0.6 * d);
  float rxz = length(p.xz), ay = abs(p.y);
  float reach = 0.1 + 0.9 * uLife.x;
  float width = 0.03 + 0.5 * sqrt(clamp(ay / reach, 0.0, 1.0)) * reach;
  float cavity = (1.0 - smoothstep(width * 0.7, width * 1.05, rxz)) * smoothstep(0.02, 0.05, ay)
    * (1.0 - smoothstep(reach * 0.8, reach * 1.1, ay));
  d *= 1.0 - uLife.x * cavity;
  if (uLife.y > 0.0) {
    float bubble = 0.95 * uLife.y;
    // dense dust away from the heart holds out longest, as pillars
    float edge = r + 0.35 * min(d, 1.0) * smoothstep(0.1, 0.4, r);
    d *= smoothstep(bubble * 0.8, bubble + 0.05, edge);
    float rim = (edge - bubble) / 0.1;
    d *= 1.0 + 1.6 * exp(-rim * rim);
  }
  return d;
}
// the faintest of it is left out: a haze through all of it would only light up as a fog
float density(vec3 p) {
  float d = shaped(p, wispy(fallen(p)));
  return d * smoothstep(0.004, 0.05, d);
}
float shadowDensity(vec3 p) {
  return shaped(p, billows(fallen(p), 0.7));
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uResolution;
  vec2 b = (px - uCentre) / uUnit;
  float heat = uCloud.w;
  float outflow = uLife.x, blown = uLife.y, disk = uLife.z, lit = uLife.w;
  // the ray, linear in camera depth D: the world at D is o + D * dir
  float persp = uCamera.w;
  vec3 o = fromCamera(vec3(b, 0.0));
  vec3 dir = fromCamera(vec3(-persp * b, 1.0));
  vec3 toViewer = normalize(dir);
  // where it crosses the disk's plane
  float crossing = abs(dir.y) > 1e-4 ? -o.y / dir.y : 1e6;
  // starlight from far off, behind and to one side: it lines the billows' edges and leaves their hearts dark
  vec3 sun = normalize(vec3(0.62, 0.5, -0.6));

  float sunPhase = 0.55 + 1.1 * pow(max(0.0, dot(sun, -toViewer) * 0.5 + 0.5), 4.0);
  // the star at the heart: a warm protostar wrapped in dust, then a star whose light floods out
  vec3 starColor = mix(mix(uPink, uWarm, heat * 0.4), mix(uReflected, vec3(1.0), 0.55), lit);
  // swollen, it reddens; going supernova, it outshines everything
  starColor = mix(starColor, mix(uHydrogen, uWarm, 0.35), uBurst.x);
  starColor = mix(starColor, vec3(1.0), clamp(uBurst.y, 0.0, 1.0));
  // and cooler as it swells, so what is left of the cloud reddens and dims with it
  float power = 7.0 * heat * heat * (1.0 - lit) + 1.6 * lit * (1.0 - 0.6 * uBurst.x) + uBurst.y;
  int steps = int(uCloud.y);
  float span = 4.0, dD = span / float(steps);
  // each pixel starts a fraction of a step on, spread evenly, so steps don't band and edges don't fizz
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 color = vec3(0.0);
  float T = 1.0;
  // only where the cloud can be, which shrinks as it falls in: a ray's steps go on its thin parts
  float radius = 2.8 / (1.0 + uCloudFall * sqrt(uCloudFall) * 0.8);
  float A = dot(dir, dir), B = dot(o, dir), C = dot(o, o) - radius * radius;
  float meets = B * B - A * C;
  if (meets <= 0.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float root = sqrt(meets);
  // on the same planes in depth whichever pixel it is, so the cut leaves no seam
  float skipped = ceil(max(0.0, span * 0.5 - (root - B) / A) / dD);
  float last = (-root - B) / A;
  float D = span * 0.5 - (skipped + jitter) * dD;
  for (int i = 0; i < 128; i++) {
    if (i >= steps || T < 0.02 || D < last) break;
    // the disk, thin as it is, where the ray crosses it
    if (crossing <= D + dD && crossing > D) {
      vec3 at = o + crossing * dir;
      float rd = length(at.xz);
      float ring = smoothstep(0.015, 0.04, rd) * (1.0 - smoothstep(0.12, 0.25, rd)) * disk;
      float slant = max(abs(toViewer.y), 0.06);
      float opacity = ring * (1.0 - exp(-0.09 / slant));
      color += T * uWarm * heat * 0.3 * (1.0 - lit) * exp(-rd * 9.0) * opacity;
      T *= 1.0 - opacity * 0.97;
    }
    vec3 w = o + D * dir;
    float d = density(w) * uCloud.x;
    if (d > 0.004) {
      float r = length(w);
      vec3 toStar = -w / max(r, 1e-3);
      // the far starlight that reaches it, through the billows between
      float sunDepth = shadowDensity(w + sun * 0.12) * 0.12 + shadowDensity(w + sun * 0.38) * 0.3;
      // its gases glow, and its dust reflects, in regions of their own, as a nebula's do
      vec4 hue = texture(uNoise, w * 0.13 + vec3(3.7, 1.3, 5.1));
      // mostly the one colour, as a nebula is, with the other where it thins
      vec3 emitted = mix(uHydrogen, uOxygen, 0.55 * smoothstep(0.42, 0.7, hue.r));
      vec3 reflected = mix(uReflected, uGold, 0.3 + 0.6 * smoothstep(0.38, 0.66, hue.b));
      vec3 light = reflected * mix(0.1, 0.3, lit) * sunPhase * exp(-sunDepth * 9.0 * uCloud.x) * (1.0 - 0.7 * lit);
      // the star's light that reaches it: through the dust between (more as it falls in, none
      // inside the bubble), past the disk's shadow, and its own nearer edge
      float lat = abs(w.y) / max(r, 1e-3);
      float polar = smoothstep(0.45, 0.9, lat) * outflow;
      float through = mix(0.7, 1.4, lit) * uCloudFall * clamp((r - 0.95 * blown) / 0.5, 0.0, 1.0) * (1.0 - 0.85 * polar);
      float shadowed = disk * 6.0 * exp(-(lat / 0.14) * (lat / 0.14)) * smoothstep(0.03, 0.12, r);
      // darker the deeper from its star-lit side, so its edges facing the star are lined with light
      float near = (shadowDensity(w + toStar * 0.08) * 1.5 + shadowDensity(w + toStar * 0.22) * 1.2) * uCloud.x * (1.0 + 1.1 * lit);
      float reach = exp(-(through + shadowed + near)) / (1.0 + r * r * (14.0 + 16.0 * lit));
      float forward = 0.65 + 0.7 * pow(max(0.0, dot(-toStar, toViewer)), 3.0);
      // the dust takes the light in its own colour
      light += starColor * power * reach * forward * mix(vec3(1.0), reflected * 1.8, 0.6 * lit);
      // the sky's own faint light, and where the star's first meets the gas, ionized, pink
      vec3 glow = uReflected * 0.02;
      // the thin gas glows of itself; the dense dust only hides
      glow += emitted * mix(0.27, 0.36, lit) * smoothstep(0.0, 0.14, d) * (1.0 - smoothstep(mix(0.22, 0.4, lit), mix(0.8, 1.4, lit), d));
      float ahead = (r - 0.95 * blown) / 0.2;
      float front = blown > 0.0 ? exp(-ahead * ahead) * lit : 0.0;
      glow += mix(uHydrogen, emitted, 0.4) * front * 0.55;
      // thin while it gathers; what is left once the star shines is what its light packed together
      float Ts = exp(-d * mix(6.5, 11.0, lit) * dD);
      // it takes bright light as film does, keeping its colour rather than burning to white
      vec3 shown = light + glow;
      shown /= 1.0 + 0.55 * dot(shown, vec3(0.3, 0.6, 0.1));
      // and has a grain of its own, however thick it is, where dust lies in the gas
      vec4 grit = texture(uNoise, w * 1.9 + vec3(1.3, 4.1, 2.2));
      shown *= 0.62 + 0.76 * smoothstep(0.3, 0.72, grit.r) * (0.7 + 0.3 * grit.a);
      color += T * shown * (1.0 - Ts);
      T *= Ts;
    }
    D -= dD;
  }
  // it comes up out of the dark whole: its light, and what it hides, together
  outColor = vec4(color * uShow, mix(1.0, T, uShow));
}
`;

// ── God rays: the star's light, through the gaps in the cloud, blurred toward the star ──
const SHAFTS_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;  // the cloud: alpha is how much light passes
uniform vec2 uResolution;   // CSS px
uniform vec4 uStar;         // x, y (CSS px), radius (px), strength
uniform vec3 uColor;
void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uResolution;
  vec2 toward = uStar.xy - px;
  vec3 sum = vec3(0.0);
  float weight = 1.0;
  for (int i = 0; i < 32; i++) {
    vec2 at = px + toward * (float(i) / 32.0) * 0.95;
    float lightHere = exp(-dot(at - uStar.xy, at - uStar.xy) / (uStar.z * uStar.z));
    float clear = texture(uSource, vec2(at.x, uResolution.y - at.y) / uResolution).a;
    sum += vec3(lightHere * clear * weight);
    weight *= 0.92;
  }
  outColor = vec4(uColor * sum * uStar.w / 32.0, 1.0);
}
`;

// What a ray march offsets pixel by pixel to hide its steps shows as a fine hatching once scaled
// up; a small soft filter, of light and of what it lets through alike, takes it out.
const CLEAN_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uFit; // how much of the source each way was drawn into
vec4 at(vec2 uv) { return texture(uSource, min(uv * uFit, vec2(uFit) - uTexel * 0.5)); }
void main() {
  // what is drawn smaller reads the same width of the picture
  vec2 d = uTexel / uFit;
  vec4 sum = at(vUv) * 0.140625;
  sum += (at(vUv + vec2(d.x, 0.0)) + at(vUv - vec2(d.x, 0.0))
    + at(vUv + vec2(0.0, d.y)) + at(vUv - vec2(0.0, d.y))) * 0.1171875;
  sum += (at(vUv + d) + at(vUv - d)
    + at(vUv + vec2(d.x, -d.y)) + at(vUv + vec2(-d.x, d.y))) * 0.09765625;
  outColor = sum;
}
`;

const COPY_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
void main() { outColor = texture(uSource, vUv); }
`;

// ── Dust: darkens what the galaxy's arms hold behind their inner edges ──
const DUST_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
${CAMERA}
${NOISE}
uniform vec2 uResolution;
uniform float uClock;
uniform float uDust;
uniform vec2 uGalaxy;
void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uResolution;
  vec2 b = (px - uCentre) / uUnit;
  float cr = cos(-uCamera.z), sr = sin(-uCamera.z);
  vec2 v = vec2(b.x * cr - b.y * sr, b.x * sr + b.y * cr);
  float se = sin(uCamera.x), ce = cos(uCamera.x);
  float facing = se + v.y * uCamera.w * ce;
  float visible = smoothstep(1e-4, 2e-4, facing);
  float z1 = v.y / max(facing, 1e-4);
  float x1 = v.x * (1.0 - uCamera.w * z1 * ce);
  float ca = cos(uCamera.y), sa = sin(uCamera.y);
  vec2 g = vec2(x1 * ca - z1 * sa, x1 * sa + z1 * ca);
  float rr = length(g);
  float arm = atan(g.y, g.x + 1e-5) - log(max(rr, 0.03) / 0.12) / 0.42 - uClock * 0.3;
  float n = fbm(g * 7.0);
  float lane = pow(0.5 + 0.5 * cos(2.0 * arm - 0.6), 6.0) * smoothstep(0.16, 0.36, rr) * (1.0 - smoothstep(0.3, max(0.3001, 1.1 * uGalaxy.y), rr));
  outColor = vec4(0.0, 0.0, 0.0, clamp(uDust * lane * (0.35 + 0.65 * n) * 0.95 * visible, 0.0, 0.9));
}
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

const BLIT_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
void main() { outColor = vec4(texture(uSource, vUv).rgb, 1.0); }
`;

const COMPOSITE_FRAGMENT = /* glsl */ `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform float uExposure, uBloomStrength, uChroma, uGrain, uTime;
uniform vec4 uRipples[4]; // x, y (CSS px), radius (px), strength
uniform vec3 uShadow;     // a horizon kept clear of bloom: x, y, radius (CSS px)
uniform float uDarkening; // 1: the page multiplies this, so what is lit here darkens the sky
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float grainAt(vec2 p) { return fract(sin(dot(p + uTime, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uResolution;
  // space rippling as gravitational waves pass
  vec2 offset = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 w = uRipples[i];
    if (w.w <= 0.0) continue;
    vec2 d = px - w.xy;
    float r = length(d);
    float a = atan(d.y, d.x + 1e-4);
    float reach = w.z * (1.0 + 0.025 * sin(a * 2.0 + w.z * 0.004));
    float off = (r - reach) / 16.0;
    float ring = exp(-off * off);
    offset += normalize(d + 1e-4) * ring * w.w * sin((r - reach) * 0.35);
  }
  vec2 uv = vUv + vec2(offset.x, -offset.y) / uResolution;
  vec2 fromCentre = uv - 0.5;
  vec2 shift = fromCentre * uChroma * 0.012;
  vec3 scene = vec3(texture(uScene, uv + shift).r, texture(uScene, uv).g, texture(uScene, uv - shift).b);
  vec3 bloom = vec3(texture(uBloom, uv + shift).r, texture(uBloom, uv).g, texture(uBloom, uv - shift).b);
  if (any(isnan(scene)) || any(isinf(scene))) scene = vec3(0.0);
  if (any(isnan(bloom)) || any(isinf(bloom))) bloom = vec3(0.0);
  if (uShadow.z > 0.0) bloom *= mix(0.15, 1.0, smoothstep(uShadow.z * 0.8, uShadow.z * 1.05, length(px - uShadow.xy)));
  vec3 energy = (scene + bloom * uBloomStrength) * uExposure;
  // light rolls off through ACES
  vec3 color = aces(energy);
  color = pow(color, vec3(1.0 / 2.2));
  // grain lives in the light, never over the sky behind
  color += (grainAt(px) - 0.5) * uGrain * color;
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
  bodies: [BODIES_VERTEX, BODIES_FRAGMENT],
  quads: [QUAD_VERTEX, QUAD_FRAGMENT],
  grains: [GRAIN_VERTEX, GRAIN_FRAGMENT],
  nebula: [FULLSCREEN, NEBULA_FRAGMENT],
  dust: [FULLSCREEN, DUST_FRAGMENT],
  bake: [FULLSCREEN, BAKE_FRAGMENT],
  volume: [FULLSCREEN, VOLUME_FRAGMENT],
  clean: [FULLSCREEN, CLEAN_FRAGMENT],
  shafts: [FULLSCREEN, SHAFTS_FRAGMENT],
  copy: [FULLSCREEN, COPY_FRAGMENT],
  blit: [FULLSCREEN, BLIT_FRAGMENT],
  down: [FULLSCREEN, DOWN_FRAGMENT],
  up: [FULLSCREEN, UP_FRAGMENT],
  composite: [FULLSCREEN, COMPOSITE_FRAGMENT],
} as const;
type Program = keyof typeof PROGRAMS;

/** How a pass lays what it draws over what is there: in its place, adding its light, adding its
 * light and taking away what it hides (the cloud), or taking away what it covers. */
type Blend = "replace" | "add" | "veil" | "cut";

/** The targets the picture is drawn through, each the size `resize` gives it. */
interface Targets {
  /** The picture, in HDR. */
  scene: Target;
  /** The soft light, at half size; and the gas in front of a black hole's horizon, drawn after
   * the horizon takes what is behind it. */
  soft: Target;
  softFront: Target;
  /** The cloud, at half the canvas each way at most, and never more than its pixel budget: a ray
   * through it is the intro's dearest work, so what it costs holds however big the screen is. And
   * the same with its hatching filtered out, which is shown; and its rays, a quarter, within a
   * budget of their own. */
  cloud: Target;
  cloudClean: Target;
  rays: Target;
  /** Bloom, down to a few pixels, each half the one before. */
  bloom: Target[];
}

/**
 * Every way the intro draws: its program, where it draws (one of the targets, every bloom level,
 * the canvas itself, or the cloud's noise as it is baked), how it blends, and what it draws (a
 * quad over its target, the gas or the stars as points, the effect quads, or Matter's
 * particles). `render` draws only through these, and `warm` draws each once before the story: a
 * GPU makes what it draws with (program, kind of target and blending, together) the first time it
 * draws that way, and on some (ANGLE on Metal) that stalls the frame it first shows on.
 */
const PASSES = {
  // what every frame draws, from the word's first, which shows only still dust: none is warmed
  grains: { program: "grains", into: "scene", blend: "add", mesh: "grains", warm: false },
  down: { program: "down", into: "bloom", blend: "replace", mesh: "screen", warm: false },
  up: { program: "up", into: "bloom", blend: "add", mesh: "screen", warm: false },
  composite: {
    program: "composite",
    into: "canvas",
    blend: "replace",
    mesh: "screen",
    warm: false,
  },
  // then what the word may show before the rest is warm, and what only the story draws with
  quads: { program: "quads", into: "scene", blend: "add", mesh: "quads" },
  cloud: { program: "volume", into: "cloud", blend: "replace", mesh: "screen" },
  cleaned: { program: "clean", into: "cloudClean", blend: "replace", mesh: "screen" },
  shafts: { program: "shafts", into: "rays", blend: "replace", mesh: "screen" },
  nebulae: { program: "nebula", into: "soft", blend: "add", mesh: "screen" },
  gas: { program: "bodies", into: "soft", blend: "add", mesh: "gas" },
  gasInFront: { program: "bodies", into: "softFront", blend: "add", mesh: "gas" },
  added: { program: "blit", into: "scene", blend: "add", mesh: "screen" },
  veiled: { program: "copy", into: "scene", blend: "veil", mesh: "screen" },
  horizon: { program: "quads", into: "scene", blend: "cut", mesh: "quads" },
  stars: { program: "bodies", into: "scene", blend: "add", mesh: "stars" },
  dust: { program: "dust", into: "scene", blend: "cut", mesh: "screen" },
  noise: { program: "bake", into: "noise", blend: "replace", mesh: "screen" },
} as const satisfies Record<
  string,
  {
    program: Program;
    into: Exclude<keyof Targets, "bloom"> | "bloom" | "canvas" | "noise";
    blend: Blend;
    mesh: "screen" | "gas" | "stars" | "quads" | "grains";
    /** Drawn by the warm-up; false for what the word's first frame meets anyway. */
    warm?: false;
  }
>;
type Pass = keyof typeof PASSES;
/** The passes `warm` draws, in order. */
const WARMED = (Object.keys(PASSES) as Pass[]).filter((pass) => {
  const { warm } = PASSES[pass] as { warm?: false };
  return warm !== false;
});

export class Renderer {
  gl: WebGL2RenderingContext;
  private linked: Record<Program, WebGLProgram>;
  private grainVao: WebGLVertexArrayObject;
  private grainBuffer: WebGLBuffer;
  /** The cloud's 3D noise, baked once its program is ready. */
  private noise?: WebGLTexture;
  private targets?: Targets;
  private screenVao: WebGLVertexArrayObject;
  private quadVao: WebGLVertexArrayObject;
  private quadBuffer: WebGLBuffer;
  private starVao: WebGLVertexArrayObject;
  private starCount = 0;
  private gasVao: WebGLVertexArrayObject;
  private gasCount = 0;
  /** The bodies' buffers, let go when a resize lays them out again. */
  private bodyBuffers: WebGLBuffer[] = [];
  private float: boolean;
  private ripples = new Array<number>(16).fill(0);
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

    // a quad, two triangles, for full-screen passes and as each effect's corners
    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    this.screenVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.screenVao);
    const cornerBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.quadVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.quadBuffer = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, QUAD_FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    this.starVao = gl.createVertexArray() as WebGLVertexArrayObject;
    this.gasVao = gl.createVertexArray() as WebGLVertexArrayObject;
    this.grainVao = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.grainVao);
    this.grainBuffer = gl.createBuffer() as WebGLBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, GRAIN_FLOATS * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, GRAIN_FLOATS * 4, 16);
    gl.bindVertexArray(null);
  }

  /** The stars' and the gas's fixed attributes, STAR_FLOATS each. */
  setBodies(stars: Float32Array, gas: Float32Array) {
    const gl = this.gl;
    for (const buffer of this.bodyBuffers.splice(0)) gl.deleteBuffer(buffer);
    const load = (vao: WebGLVertexArrayObject, data: Float32Array) => {
      gl.bindVertexArray(vao);
      const buffer = gl.createBuffer() as WebGLBuffer;
      this.bodyBuffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (let i = 0; i < STAR_FLOATS / 4; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STAR_FLOATS * 4, i * 16);
      }
      gl.bindVertexArray(null);
    };
    load(this.starVao, stars);
    load(this.gasVao, gas);
    this.starCount = stars.length / STAR_FLOATS;
    this.gasCount = gas.length / STAR_FLOATS;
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
      for (const target of Object.values(this.targets).flat()) {
        this.gl.deleteFramebuffer(target.framebuffer);
        this.gl.deleteTexture(target.texture);
      }
    const within = (least: number, budget: number) => {
      const scale = Math.max(least, Math.sqrt((w * h) / budget));
      return this.target(Math.ceil(w / scale), Math.ceil(h / scale));
    };
    const bloom: Target[] = [];
    let cw = Math.ceil(w / 2);
    let ch = Math.ceil(h / 2);
    for (let i = 0; i < 6 && cw > 8 && ch > 8; i++) {
      bloom.push(this.target(cw, ch));
      cw = Math.ceil(cw / 2);
      ch = Math.ceil(ch / 2);
    }
    this.targets = {
      scene: this.target(w, h),
      soft: this.target(Math.ceil(w / 2), Math.ceil(h / 2)),
      softFront: this.target(Math.ceil(w / 2), Math.ceil(h / 2)),
      cloud: within(2, VOLUME_PIXELS),
      cloudClean: within(2, VOLUME_PIXELS),
      rays: within(4, RAYS_PIXELS),
      bloom,
    };
  }

  /** Lets the GPU have back everything the intro held. */
  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  /** How many passes `warm` has drawn, in the order of PASSES. */
  private warmed = 0;

  /**
   * Draws the next pass into every target it draws into, at one pixel each, sampling nothing,
   * and leaves the canvas blank: the GPU makes each pipeline, and each target's memory, a pass a
   * frame before the story, rather than on the frame that first needs it. Answers whether there
   * was any left to draw.
   */
  warm(): boolean {
    const targets = this.targets;
    if (!this.ready() || !targets) return true;
    const pass = WARMED[this.warmed];
    if (!pass) return false;
    this.warmed += 1;
    const { into, mesh } = PASSES[pass];
    const gl = this.gl;
    if (into === "noise") this.bakeNoise();
    else {
      // what was bound last may be the very target drawn into, which no draw may sample
      for (const unit of [0, 1]) this.texture(unit, null);
      // one pixel, which the frame that first draws there clears or draws over whole
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, 0, 1, 1);
      for (const level of into === "bloom" ? targets.bloom : [undefined]) {
        this.use(pass, {}, level);
        this.drawOnce(mesh);
      }
      gl.disable(gl.SCISSOR_TEST);
    }
    this.blank(false);
    return true;
  }

  /** One of `mesh`: a point, an instance or the screen's quad. */
  private drawOnce(mesh: (typeof PASSES)[Pass]["mesh"]) {
    const gl = this.gl;
    if (mesh === "screen") return this.drawScreen();
    if (mesh === "gas" || mesh === "stars") {
      gl.bindVertexArray(mesh === "gas" ? this.gasVao : this.starVao);
      return gl.drawArrays(
        gl.POINTS,
        0,
        Math.min(1, mesh === "gas" ? this.gasCount : this.starCount),
      );
    }
    const quads = mesh === "quads";
    gl.bindVertexArray(quads ? this.quadVao : this.grainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quads ? this.quadBuffer : this.grainBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array(quads ? QUAD_FLOATS : GRAIN_FLOATS),
      gl.STREAM_DRAW,
    );
    if (quads) gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, 1);
    else gl.drawArrays(gl.POINTS, 0, 1);
  }

  /** Shows nothing: the canvas black, which the page adds to the sky as nothing; or `white`,
   * which the page multiplies the sky by as nothing, as it does under a light theme's card. */
  blank(white: boolean) {
    const gl = this.gl;
    this.bind(null);
    gl.clearColor(white ? 1 : 0, white ? 1 : 0, white ? 1 : 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  render(frame: Frame) {
    const targets = this.targets;
    if (!this.ready() || !targets) return;
    const gl = this.gl;
    const { scene, soft: half, softFront, cloud, cloudClean, rays, bloom } = targets;
    const resolution = [this.width, this.height];
    gl.disable(gl.DEPTH_TEST);

    // ── the cloud, as a volume: its light, and how much of what is behind it shows ──
    const volume = frame.touring && frame.volume;
    if (volume) {
      this.bakeNoise();
      const fit = frame.volumeFit ?? 1;
      this.use("cloud", { ...frame.scene, uResolution: resolution, uNoise: 0 });
      gl.viewport(0, 0, Math.ceil(cloud.width * fit), Math.ceil(cloud.height * fit));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, this.noise ?? null);
      this.drawScreen();
      this.use("cleaned", {
        uSource: 0,
        uTexel: [1 / cloud.width, 1 / cloud.height],
        uFit: fit,
      });
      this.texture(0, cloud.texture);
      this.drawScreen();
      if (frame.shafts) {
        const { x, y, radius, strength, color } = frame.shafts;
        this.use("shafts", {
          uSource: 0,
          uResolution: resolution,
          uStar: [x, y, radius, strength],
          uColor: color,
        });
        this.texture(0, cloudClean.texture);
        this.drawScreen();
      }
    }

    // ── the soft light, at half size: nebulae and gas ──
    const soft = frame.touring && frame.soft;
    this.bind(half);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (soft) {
      this.use("nebulae", { ...frame.scene, uResolution: resolution });
      this.drawScreen();
      // with a horizon, only the gas behind it here; what is in front comes after it
      this.use("gas", {
        ...frame.scene,
        uResolution: resolution,
        uRatio: this.ratio / 2,
        uGas: 1,
        uSide: frame.lensing ? -1 : 0,
        uImage: 1,
      });
      gl.bindVertexArray(this.gasVao);
      gl.drawArrays(gl.POINTS, 0, this.gasCount);
      if (frame.lensing) {
        // the gas's lensed second image, faint, inside the ring
        this.prepare(this.linked.bodies, { uImage: -1 });
        gl.drawArrays(gl.POINTS, 0, this.gasCount);
        this.use("gasInFront", { uSide: 1, uImage: 1 });
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.POINTS, 0, this.gasCount);
      }
    }

    // ── the picture, in HDR ──
    this.bind(scene);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (soft) {
      this.use("added", { uSource: 0 });
      this.texture(0, half.texture);
      this.drawScreen();
    }
    // the cloud over what is behind it: its light added, what it hides taken away
    if (volume) {
      this.use("veiled", { uSource: 0 });
      this.texture(0, cloudClean.texture);
      this.drawScreen();
    }
    this.quadsOf("quads", frame.layers.back, resolution);
    if (frame.stars) this.starsOf(frame, resolution, -1);
    // the horizon takes everything behind it
    this.quadsOf("horizon", frame.layers.hole, resolution);
    if (soft && frame.lensing) {
      this.use("added", { uSource: 0 });
      this.texture(0, softFront.texture);
      this.drawScreen();
    }
    if (frame.stars) this.starsOf(frame, resolution, 1);
    this.quadsOf("quads", frame.layers.front, resolution);
    if (frame.dust > 0) {
      this.use("dust", { ...frame.scene, uResolution: resolution });
      this.drawScreen();
    }
    this.quadsOf("quads", frame.layers.top, resolution);
    if (volume && frame.shafts) {
      this.use("added", { uSource: 0 });
      this.texture(0, rays.texture);
      this.drawScreen();
    }

    if (frame.grains) this.grainsOf(frame.grains, resolution);

    // ── bloom: down the chain, then back up, adding as it goes ──
    let source = scene;
    bloom.forEach((level, index) => {
      this.use(
        "down",
        {
          uSource: 0,
          uTexel: [1 / source.width, 1 / source.height],
          uThreshold: index === 0 ? (frame.post.threshold ?? 0.9) : 0,
        },
        level,
      );
      this.texture(0, source.texture);
      this.drawScreen();
      source = level;
    });
    for (let i = bloom.length - 1; i > 0; i--) {
      const from = bloom[i] as Target;
      this.use("up", { uSource: 0, uTexel: [1 / from.width, 1 / from.height] }, bloom[i - 1]);
      this.texture(0, from.texture);
      this.drawScreen();
    }

    // ── the final picture ──
    const ripples = this.ripples;
    for (let i = 0; i < 16; i++) ripples[i] = frame.post.ripples[i] ?? 0;
    this.use("composite", {
      uScene: 0,
      uBloom: 1,
      uResolution: resolution,
      uExposure: frame.post.exposure,
      uBloomStrength: frame.post.bloom,
      uChroma: frame.post.chroma,
      uGrain: frame.post.grain,
      uTime: frame.post.time,
      uShadow: frame.post.shadow,
      uDarkening: frame.grains?.darkening ? 1 : 0,
      "uRipples[0]": ripples,
    });
    this.texture(0, scene.texture);
    this.texture(1, (bloom[0] as Target).texture);
    this.drawScreen();
  }

  private grainsOf(grains: GrainFrame, resolution: number[]) {
    const gl = this.gl;
    this.use("grains", {
      uResolution: resolution,
      uRatio: this.ratio,
      uFrom: grains.from,
      uTo: grains.to,
      uZoom: grains.zoom,
      uTime: grains.time,
      uInk: grains.ink,
      uGlint: grains.glint,
      uInkWas: grains.inkWas,
      uGlintWas: grains.glintWas,
      uWave: grains.wave,
      uFade: grains.fade,
      uDarkening: grains.darkening ? 1 : 0,
    });
    gl.bindVertexArray(this.grainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, grains.data, gl.STREAM_DRAW);
    gl.drawArrays(gl.POINTS, 0, grains.data.length / GRAIN_FLOATS);
  }

  private starsOf(frame: Frame, resolution: number[], side: number) {
    const gl = this.gl;
    this.use("stars", {
      ...frame.scene,
      uResolution: resolution,
      uRatio: this.ratio,
      uGas: 0,
      uSide: side,
      uImage: 1,
    });
    gl.bindVertexArray(this.starVao);
    gl.drawArrays(gl.POINTS, 0, this.starCount);
    if (side < 0 && frame.lensing) {
      // the lensed second image of what is behind, on the far side of the ring
      this.prepare(this.linked.bodies, { uImage: -1 });
      gl.drawArrays(gl.POINTS, 0, this.starCount);
    }
  }

  private quadsOf(pass: "quads" | "horizon", layer: Layer, resolution: number[]) {
    if (!layer.count) return;
    const gl = this.gl;
    this.use(pass, { uResolution: resolution });
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, layer.data, gl.STREAM_DRAW, 0, layer.count * QUAD_FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, layer.count);
  }

  private drawScreen() {
    const gl = this.gl;
    gl.bindVertexArray(this.screenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** Draws with `pass` from here on: into its target (a bloom `level`), blending as it says, with
   * its program and `uniforms`. */
  private use(pass: Pass, uniforms: Uniforms, level?: Target) {
    const { program, into, blend } = PASSES[pass];
    const targets = this.targets;
    if (into === "canvas") this.bind(null);
    else if (into === "bloom") level && this.bind(level);
    else if (into !== "noise" && targets) this.bind(targets[into]);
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
    if (blend === "add") gl.blendFunc(gl.ONE, gl.ONE);
    else if (blend === "veil") gl.blendFunc(gl.ONE, gl.SRC_ALPHA);
    else gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
  }

  private texture(unit: number, texture: WebGLTexture | null) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  /** Bakes the cloud's tiling 3D noise, once: a few milliseconds of the GPU's, never the page's. */
  private bakeNoise() {
    if (this.noise) return;
    const gl = this.gl;
    const texture = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      NOISE_SIZE,
      NOISE_SIZE,
      NOISE_SIZE,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
      gl.texParameteri(gl.TEXTURE_3D, wrap, gl.REPEAT);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    this.bound = framebuffer;
    gl.viewport(0, 0, NOISE_SIZE, NOISE_SIZE);
    for (let layer = 0; layer < NOISE_SIZE; layer++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, layer);
      this.use("noise", { uLayer: layer });
      this.drawScreen();
    }
    gl.deleteFramebuffer(framebuffer);
    this.noise = texture;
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
      } else if (name.endsWith("[0]")) {
        const size = name.startsWith("uRipples") || name.startsWith("uWash[") ? 4 : 3;
        if (size === 4) gl.uniform4fv(location, value as Float32List);
        else gl.uniform3fv(location, value as Float32List);
      } else if (value.length === 2) gl.uniform2fv(location, value as Float32List);
      else if (value.length === 3) gl.uniform3fv(location, value as Float32List);
      else if (value.length === 4) gl.uniform4fv(location, value as Float32List);
    }
  }
}

const INTS = new Set(["uForm", "uWas", "uGas", "uSource", "uScene", "uBloom", "uNoise"]);
