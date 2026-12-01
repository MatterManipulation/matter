// The docs' diagrams, drawn in Matter's colour roles so they take the
// reader's theme. A page asks for one as an image, `![what it shows](figure:<name>)`,
// which reads as plain Markdown too; markdown.ts draws it in its place.

import { joined } from "./figure-shapes.ts";
import { FIGURES as CONNECT } from "./figures/connect.ts";
import { FIGURES as MAKE } from "./figures/make.ts";
import { FIGURES as START } from "./figures/start.ts";
import { FIGURES as USE } from "./figures/use.ts";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  lines?: readonly string[];
  /** Matter's own part, drawn in the accent. */
  matter?: boolean;
}

const xmlText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function box({ x, y, w, h, title, lines = [], matter = false }: Box): string {
  const words = lines
    .map(
      (line, index) =>
        `<text class="fig-line" x="${x + 16}" y="${y + 48 + index * 19}">${xmlText(line)}</text>`,
    )
    .join("");
  return `<g class="fig-box${matter ? " fig-matter" : ""}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/><text class="fig-title" x="${x + 16}" y="${y + 26}">${xmlText(title)}</text>${words}</g>`;
}

/** A line between two points, with its arrowhead at the end when it has a direction. */
function link(points: readonly [number, number][], { both = false, label = "" } = {}): string {
  const d = points.map(([x, y], index) => `${index ? "L" : "M"}${x} ${y}`).join(" ");
  const end = ' marker-end="url(#fig-arrow)"';
  const start = both ? ' marker-start="url(#fig-arrow)"' : "";
  const [lx, ly] = points[Math.floor(points.length / 2)] ?? [0, 0];
  const text = label
    ? `<text class="fig-label" x="${lx + 8}" y="${ly - 6}">${xmlText(label)}</text>`
    : "";
  return `<path class="fig-link" d="${d}"${start}${end}/>${text}`;
}

function svg(width: number, height: number, body: string, title: string): string {
  return `<svg class="fig" viewBox="0 0 ${width} ${height}" role="img" aria-label="${xmlText(title)}"><defs><marker id="fig-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="fig-head"/></marker></defs>${body}</svg>`;
}

/** Tiled windows share their top headers with the mark; there is no title bar above. */
function desktop(alt: string, narrow = false): string {
  const width = narrow ? 340 : 700;
  const first = narrow ? 320 : 360;
  const headers = [
    `<g class="fig-box"><rect x="10" y="10" width="${first}" height="254" rx="12"/><path d="M10 58 H${first + 10}" class="fig-link"/></g>`,
    `<g class="fig-matter"><circle cx="36" cy="34" r="10" class="fig-head"/></g>`,
    `<text class="fig-title" x="56" y="40">The mark</text>`,
    `<text class="fig-title" x="168" y="40">A quark</text>`,
  ];
  if (!narrow)
    headers.push(
      `<g class="fig-box"><rect x="384" y="10" width="306" height="254" rx="12"/><path d="M384 58 H690" class="fig-link"/></g>`,
      `<text class="fig-title" x="400" y="40">Another window</text>`,
      `<text class="fig-line" x="400" y="124">Your windows tile</text>`,
      `<text class="fig-line" x="400" y="144">right to the top.</text>`,
    );
  return svg(
    width,
    400,
    [
      ...headers,
      link([
        [36, 46],
        [36, 80],
      ]),
      box({
        x: 24,
        y: 84,
        w: narrow ? 288 : 332,
        h: 98,
        title: "Matter's menu",
        lines: ["Opens below the mark:", "your quarks, search, Settings."],
        matter: true,
      }),
      `<text class="fig-line" x="26" y="220">Drag empty header space</text>`,
      `<text class="fig-line" x="26" y="240">to move Matter's window.</text>`,
      box({ x: 10, y: 280, w: width - 20, h: 52, title: "The bar: minimized windows" }),
      `<text class="fig-line" x="10" y="362">Floating, or a header that won't fit:</text>`,
      `<text class="fig-line" x="10" y="384">a plain strip above the windows.</text>`,
    ].join(""),
    alt,
  );
}

/** Matter's processes: what runs where, and what talks to what. Every agent,
 * Matter's own included, reaches Matter through its endpoint. */
function processes(alt: string): string {
  return svg(
    760,
    560,
    [
      box({
        x: 250,
        y: 20,
        w: 260,
        h: 92,
        title: "Matter's window",
        lines: ["Matter's own views", "each quark's window"],
      }),
      box({
        x: 250,
        y: 172,
        w: 260,
        h: 92,
        title: "Matter",
        lines: ["routes every call between them", "keeps what you allow and answer"],
        matter: true,
      }),
      box({
        x: 560,
        y: 152,
        w: 180,
        h: 132,
        title: "Quark backends",
        lines: ["a process each", "one that fails", "fails alone"],
      }),
      box({
        x: 250,
        y: 324,
        w: 260,
        h: 88,
        title: "Matter's endpoint",
        lines: ["on this computer only", "behind a token"],
      }),
      box({
        x: 20,
        y: 468,
        w: 220,
        h: 72,
        title: "Matter's agent",
        lines: ["on the engine you choose"],
      }),
      box({ x: 270, y: 468, w: 220, h: 72, title: "Quarks' agents", lines: ["a quark's own"] }),
      box({
        x: 520,
        y: 468,
        w: 220,
        h: 72,
        title: "Agents outside",
        lines: ["Claude Code, Codex, any client"],
      }),
      link(
        [
          [380, 112],
          [380, 172],
        ],
        { both: true },
      ),
      link(
        [
          [510, 218],
          [560, 218],
        ],
        { both: true },
      ),
      link(
        [
          [380, 324],
          [380, 264],
        ],
        { both: true },
      ),
      link([
        [130, 468],
        [130, 440],
        [330, 440],
        [330, 412],
      ]),
      link([
        [380, 468],
        [380, 412],
      ]),
      link([
        [630, 468],
        [630, 440],
        [430, 440],
        [430, 412],
      ]),
    ].join(""),
    alt,
  );
}

/** A quark's folder, and where each of its parts goes once Matter runs it. */
/** A quark's parts, and where each goes once Matter runs it. */
const ANATOMY: readonly [string, string][] = [
  ["quark.json", "who it is and what it may do"],
  ["src/index.ts", "its backend, in a process of its own"],
  ["ui/index.tsx", "its windows, in Matter's window"],
  ["skills/", "what agents read before using it"],
  ["themes/", "colours in Appearance"],
  ["public/", "its contract, for other quarks"],
];

function anatomy(alt: string): string {
  const rows = ANATOMY.map(([file, where], index) => {
    const y = 96 + index * 50;
    return [
      `<text class="fig-file" x="44" y="${y + 5}">${xmlText(file)}</text>`,
      link([
        [210, y],
        [300, y],
      ]),
      `<text class="fig-line" x="316" y="${y + 5}">${xmlText(where)}</text>`,
    ].join("");
  }).join("");
  return svg(
    700,
    400,
    [
      `<g class="fig-box"><rect x="20" y="20" width="200" height="360" rx="12"/><text class="fig-title" x="40" y="52">your-quark/</text></g>`,
      rows,
    ].join(""),
    alt,
  );
}

/** Matter's processes on a narrow screen: the same parts, one under another. */
function processesNarrow(alt: string): string {
  const half = 158;
  return svg(
    340,
    510,
    [
      box({
        x: 10,
        y: 10,
        w: 320,
        h: 76,
        title: "Matter's window",
        lines: ["its views, each quark's window"],
      }),
      box({
        x: 10,
        y: 136,
        w: 320,
        h: 76,
        title: "Matter",
        lines: ["routes every call between them"],
        matter: true,
      }),
      box({ x: 10, y: 262, w: half, h: 76, title: "Quark backends", lines: ["a process each"] }),
      box({ x: 172, y: 262, w: half, h: 76, title: "Endpoint", lines: ["this computer only"] }),
      box({
        x: 172,
        y: 388,
        w: half,
        h: 112,
        title: "Agents",
        lines: ["Matter's own", "quarks' own", "ones outside it"],
      }),
      link(
        [
          [170, 86],
          [170, 136],
        ],
        { both: true },
      ),
      link(
        [
          [89, 212],
          [89, 262],
        ],
        { both: true },
      ),
      link(
        [
          [251, 262],
          [251, 212],
        ],
        { both: true },
      ),
      link([
        [251, 388],
        [251, 338],
      ]),
    ].join(""),
    alt,
  );
}

/** Any agent outside Matter, through its endpoint, to every quark's tools. */
function connect(alt: string): string {
  return svg(
    740,
    230,
    [
      box({ x: 10, y: 20, w: 190, h: 52, title: "Claude Code" }),
      box({ x: 10, y: 88, w: 190, h: 52, title: "Codex" }),
      box({ x: 10, y: 156, w: 190, h: 52, title: "Any MCP client" }),
      box({
        x: 262,
        y: 68,
        w: 222,
        h: 92,
        title: "Matter",
        lines: ["one token, a session each", "what you allow and answer"],
        matter: true,
      }),
      box({
        x: 546,
        y: 68,
        w: 184,
        h: 92,
        title: "Tools",
        lines: ["every quark's, and skills", "Matter's own"],
      }),
      link([
        [200, 46],
        [230, 46],
        [230, 104],
        [262, 104],
      ]),
      link([
        [200, 114],
        [262, 114],
      ]),
      link([
        [200, 182],
        [230, 182],
        [230, 124],
        [262, 124],
      ]),
      link(
        [
          [484, 114],
          [546, 114],
        ],
        { both: true },
      ),
    ].join(""),
    alt,
  );
}

/** The same, one under another, for a narrow screen. */
function connectNarrow(alt: string): string {
  return svg(
    340,
    420,
    [
      box({ x: 10, y: 10, w: 100, h: 52, title: "Claude" }),
      box({ x: 120, y: 10, w: 100, h: 52, title: "Codex" }),
      box({ x: 230, y: 10, w: 100, h: 52, title: "Others" }),
      box({
        x: 40,
        y: 132,
        w: 260,
        h: 92,
        title: "Matter",
        lines: ["one token, a session each", "what you allow and answer"],
        matter: true,
      }),
      box({
        x: 40,
        y: 300,
        w: 260,
        h: 92,
        title: "Tools",
        lines: ["every quark's, and skills", "Matter's own"],
      }),
      link([
        [60, 62],
        [60, 98],
        [150, 98],
        [150, 132],
      ]),
      link([
        [170, 62],
        [170, 132],
      ]),
      link([
        [280, 62],
        [280, 98],
        [190, 98],
        [190, 132],
      ]),
      link(
        [
          [170, 224],
          [170, 300],
        ],
        { both: true },
      ),
    ].join(""),
    alt,
  );
}

/** A quark's folder on a narrow screen: each part and where it goes, as text. */
function anatomyNarrow(): string {
  return `<dl class="fig-list">${ANATOMY.map(
    ([file, where]) => `<div><dt>${xmlText(file)}</dt><dd>${xmlText(where)}</dd></div>`,
  ).join("")}</dl>`;
}

interface Figure {
  wide(alt: string): string;
  /** For a narrow screen, where the wide drawing would shrink past reading. */
  narrow?(alt: string): string;
}

const DRAWN: Record<string, Figure> = {
  "desktop-parts": { wide: desktop, narrow: (alt) => desktop(alt, true) },
  "matter-processes": { wide: processes, narrow: processesNarrow },
  "quark-anatomy": { wide: anatomy, narrow: anatomyNarrow },
  "agents-connect": { wide: connect, narrow: connectNarrow },
};

/** The figures made of the shared shapes (figure-shapes.ts), a file per section
 * of the docs. A name used twice fails the build. */
const SHAPED = joined([START, USE, MAKE, CONNECT], Object.keys(DRAWN));

/** A figure as the page draws it: the wide drawing, and the narrow one where it
 * has one, each arrowhead named for its figure so two on one page stay apart. */
export function drawFigure(name: string, alt: string): string | undefined {
  const figure = DRAWN[name];
  if (!figure) return SHAPED[name];
  const named = (drawn: string, variant: string) =>
    drawn.replaceAll("fig-arrow", `fig-arrow-${name}-${variant}`);
  const wide = named(figure.wide(alt), "wide");
  if (!figure.narrow) return wide;
  return `<div class="fig-wide">${wide}</div><div class="fig-narrow">${named(figure.narrow(alt), "narrow")}</div>`;
}
