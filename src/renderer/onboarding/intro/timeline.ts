/** What the first screen asks. */
export const ASK = "What should Matter call you?";

/** The word the intro opens and ends on, in particles. */
export const TITLE = "Matter";
/** Seconds its particles take to gather, from its first frame; the way on shows once it has formed. */
export const TITLE_FORMS = 2.2;

/** The line under it at the end. */
export const LINE = "Yours to shape";

/** The end's two words: the person's name, which stays as they wrote it, with Matter in the line
 * under it; or, with no name, the word the intro opened on. */
export function endFor(name: string): { word: string; line: string } {
  return name ? { word: name, line: `${TITLE} is yours to shape` } : { word: TITLE, line: LINE };
}

/** The end's beats, in seconds from when the person gives their name (or doesn't): what was asked
 * goes back to dust, and so does the word when there is no name, which gathers into it again, then
 * into the line under it (at once under a name, which stays); then the way on shows. */
export const BEATS = {
  word: 1.0,
  under: 2.3,
  next: 3.5,
} as const;

/** What the intro says at `t` seconds from the name: its words are drawn, so a screen reader hears
 * them from this. */
export function spokenAt(t: number, name = ""): string {
  const { word, line } = endFor(name);
  return t >= BEATS.word ? `${word}. ${line}.` : "";
}

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const easeInOutSine = (k: number) => (1 - Math.cos(Math.PI * clamp(k))) / 2;
