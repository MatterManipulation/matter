/** A command's output as a terminal shows it: its words in the colours and
 * styles its escape codes set. */

/** The eight colours a terminal names, each drawn in the theme's hue for it
 * (conversation.css); a bright one in the same hue. */
const COLOURS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
type Colour = (typeof COLOURS)[number];

/** A span's style, as the attributes its CSS reads. */
interface TerminalStyle {
  "data-fg"?: Colour;
  "data-bg"?: Colour;
  "data-bold"?: "";
  "data-dim"?: "";
  "data-italic"?: "";
  "data-underline"?: "";
}

/** A run of output in one style; plain text has none. */
export interface TerminalSpan {
  text: string;
  style?: TerminalStyle;
}

interface Pen {
  fg?: Colour;
  bg?: Colour;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

/** Any escape sequence: a control sequence (CSI), an operating system
 * command (OSC, ended by BEL or ST), or a two-character escape. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what it reads
const ESCAPE = /\u001b(?:\[([0-9;:?]*)([@-~])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
/** An escape cut off at the end of what came so far, which the next chunk ends. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what it reads
const UNFINISHED = /\u001b(?:\[[0-9;:?]*|\][^\u0007\u001b]*)?$/;

/** The pen after a Select Graphic Rendition's parameters. A colour of the 256
 * or of 24 bits is skipped: the theme's eight hues are the only ones drawn,
 * so every colour reads on the theme's ground. */
function apply(pen: Pen, parameters: string): Pen {
  const codes = parameters === "" ? [0] : parameters.split(/[;:]/).map(Number);
  let next = { ...pen };
  for (let at = 0; at < codes.length; at += 1) {
    const code = codes[at] ?? 0;
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) next.italic = false;
    else if (code === 24) next.underline = false;
    else if (code >= 30 && code <= 37) next.fg = COLOURS[code - 30];
    else if (code >= 90 && code <= 97) next.fg = COLOURS[code - 90];
    else if (code === 39) next.fg = undefined;
    else if (code >= 40 && code <= 47) next.bg = COLOURS[code - 40];
    else if (code >= 100 && code <= 107) next.bg = COLOURS[code - 100];
    else if (code === 49) next.bg = undefined;
    else if (code === 38 || code === 48) {
      // 5;n names one of 256, the first sixteen the named ones; 2;r;g;b a colour of its own.
      const kind = codes[at + 1];
      const index = codes[at + 2] ?? -1;
      const named = kind === 5 && index >= 0 && index < 16 ? COLOURS[index % 8] : undefined;
      if (code === 38) next.fg = named;
      else next.bg = named;
      at += kind === 5 ? 2 : kind === 2 ? 4 : 0;
    }
  }
  return next;
}

function styleOf(pen: Pen): TerminalStyle | undefined {
  const style: TerminalStyle = {
    ...(pen.fg ? { "data-fg": pen.fg } : {}),
    ...(pen.bg ? { "data-bg": pen.bg } : {}),
    ...(pen.bold ? { "data-bold": "" as const } : {}),
    ...(pen.dim ? { "data-dim": "" as const } : {}),
    ...(pen.italic ? { "data-italic": "" as const } : {}),
    ...(pen.underline ? { "data-underline": "" as const } : {}),
  };
  return Object.keys(style).length ? style : undefined;
}

/**
 * Output as the spans a terminal would draw: the styles its escape codes
 * set, and nothing else of them, a cursor's moves and a window's title
 * included. A carriage return starts its line again, as a progress bar
 * redraws itself: what stood there goes as something is written over it or
 * the line is erased, so only what was last written on each line shows. An
 * escape cut off at the end, as output still streaming leaves one, shows
 * nothing until the rest of it comes.
 */
export function terminalSpans(output: string): TerminalSpan[] {
  const text = output.replace(UNFINISHED, "");
  const spans: TerminalSpan[] = [];
  let line: TerminalSpan[] = [];
  /** A carriage return came: the next words written replace the line. */
  let returned = false;
  let pen: Pen = {};
  const write = (words: string) => {
    if (!words) return;
    if (returned) line = [];
    returned = false;
    const style = styleOf(pen);
    const last = line.at(-1);
    if (last && JSON.stringify(last.style) === JSON.stringify(style)) last.text += words;
    else line.push(style ? { text: words, style } : { text: words });
  };
  const written = (words: string) => {
    // Lines end in \n, \r\n or a lone \r, which writes over the line it ends.
    for (const [index, part] of words.split(/(\r\n|\n|\r)/).entries()) {
      if (index % 2 === 0) write(part);
      else if (part === "\r") returned = true;
      else {
        returned = false;
        line.push({ text: "\n" });
        spans.push(...line);
        line = [];
      }
    }
  };
  let from = 0;
  for (const match of text.matchAll(ESCAPE)) {
    written(text.slice(from, match.index));
    if (match[2] === "m") pen = apply(pen, match[1] ?? "");
    else if (match[2] === "K" && (returned || match[1] === "2")) line = [];
    from = match.index + match[0].length;
  }
  written(text.slice(from));
  spans.push(...line);
  // Each line's newline is a span of its own above: runs alike join again.
  return spans.reduce<TerminalSpan[]>((joined, span) => {
    const last = joined.at(-1);
    if (last && JSON.stringify(last.style) === JSON.stringify(span.style)) last.text += span.text;
    else joined.push({ ...span });
    return joined;
  }, []);
}
