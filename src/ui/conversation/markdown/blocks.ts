/** One of an answer's Markdown blocks: where it starts in the answer, and its
 * text. Each draws as a Markdown document of its own. */
export interface Block {
  at: number;
  text: string;
}

/** What reaches across blocks: a link reference or footnote definition, or
 * raw HTML that may hold blank lines. An answer with one parses whole. */
const WHOLE =
  /^ {0,3}(?:\[(?:[^\]\\\n]|\\.)+\]:|<(?:script|pre|style|textarea)[\s>]|<!--|<\?|<![A-Za-z]|<!\[CDATA\[)/im;

/** A fence opening a code block or display math. A backtick or dollar fence's
 * info may hold no fence character, or it is no fence at all. */
const OPENING = /^ {0,3}(`{3,}|~{3,}|\${2,})(.*)$/;
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;

type Fence = { char: string; length: number };

function opening(line: string): Fence | undefined {
  const match = OPENING.exec(line);
  const run = match?.[1];
  if (!run) return undefined;
  const char = run.charAt(0);
  if (char !== "~" && match[2]?.includes(char)) return undefined;
  return { char, length: run.length };
}

function closes(fence: Fence, line: string): boolean {
  const run = /^ {0,3}(`+|~+|\$+)[ \t]*$/.exec(line)?.[1];
  return run !== undefined && run.charAt(0) === fence.char && run.length >= fence.length;
}

/**
 * A document that is one fenced code block, its fence at the left margin,
 * closed or still being written, read as remark-parse reads it: a `code` node
 * of its lines, whatever they hold. Nothing in it needs parsing, so a block
 * that grows by a line as an answer streams, and the block once it closes,
 * cost no parse. Display math, a carriage return, a NUL (which the parser
 * replaces) and info with an escape or an entity (which it decodes) are left
 * to the parser.
 */
export function codeBlockAlone(document: string) {
  if (/[\r\0\uFEFF]/.test(document)) return undefined;
  const lines = document.split("\n");
  const first = lines[0] ?? "";
  const fence = /^[`~]/.test(first) ? opening(first) : undefined;
  if (!fence) return undefined;
  const closing = lines.findIndex((line, index) => index > 0 && closes(fence, line));
  // After its closing fence, only blank lines: anything else is another block.
  if (closing > 0 && lines.slice(closing + 1).some((line) => !/^[ \t]*$/.test(line)))
    return undefined;
  const info = first.slice(fence.length).replace(/^[ \t]+/, "");
  if (/[\\&]/.test(info)) return undefined;
  // Its language ends at a space or a tab, as the parser reads it: no other space.
  const lang = /^[^ \t]+/.exec(info)?.[0];
  const meta = lang === undefined ? "" : info.slice(lang.length).replace(/^[ \t]+/, "");
  const at = (line: number) => ({
    line: line + 1,
    column: (lines[line] ?? "").length + 1,
    offset: lines.slice(0, line + 1).join("\n").length,
  });
  const start = { line: 1, column: 1, offset: 0 };
  const last = lines.length - 1;
  // Its lines run to its closing fence, or to the end, whose own line break is the parser's.
  const value =
    closing > 0
      ? lines.slice(1, closing).join("\n")
      : lines.slice(1, document.endsWith("\n") ? -1 : undefined).join("\n");
  const code = { start, end: at(closing > 0 ? closing : last) };
  return {
    type: "root",
    children: [{ type: "code", lang: lang ?? null, meta: meta || null, value, position: code }],
    position: { start, end: at(last) },
  };
}

/** Remark's own parser, which a document that is one code block skips
 * (`codeBlockAlone`): drawn again with each streamed batch, it is read in the
 * time a split takes. */
export function remarkCodeBlockAlone(this: {
  parser?: ((document: string, file: never) => unknown) | undefined;
}) {
  const parse = this.parser;
  if (!parse) return;
  this.parser = (document, file) => codeBlockAlone(document) ?? parse(document, file);
}

/** An answer split where its blocks end: every block but the last is
 * finished, and never changes as more of the answer arrives, so a stream
 * parses only its last block again. The split is conservative: a block ends
 * only where a blank line is followed by a line at the left margin that can't
 * continue it (inside a fence never, and in a list only with a line that is
 * no list item), so drawing the blocks apart draws what the whole would. */
export function splitBlocks(text: string): Block[] {
  if (WHOLE.test(text)) return [{ at: 0, text }];
  const blocks: Block[] = [];
  let start = 0;
  // The end of the current block's last line that isn't blank, once it has one.
  let end: number | undefined;
  let fence: Fence | undefined;
  let blank = false;
  let list = false;
  let at = 0;
  for (const raw of text.split("\n")) {
    const from = at;
    at += raw.length + 1;
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (fence) {
      if (closes(fence, line)) fence = undefined;
      end = from + line.length;
      continue;
    }
    if (line.trim() === "") {
      blank = end !== undefined;
      continue;
    }
    // In a list, a line still being written may yet become an item ("2"
    // before "2."): only a whole one ends a block there. Elsewhere, a line
    // at the margin after a blank one starts a block whatever it becomes.
    const whole = at <= text.length;
    if (
      (whole || !list) &&
      blank &&
      end !== undefined &&
      !/^[ \t]/.test(line) &&
      !(list && LIST_ITEM.test(line))
    ) {
      blocks.push({ at: start, text: text.slice(start, end) });
      start = from;
      list = false;
    }
    blank = false;
    list ||= LIST_ITEM.test(line);
    fence = opening(line);
    end = from + line.length;
  }
  blocks.push({ at: start, text: text.slice(start) });
  return blocks;
}
