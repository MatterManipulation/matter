import type { Shape } from "../../nucleus-streams.ts";

/** The intro's beats in seconds from when the person picks a particle. */
export const BEATS = {
  lean: 0.35, // the particle brightens, and the view starts to move in on it
  flown: 3.2, // the word has flown past: one point of light in the dark
  cloud: 11.0, // the cloud a star forms in starts to show around it, and the view draws back
  pour: 12.6, // what is left of the words pours into the cloud
} as const;

/** Where the tour starts in the intro's time: its cloud is 1.35 s into its gathering as it starts
 * to show. Every time in T is from it. */
export const TOUR = BEATS.cloud - 1.35;

/** The tour's timeline, in seconds from TOUR. */
export const T = {
  dawn: 2.6, // seconds the cloud takes to come up out of the dark around the point of light
  collapse: 4.4, // the view has drawn back: the cloud starts to fall in on itself, slowly enough to watch it gather
  ignite: 11.0, // its core gets hot enough to shine: a star, whose light blows its cocoon away
  swell: 14.5, // its core's fuel spent, it swells slowly into a red supergiant
  fail: 18.5, // its core gives way and falls in, a moment before the supernova
  rise: 35.2, // the tour over, the galaxy flies up into the title bar
  riseFor: 2.4,
  handOff: 0.4, // the galaxy in the title bar takes over, fading in as the intro's fades out
  word: 38.4, // what is left gathers into the word
  under: 39.7, // and the line under it, which waits
  next: 40.9, // the way on shows
} as const;

/** The script as it plays, each line reshaping into the next, in seconds from when the person
 * picks a particle. One thought: every line picks up from the one before, across the star's life,
 * which plays without words. */
export const SCRIPT = [
  { at: 3.3, line: "That's a quark." },
  { at: 6.2, line: "You're made of them." },
  { at: 8.7, line: "So is everything you've ever touched." },
  {
    at: TOUR + 30.0,
    line: "It took gravity billions of years to shape quarks into a galaxy.",
  },
  { at: TOUR + 35.0, line: "Your agent needs one sentence." },
] as const;

/** The middle of the scene, where the view moves in and the tour's cloud gathers. */
export const sceneCentre = (width: number, height: number) => ({ x: width / 2, y: height * 0.44 });

/** What the first screen asks. */
export const ASK = "What should Matter call you?";
/** What it says once it knows, or doesn't: the person's own name if they gave one. */
export const pickLine = (name: string) => (name ? `${name}, pick a particle.` : "Pick a particle.");
/** How long it waits for a particle to be picked before picking one itself. */
export const PICK_WAIT = 7;

/** The word the intro opens and ends on, in particles. */
export const TITLE = "Matter";
/** Seconds its particles take to gather, from its first frame; the way on shows once it has formed. */
export const TITLE_FORMS = 2.2;

/** The line under it at the end. */
export const LINE = "Yours to shape";

/** What the story says at `t` seconds from when the person picks a particle: its words are drawn,
 * so a screen reader hears them from this. */
export function spokenAt(t: number): string {
  if (t >= TOUR + T.word) return `${TITLE}. ${LINE}.`;
  let said = "";
  for (const { at, line } of SCRIPT) if (t >= at) said = line;
  // the story's first three lines have gone once the cloud has taken them
  return t < BEATS.pour + 1 || t >= (SCRIPT[3]?.at ?? 0) ? said : "";
}

/** How the intro looks at the galaxy: how near, from how high above its plane,
 * how turned, and how much nearer things grow. */
export interface Camera {
  zoom: number;
  elevation: number;
  roll: number;
  perspective: number;
}

/** What the intro's matter is at a moment: the mark's shapes, and before them
 * the cloud that collapses into a star. */
export type Form = Shape | "star";

/** The tour, as it would happen: a cloud collapses into a star; the star goes
 * supernova, leaving a pulsar in its nebula; the pulsar feeds on the nebula
 * until it collapses into a black hole; a galaxy unfolds around the black
 * hole; and the galaxy flies home to the title bar. */
export const SCENES: readonly [
  { at: number; form: Form; camera: Camera },
  ...{ at: number; form: Form; camera: Camera }[],
] = [
  // nearly edge-on to the disk the star forms in, so its dark lane crosses the core
  { at: 0, form: "star", camera: { zoom: 1.1, elevation: 0.26, roll: 0.05, perspective: 0.25 } },
  {
    at: 18.9,
    form: "pulsar",
    camera: { zoom: 1.15, elevation: 0.32, roll: 0.1, perspective: 0.25 },
  },
  { at: 24.7, form: "blackHole", camera: { zoom: 1.4, elevation: 0.2, roll: 0, perspective: 0.2 } },
  { at: 29.5, form: "galaxy", camera: { zoom: 1, elevation: 0.9, roll: -0.2, perspective: 0.3 } },
];
/** Seconds the pulsar takes to fall in on itself before the black hole opens. */
export const IMPLODE = 0.6;
/** Seconds the supernova's blast takes to carry the star's matter out of sight. */
export const BLAST = 1.8;
/** Seconds before its collapse the pulsar starts feeding on its nebula and spinning up. */
export const FEEDING = 2.8;
/** Seconds a galaxy takes to unfold. */
export const CHANGE = 2.4;
/** The view the galaxy rests in, in the title bar: seen from a little above, flat. */
export const REST: Camera = { zoom: 1, elevation: Math.asin(0.4), roll: 0, perspective: 0 };

/** The scene showing at `t` seconds into the intro. */
export function sceneAt(t: number): number {
  let index = 0;
  SCENES.forEach((scene, i) => {
    if (scene.at <= t) index = i;
  });
  return index;
}

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const frac = (v: number) => v - Math.floor(v);
export const easeOut = (k: number) => 1 - (1 - clamp(k)) ** 3;
export const easeIn = (k: number) => clamp(k) ** 3;
export const easeInOutSine = (k: number) => (1 - Math.cos(Math.PI * clamp(k))) / 2;
export const easeInOutCubic = (k: number) => {
  const x = clamp(k);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
/** Smoothstep: 0 before `a`, 1 after `b`. */
export const smooth = (a: number, b: number, v: number) => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
/** Quintic: no jump in acceleration at either end or in the middle. */
export const easeInOut = (k: number) => {
  const x = clamp(k);
  return x * x * x * (10 + x * (-15 + 6 * x));
};
