import { imageSource } from "./image-source.ts";

/** What Matter reads in an answer's Markdown beyond CommonMark and its tables,
 * task lists and footnotes: callouts, formulas, whether a fence has closed,
 * and heading anchors. */

/** A node of the Markdown tree, as far as Matter's reading touches it. */
interface MarkdownNode {
  type: string;
  depth?: number;
  url?: string;
  identifier?: string;
  value?: string;
  lang?: string | null;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hProperties?: Record<string, unknown> };
}

export const CALLOUTS = ["note", "tip", "important", "warning", "caution"] as const;
export type Callout = (typeof CALLOUTS)[number];

const MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*/i;

/** A callout's kind, when a quote's first text starts with its marker alone on
 * its line (`[!NOTE]`), and the words after that line. `next` is the node
 * that follows the text in its paragraph, if any. */
export function calloutOf(
  text: string,
  next: string | undefined,
): { kind: Callout; rest: string } | undefined {
  const marker = MARKER.exec(text);
  if (!marker) return undefined;
  const after = text.slice(marker[0].length);
  const line = /^\r?\n/.exec(after);
  if (!line && (after !== "" || (next !== undefined && next !== "break"))) return undefined;
  return {
    kind: (marker[1] ?? "").toLowerCase() as Callout,
    rest: after.slice(line?.[0].length ?? 0),
  };
}

/** How a math span draws: `$…$` and `\(…\)` in the text, `$$…$$` and
 * `\[…\]` on a line of their own, or undefined for words. One dollar each
 * side is a formula only when its inside neither starts nor ends with a space
 * and no digit follows it, so "$5 and $10" stays prices. `after` is what
 * follows the span. */
export function formulaOf(span: string, after: string): "inline" | "display" | undefined {
  if (span.startsWith("\\")) {
    if (span.slice(2, -2).trim() === "") return undefined;
    return span.charAt(1) === "[" ? "display" : "inline";
  }
  if (span.startsWith("$$")) return "display";
  const inside = span.slice(1, -1);
  return inside !== "" && inside.trim() === inside && !/^\d/.test(after) ? "inline" : undefined;
}

type Code = number | null;
type State = (code: Code) => State | undefined;
interface Effects {
  enter(type: string): { type: string };
  exit(type: string): void;
  consume(code: Code): void;
}

const BACKSLASH = 92;
// `\(` closes with `\)`, `\[` with `\]`.
const CLOSER: Partial<Record<number, number>> = { 40: 41, 91: 93 };
// Line endings, which micromark gives as codes below -2.
const lineEnding = (code: Code) => code !== null && code < -2;

/** `\(…\)` and `\[…\]`, read as math as remark-math reads `$…$`: its
 * own tokens, so remark-math makes the same nodes of them. Tried before a
 * backslash escapes the bracket; inside, a backslash and what follows it are
 * the formula's (`\\` included), and inside code nothing is read. */
function tokenizeTex(effects: Effects, ok: State, nok: State): State {
  let closer: number | undefined;
  let sequence: { type: string } | undefined;
  const between: State = (code) => {
    if (code === null) return nok(code);
    if (lineEnding(code)) {
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      return between;
    }
    if (code === BACKSLASH) {
      sequence = effects.enter("mathTextSequence");
      effects.consume(code);
      return escaped;
    }
    effects.enter("mathTextData");
    return data(code);
  };
  const data: State = (code) => {
    if (code === null || lineEnding(code) || code === BACKSLASH) {
      effects.exit("mathTextData");
      return between(code);
    }
    effects.consume(code);
    return data;
  };
  const escaped: State = (code) => {
    if (code === closer) {
      effects.consume(code);
      effects.exit("mathTextSequence");
      effects.exit("mathText");
      return ok;
    }
    // Not the end: a command, or an escaped character.
    if (sequence) sequence.type = "mathTextData";
    if (code === null || lineEnding(code)) {
      effects.exit("mathTextData");
      return between(code);
    }
    effects.consume(code);
    return data;
  };
  return (code) => {
    effects.enter("mathText");
    effects.enter("mathTextSequence");
    effects.consume(code);
    return (next) => {
      closer = next === null ? undefined : CLOSER[next];
      if (closer === undefined) return nok(next);
      effects.consume(next);
      effects.exit("mathTextSequence");
      return between;
    };
  };
}

const TEX_DELIMITERS = {
  text: { [BACKSLASH]: { name: "texMath", tokenize: tokenizeTex, add: "before" } },
};

/** Whether a fenced block's source ends with its closing fence: an unclosed
 * one is still being written. A block with no fence (indented code) is whole. */
export function fenceClosed(source: string): boolean {
  const lines = source.split("\n");
  const fence = /^(`{3,}|~{3,}|\${2,})/.exec(lines[0] ?? "")?.[1];
  if (!fence) return true;
  // Inside a list item or a quote, the closing fence follows the container's own marks.
  const last = (lines.length > 1 ? lines.at(-1) : undefined)?.replace(/^[ \t>]*/, "").trimEnd();
  return (
    last !== undefined &&
    last.charAt(0) === fence.charAt(0) &&
    /^(`+|~+|\$+)$/.test(last) &&
    last.length >= fence.length
  );
}

const sliceOf = (source: string, node: MarkdownNode) =>
  source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);

function markCallout(quote: MarkdownNode): void {
  const paragraph = quote.children?.[0];
  const text = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
  if (!paragraph?.children || text?.type !== "text") return;
  const callout = calloutOf(text.value ?? "", paragraph.children[1]?.type);
  if (!callout) return;
  quote.data = { ...quote.data, hProperties: { dataCallout: callout.kind } };
  if (callout.rest) {
    text.value = callout.rest;
    return;
  }
  // The marker was the line's all: it goes, with the break after it.
  paragraph.children.splice(0, paragraph.children[1]?.type === "break" ? 2 : 1);
  if (paragraph.children.length === 0) quote.children?.shift();
}

function read(node: MarkdownNode, source: string): void {
  if (node.type === "blockquote") markCallout(node);
  const children = node.children ?? [];
  for (const [index, child] of children.entries()) {
    if (child.type === "math") {
      // Display math draws as a `math` code block does: one way for both.
      children[index] = {
        type: "code",
        lang: "math",
        value: child.value,
        position: child.position,
      };
    } else if (child.type === "inlineMath") {
      const span = sliceOf(source, child);
      const end = child.position?.end.offset ?? 0;
      const formula = formulaOf(span, source.slice(end, end + 1));
      // Words as Markdown would show them: an empty `\(\)` loses its backslashes.
      if (!formula)
        children[index] = {
          type: "text",
          value: span.startsWith("\\")
            ? `${span.charAt(1)}${span.slice(2, -2)}${span.at(-1)}`
            : span,
        };
      else if (formula === "display")
        child.data = {
          ...child.data,
          hProperties: { className: ["language-math", "math-display"] },
        };
    }
    const now = children[index];
    if (now?.type === "code") {
      const complete = fenceClosed(sliceOf(source, now));
      now.data = { ...now.data, hProperties: { ...now.data?.hProperties, dataComplete: complete } };
    }
    if (now) read(now, source);
  }
}

/** The remark plugin that reads it all: `\(…\)` and `\[…\]` as it parses,
 * beside remark-math, then the tree once tables and math are parsed and
 * before line breaks are, since a callout's marker ends its own line. */
export function remarkMatter(this: { data(): object }) {
  // The parser's extensions, where remark-math puts its own.
  const data = this.data() as { micromarkExtensions?: unknown[] };
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), TEX_DELIMITERS];
  return (tree: object, file: { value: unknown }) => read(tree as MarkdownNode, String(file.value));
}

/** Each heading's anchor, as links in Markdown name them: lowercased, its
 * punctuation dropped and its spaces hyphens, a repeat numbered from 1. */
export function anchors(headings: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return headings.map((heading) => {
    const base = heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}-${count}` : base;
  });
}

const BR = /^<br\s*\/?>$/i;
const DROP_EMPTY = new Set(["paragraph", "link", "linkReference", "blockquote"]);
const wordsOf = (n: MarkdownNode): string => n.value ?? n.children?.map(wordsOf).join("") ?? "";

/** Trim a quark README's Markdown tree for the Marketplace page: drop HTML
 * (keeping inline `<br>` as a break), non-web pictures, an h1 matching `title`,
 * and containers left empty. */
export function remarkReadme(title: string) {
  const want = title.trim().toLowerCase();
  return () => (tree: object) => {
    const defs = new Map<string, string>();
    const readDefs = (n: MarkdownNode) => {
      if (n.type === "definition" && n.identifier && n.url)
        defs.set(n.identifier.toLowerCase(), n.url);
      n.children?.forEach(readDefs);
    };
    const prune = (n: MarkdownNode, root: boolean) => {
      if (!n.children) return;
      n.children = n.children.flatMap((c, i, all) => {
        if (c.type === "html")
          return !root && BR.test(c.value ?? "") && all[i + 1] && all[i + 1]?.type !== "break"
            ? [{ type: "break" }]
            : [];
        const url =
          c.type === "image"
            ? (c.url ?? "")
            : c.type === "imageReference"
              ? defs.get((c.identifier ?? "").toLowerCase())
              : undefined;
        if (url !== undefined && !["remote", "data"].includes(imageSource(url))) return [];
        const had = Boolean(c.children?.length);
        prune(c, false);
        if (c.type === "heading" && c.depth === 1 && want)
          if (wordsOf(c).trim().toLowerCase() === want) return [];
        return had &&
          DROP_EMPTY.has(c.type) &&
          (c.children ?? []).every((k) => k.type === "text" && !k.value?.trim())
          ? []
          : [c];
      });
    };
    readDefs(tree as MarkdownNode);
    prune(tree as MarkdownNode, true);
  };
}
