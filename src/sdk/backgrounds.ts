import type { ThemePalette } from "./appearance.ts";

/** Matter's animation clock, as a background steps on it: a few steps a
 * second, and none while the window is hidden. */
export interface BackgroundClock {
  /** Milliseconds between steps. */
  readonly ms: number;
  /** The step it is now, for a first frame painted before the next comes. */
  now(): number;
  /** Calls `listener` at each step until the returned function is called. */
  subscribe(listener: (step: number) => void): () => void;
}

/** What every background paints from. A background moves only on `clock`,
 * paints what never changes once per palette and size, and paints one
 * frame and steps no more while `still`. */
export interface BackgroundProps {
  palette: ThemePalette;
  /** The stage's size, in CSS pixels. */
  viewport: { width: number; height: number };
  /** The title row's room clear of the window's buttons, in CSS pixels from
   * the stage's left edge. */
  titleRow: { left: number; right: number };
  /** Matter's page is compact: one window fills it under one row, when two
   * panes don't fit across it or a finger's page is under 600 px tall, the
   * frame's own `isCompact`. */
  compact: boolean;
  /** The person asked for reduced motion. */
  still: boolean;
  clock: BackgroundClock;
}

/** A background as the person's choice keeps it: the quark that draws it,
 * and its name in that quark's quark.json. */
export interface BackgroundRef {
  quark: string;
  name: string;
}

/** One string per background, for keys and controls; never read back. */
export const backgroundKey = ({ quark, name }: BackgroundRef) => `${quark}/${name}`;
