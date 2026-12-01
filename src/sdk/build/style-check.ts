/**
 * A quark styles only with Matter's variables, so every theme and font the
 * person chooses reaches it: the build refuses its CSS when a declaration
 * names a font or a colour of its own. A colour is a `--matter-*` variable,
 * `currentColor`, `transparent` or `inherit`, or `color-mix()` of those. It
 * reads declarations alone, never selectors, comments or strings, and says
 * where each one is.
 */

/** Values that leave the font to what the element would have anyway. */
const KEYWORD = /^(?:inherit|initial|unset|revert|revert-layer)$/;
/** A family that follows the person's font choice; a fallback inside is harmless. */
const MATTER_FONT = /^var\(\s*--matter-font(?:-display|-mono)?\s*[,)]/;
/** Every function that makes a colour of its own; `color-mix()` mixes the
 * colours it is given. The lint's `no-color-literals.js.grit` names the same. */
export const COLOUR_FUNCTIONS: ReadonlySet<string> = new Set(
  "rgb rgba hsl hsla hwb lab lch oklab oklch color device-cmyk light-dark contrast-color".split(
    " ",
  ),
);
/** CSS's named colours and its system colours, current and deprecated, which
 * follow no theme. The lint's `no-color-literals.js.grit` names the same. */
export const NAMED_COLOURS: ReadonlySet<string> = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk " +
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki " +
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue " +
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite " +
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen " +
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum " +
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen " +
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow " +
    "yellowgreen accentcolor accentcolortext activetext buttonborder buttonface buttontext " +
    "canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext " +
    "selecteditem selecteditemtext visitedtext " +
    // CSS's deprecated system colours, which browsers still draw, and WebKit's own.
    "activeborder activecaption appworkspace background buttonhighlight buttonshadow captiontext " +
    "inactiveborder inactivecaption inactivecaptiontext infobackground infotext menu menutext " +
    "scrollbar threeddarkshadow threedface threedhighlight threedlightshadow threedshadow window " +
    "windowframe windowtext -webkit-link -webkit-focus-ring-color -webkit-activelink"
  ).split(" "),
);
/** Properties that take a colour, and custom properties, which may hold one:
 * only their values are read for colours, so a name another property takes
 * (`grid-area: mark`, `animation: highlight`) is never one. */
const TAKES_COLOUR =
  /^--|color|background|border|outline|shadow|fill|stroke|decoration|emphasis|column-rule|filter/;
/** A value's words: a hex colour, or a name, followed by `(` when it is a function's. */
const WORD = /#[0-9a-fA-F]{3,8}\b|(-*[a-zA-Z_][\w-]*)(\()?/g;
/** A declaration starts after `{`, `;` or a nested rule's `}`, and ends before
 * `;` or `}`: a selector, which ends at `{`, never matches. */
const DECLARATION = /(?<=^|[{;}])(\s*)([-\w]+)(\s*:\s*)([^;{}]*)(?=[;}])/g;
/** A `font` shorthand's size, a length or a keyword. */
const FONT_SIZE =
  /(?:\b[\d.]+(?:px|em|rem|%|pt|pc|ex|ch|cap|lh|rlh|vh|vw|vmin|vmax|q|mm|cm|in)|\b(?:xx?x?-)?(?:small|large)\b|\bmedium\b|\bsmaller\b|\blarger\b)/i;

/** A `font` shorthand's families: what follows its size and its optional
 * `/line-height`, which is one token whose functions (`calc(1 + .4)`) may
 * hold spaces. Undefined when it names no size. */
function fontFamilies(value: string): string | undefined {
  const size = FONT_SIZE.exec(value);
  if (!size) return undefined;
  let at = size.index + size[0].length;
  const skipSpaces = () => {
    while (/\s/.test(value[at] ?? "")) at += 1;
  };
  skipSpaces();
  if (value[at] === "/") {
    at += 1;
    skipSpaces();
    for (let depth = 0; at < value.length && (depth > 0 || !/\s/.test(value[at] ?? "")); at += 1)
      depth += value[at] === "(" ? 1 : value[at] === ")" ? -1 : 0;
  }
  const families = value.slice(at).trim();
  return families || undefined;
}

/** The same text, with comments blanked to spaces: every index and line stays. */
const withoutComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
/** A value's strings and URLs taken out, where a colour literal is no colour. */
const outsideStrings = (value: string) =>
  value.replace(/url\([^)]*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "");

/** Every font or colour of its own in one CSS file, as `file:line: problem`. */
export function styleProblems(css: string, file: string): string[] {
  const text = withoutComments(css);
  const problems: string[] = [];
  for (const match of text.matchAll(DECLARATION)) {
    const [, lead = "", property = "", gap = "", raw = ""] = match;
    const value = raw.trim();
    const at = (match.index ?? 0) + lead.length;
    const line = text.slice(0, at).split("\n").length;
    const where = `${file}:${line}`;
    const name = property.toLowerCase();
    // A shorthand's families are read as `font-family`'s; one with no size
    // (a system font's keyword) names Matter's font somewhere or none at all.
    const families = name === "font" ? fontFamilies(value) : undefined;
    const literalFont =
      (name === "font-family" && !KEYWORD.test(value) && !MATTER_FONT.test(value)) ||
      (name === "font" &&
        !KEYWORD.test(value) &&
        (families === undefined
          ? !value.includes("var(--matter-font")
          : !MATTER_FONT.test(families.trim())));
    if (literalFont)
      problems.push(
        `${where}: ${property}${gap.trim()} ${value} names a font of its own; use var(--matter-font), or var(--matter-font-display) for titles and var(--matter-font-mono) for code, which follow the person's choice`,
      );
    if (!TAKES_COLOUR.test(name)) continue;
    for (const colour of colours(outsideStrings(value)))
      problems.push(
        `${where}: ${property} has the colour ${colour}; a colour is a --matter-* variable, currentColor, transparent or inherit, which follow the person's theme`,
      );
  }
  return problems;
}

/** The colours a value names that aren't Matter's. */
function colours(value: string): string[] {
  const found: string[] = [];
  for (const [word, name, call] of value.matchAll(WORD)) {
    if (!name) found.push(word);
    else if ((call ? COLOUR_FUNCTIONS : NAMED_COLOURS).has(name.toLowerCase()))
      found.push(call ? `${name}(…)` : name);
  }
  return found;
}
