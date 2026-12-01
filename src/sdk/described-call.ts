import { QUARK_LIMITS } from "./limits.ts";

const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/u;
const CONTROL_OR_SPACE = /[\p{Cc}\s]+/gu;
/** What can reorder or hide a line's words, each kept only where writing
 * needs it (`kept`): every Bidi_Control (U+061C, U+200E-U+200F,
 * U+202A-U+202E, U+2066-U+2069) and every Default_Ignorable_Code_Point (zero
 * widths, soft hyphen, fillers, variation selectors, tags…). */
const HIDING = /[\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/u;
const ZERO_WIDTH_JOINERS = new Set(["\u200c", "\u200d"]);
const VARIATION_SELECTOR = /[\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u;
const TAG = /[\u{e0020}-\u{e007f}]/u;
const BLACK_FLAG = "\u{1f3f4}";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Whether a code point draws (or, a variation selector, picks how its base draws). */
const draws = (point: string | undefined) =>
  point !== undefined && (!HIDING.test(point) || VARIATION_SELECTOR.test(point));

/** Whether `points[at]`, one that can't be seen, stays where it is: a joiner
 * (ZWNJ, ZWJ) between two characters that draw, as in an emoji sequence or a
 * Persian word; a variation selector right after a character that shows; a
 * tag in a flag's sequence, after its black flag. Bidi controls and every
 * other one go. */
function kept(points: readonly string[], at: number): boolean {
  const point = points[at] ?? "";
  if (ZERO_WIDTH_JOINERS.has(point)) return draws(points[at - 1]) && draws(points[at + 1]);
  if (VARIATION_SELECTOR.test(point)) {
    const base = points[at - 1];
    return base !== undefined && !HIDING.test(base);
  }
  if (!TAG.test(point)) return false;
  let start = at;
  while (start > 0 && TAG.test(points[start - 1] ?? "")) start--;
  return points[start - 1] === BLACK_FLAG;
}

/** `text` without what would hide or reorder its words. */
function shown(text: string): string {
  const points = Array.from(text);
  return points.filter((point, at) => !HIDING.test(point) || kept(points, at)).join("");
}

/** The first whole characters within `max`, keeping at least `min` code
 * points even when their last grapheme takes the prefix over `max`. */
function cut(line: string, max: number, min = 0): string {
  let out = "";
  let count = 0;
  for (const { segment } of graphemes.segment(line)) {
    const size = Array.from(segment).length;
    if (count + size > max && count >= min) break;
    out += segment;
    count += size;
  }
  return out;
}

/** Says a call with its literal words intact, sharing the line's room among
 * names, longest first. A shortened name keeps its first whole grapheme
 * and its eight-code-point floor; if those cannot fit, Matter's cut applies.
 * Finite numbers stay as written; other values throw a TypeError naming
 * their interpolation position. */
export function callLine(
  parts: TemplateStringsArray,
  ...values: readonly (string | number)[]
): string {
  const names = values.map((value, at) => {
    if (typeof value === "string") return shown(value).replace(CONTROL_OR_SPACE, " ").trim();
    if (typeof value === "number" && Number.isFinite(value)) return undefined;
    throw new TypeError(`callLine interpolation ${at + 1} must be a string or a finite number`);
  });
  const lengths = names.map((name) => Array.from(name ?? "").length);
  const floors = lengths.map((length) => Math.min(8, length));
  const literalSize =
    parts.reduce((size, part) => size + Array.from(part).length, 0) +
    values.reduce<number>(
      (size, value) => size + (typeof value === "number" ? Array.from(String(value)).length : 0),
      0,
    );
  const available = Math.max(
    QUARK_LIMITS.describedMax - literalSize,
    floors.reduce((size, floor) => size + floor, 0),
  );
  // Find the highest shared ceiling that fits. Lowering it shortens the
  // longest names first, without walking every character of a long name.
  let low = 0;
  let high = lengths.reduce((longest, length) => Math.max(longest, length), 0);
  while (low < high) {
    const ceiling = Math.ceil((low + high) / 2);
    const size = lengths.reduce(
      (sum, length, at) => sum + Math.max(floors[at] ?? 0, Math.min(length, ceiling)),
      0,
    );
    if (size <= available) low = ceiling;
    else high = ceiling - 1;
  }
  const budgets = lengths.map((length, at) => Math.max(floors[at] ?? 0, Math.min(length, low)));
  let room = available - budgets.reduce((size, budget) => size + budget, 0);
  return parts.reduce((line, part, at) => {
    if (at === values.length) return line + part;
    const value = values[at];
    const name = names[at];
    if (name === undefined) return line + part + String(value);
    let budget = budgets[at] ?? 0;
    const length = lengths[at] ?? 0;
    if (room > 0 && budget < length) {
      budget++;
      room--;
    }
    if (budget >= length) return line + part + name;
    // The floor preserves whole graphemes, even over budget. Trimming a
    // trailing space may leave “Launch…”: don't add a glyph just to count it.
    const prefix = cut(name, budget - 1, (floors[at] ?? 0) - 1);
    return line + part + (prefix === name ? name : `${prefix.trimEnd()}…`);
  }, "");
}

/**
 * A tool's line for one call (`describe`) as Matter shows it: its first line
 * that says something, without what could hide or reorder its words
 * (`HIDING`, less what writing needs: `kept`), its other control characters
 * and runs of space made one space, and cut at a whole character to
 * `QUARK_LIMITS.describedMax` code points, the last of them "…". None for
 * anything but text, or text with nothing to show.
 */
export function describedLine(said: unknown): string | undefined {
  if (typeof said !== "string") return undefined;
  const line = said
    .split(LINE_BREAK)
    .map((each) => shown(each).replace(CONTROL_OR_SPACE, " ").trim())
    .find(Boolean);
  if (!line) return undefined;
  const max = QUARK_LIMITS.describedMax;
  return Array.from(line).length <= max ? line : `${cut(line, max - 1).trimEnd()}…`;
}
