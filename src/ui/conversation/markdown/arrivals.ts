/** How long words take to fade in once they arrive. */
export const ARRIVING_MS = 420;

/** Words that arrived as an answer streams: where they begin in the answer's
 * Markdown, and when they came. Each reaches to where the next begins. */
export interface Arrival {
  from: number;
  at: number;
}

/**
 * An answer's arrivals while it streams, kept for the whole answer, apart
 * from how its blocks split: a block split off or merged keeps the arrivals
 * of its words, so nothing shown fades again. What came longer ago than a
 * fade lasts is forgotten.
 */
export class ArrivalLog {
  private text: string;
  private arrivals: Arrival[] = [];

  /** Words already there when the answer is first drawn arrive then, if it streams. */
  constructor(text: string, streaming: boolean) {
    this.text = streaming ? "" : text;
  }

  /** The arrivals once `text` is drawn at `now`: what it adds to the last
   * text, when it streams. Drawing the same text again adds nothing. */
  seen(text: string, streaming: boolean, now: number): readonly Arrival[] {
    if (streaming && text !== this.text) {
      let from = 0;
      const shared = Math.min(text.length, this.text.length);
      while (from < shared && text.charCodeAt(from) === this.text.charCodeAt(from)) from++;
      if (from < text.length) this.arrivals.push({ from, at: now });
    }
    this.text = text;
    this.arrivals = this.arrivals.filter((arrival) => now - arrival.at < ARRIVING_MS);
    return this.arrivals;
  }
}

/** A block's share of an answer's arrivals, in the block's own Markdown. */
export interface Span {
  from: number;
  to: number;
  at: number;
}

/** The arrivals that reach into the block at `at` in its answer, measured in the block. */
export function spansIn(arrivals: readonly Arrival[], block: { at: number; text: string }): Span[] {
  const sorted = [...arrivals].sort((a, b) => a.from - b.from);
  return sorted.flatMap((arrival, index) => {
    const from = arrival.from - block.at;
    const to = (sorted[index + 1]?.from ?? Number.POSITIVE_INFINITY) - block.at;
    return to > 0 && from < block.text.length
      ? [{ from: Math.max(0, from), to, at: arrival.at }]
      : [];
  });
}

/** A node of the drawn tree, as far as marking arrivals, and reading images
 * as words (`imagesAsWords`), touch it. */
export interface DrawnNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: DrawnNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/**
 * Marks what arrived in a drawn block: the words of each span go in a span
 * element that says when they came, which draws them fading in from then;
 * the rest stays as it was. Words are placed by where the Markdown wrote
 * them (`source`), so a block that takes another shape as it grows (a `**`
 * closing into bold) marks just the words that came. A line a soft break
 * split off has no position: it is placed where its words next appear after
 * the text before it. Code blocks draw their own text and aren't marked.
 */
export function markArrivals(tree: DrawnNode, source: string, spans: readonly Span[]): void {
  let cursor = 0;
  const visit = (node: DrawnNode) => {
    node.children = node.children?.flatMap((child) => {
      if (child.type === "element" && child.tagName === "pre") {
        cursor = Math.max(cursor, child.position?.end.offset ?? cursor);
        return [child];
      }
      if (child.type !== "text" || child.value === undefined) {
        visit(child);
        return [child];
      }
      const place = placeOf(child, source, cursor);
      cursor = Math.max(cursor, place.end);
      return pieces(child, place, spans);
    });
  };
  visit(tree);
}

/** Where a text node's words are in the Markdown. */
function placeOf(node: DrawnNode, source: string, cursor: number): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start !== undefined && end !== undefined) return { start, end };
  const value = node.value ?? "";
  // Space the tree adds between elements is no words of the Markdown's.
  const found = value.trim() ? source.indexOf(value, cursor) : -1;
  return found < 0 ? { start: cursor, end: cursor } : { start: found, end: found + value.length };
}

/** A text node split where spans begin and end, each span's words marked. */
function pieces(node: DrawnNode, place: { start: number; end: number }, spans: readonly Span[]) {
  const value = node.value ?? "";
  const { start, end } = place;
  // Where a Markdown offset falls in the words: exactly when they are their
  // Markdown, else counted from their end (escapes and marks come first).
  const at = (offset: number) =>
    Math.min(
      value.length,
      Math.max(0, end - start === value.length ? offset - start : value.length - (end - offset)),
    );
  const out: DrawnNode[] = [];
  let done = 0;
  for (const span of spans) {
    if (span.to <= start || span.from >= end) continue;
    const from = Math.max(done, at(Math.max(span.from, start)));
    const to = at(Math.min(span.to, end));
    if (to <= from) continue;
    if (from > done) out.push({ type: "text", value: value.slice(done, from) });
    out.push({
      type: "element",
      tagName: "span",
      properties: { dataArrived: span.at },
      children: [{ type: "text", value: value.slice(from, to) }],
    });
    done = to;
  }
  if (!out.length) return [node];
  if (done < value.length) out.push({ type: "text", value: value.slice(done) });
  return out;
}
