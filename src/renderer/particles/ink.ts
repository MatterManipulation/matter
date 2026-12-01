import type { Spot } from "./grains.ts";

/** A line of text as particles will set it: each letter's spots, in the order typed. */
export interface Ink {
  letters: Spot[][];
  /** Its width as set, CSS px. */
  width: number;
}

/** One canvas for all of it: measuring is done on every key. */
let context: CanvasRenderingContext2D | null | undefined;
const scratch = () => {
  context ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  return context;
};

const reader = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** `text` as people count its letters: a letter and its marks are one, however they were typed
 * (ș as one character or as s and a comma), as is an emoji. */
export function lettersOf(text: string): string[] {
  return Array.from(reader.segment(text.normalize("NFC")), ({ segment }) => segment);
}

/** Text is drawn at twice its size to be read back, so a step under a pixel still lands true. */
const OVER = 2;

/** Where the ink of `text` is, set in `font` at `size` px around (cx, cy), about `step` px apart,
 * each spot wandering within its cell so the type reads as grains rather than a grid. */
export function inkOf(
  text: string,
  font: string,
  size: number,
  step: number,
  cx: number,
  cy: number,
  random: () => number,
): Ink {
  const glyphs = lettersOf(text);
  const context = scratch();
  if (!context) return { letters: glyphs.map(() => []), width: 0 };
  const joined = glyphs.join("");
  const face = (px: number) => `600 ${px}px ${font}`;
  context.font = face(size);
  const width = context.measureText(joined).width;
  let so = "";
  const edges = glyphs.map((glyph) => {
    so += glyph;
    return context.measureText(so).width;
  });
  // room for what stands above and hangs below a letter: Â, Ș, and more in other scripts
  const canvas = context.canvas;
  canvas.width = Math.ceil((width + size) * OVER);
  canvas.height = Math.ceil(size * 2.4 * OVER);
  context.font = face(size * OVER);
  context.textBaseline = "middle";
  context.fillStyle = "#fff";
  const left = (size / 2) * OVER;
  context.fillText(joined, left, canvas.height / 2);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const letters: Spot[][] = glyphs.map(() => []);
  const stride = step * OVER;
  for (let y = 0; y < canvas.height; y += stride)
    for (let x = 0; x < canvas.width; x += stride) {
      if ((data[(Math.round(y) * canvas.width + Math.round(x)) * 4 + 3] ?? 0) <= 140) continue;
      const along = (x - left) / OVER;
      let letter = edges.findIndex((edge) => along < edge);
      if (letter < 0) letter = edges.length - 1;
      letters[letter]?.push({
        x: cx - width / 2 + along + (random() - 0.5) * step,
        y: cy + (y - canvas.height / 2) / OVER + (random() - 0.5) * step,
      });
    }
  return { letters, width };
}

/** The lines `text` breaks into to fit `room` px, as `measure` says. */
export function wrapped(text: string, room: number, measure: (line: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line ? `${line} ${word}` : word;
    if (line && measure(longer) > room) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  if (line) lines.push(line);
  return lines;
}

/** The same number of lines as `wrapped` gives, as even as they can be: no word left alone below. */
export function balanced(text: string, room: number, measure: (line: string) => number): string[] {
  const lines = wrapped(text, room, measure);
  let best = lines;
  let low = 0;
  let high = room;
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    const tried = wrapped(text, middle, measure);
    if (tried.length <= lines.length) {
      best = tried;
      high = middle;
    } else low = middle;
  }
  return best;
}

/** How wide `text` is in `font` at `size` px. */
export function widthOf(text: string, font: string, size: number): number {
  const measuring = scratch();
  if (!measuring) return 0;
  measuring.font = `600 ${size}px ${font}`;
  return measuring.measureText(text.normalize("NFC")).width;
}
