import DOMPurify from "dompurify";
import { type ReactNode, useEffect, useState } from "react";
import type { ColorRole } from "../../../sdk/appearance.ts";
import { useMatterVariables } from "../../../sdk/use-matter-variables.ts";
import { Tooltip } from "../../Tooltip.tsx";
import { ActionIcon, Working } from "../marks.tsx";
import { CodeFrame, HighlightedCode } from "./CodeBlock.tsx";
import { LargeView } from "./LargeView.tsx";

/** Diagrams larger than this aren't drawn. */
const MAX_SOURCE = 50_000;

/** Mermaid's `base` theme takes its palette from these: the diagram uses the
 * theme's own surfaces, text, accent and font, as Matter paints them now. */
function themeVariables(variables: Record<string, string>) {
  const token = (name: ColorRole) => variables[name] ?? "";
  return {
    background: token("--matter-window"),
    fontFamily: variables["--matter-font"] || "sans-serif",
    primaryColor: token("--matter-raised"),
    primaryTextColor: token("--matter-text"),
    primaryBorderColor: token("--matter-accent"),
    secondaryColor: token("--matter-window"),
    tertiaryColor: token("--matter-sunken"),
    lineColor: token("--matter-text-secondary"),
    textColor: token("--matter-text"),
    noteBkgColor: token("--matter-raised"),
    noteTextColor: token("--matter-text"),
    noteBorderColor: token("--matter-border"),
    // Mermaid's own shadow is a light grey in every theme, a glow on a dark one,
    // and its borders fade out toward one side.
    dropShadow: "none",
    useGradient: false,
  };
}

type Colors = ReturnType<typeof themeVariables>;
type Mermaid = typeof import("mermaid")["default"];

/** Settings a diagram's own directives may not change. */
const LOCKED = [
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "maxEdges",
  "htmlLabels",
  "theme",
  "themeVariables",
  "fontFamily",
];

function configure(mermaid: Mermaid, colors: Colors): void {
  mermaid.initialize({
    theme: "base",
    themeVariables: colors,
    fontFamily: colors.fontFamily,
    htmlLabels: false,
    securityLevel: "strict",
    startOnLoad: false,
    suppressErrorRendering: true,
    maxTextSize: MAX_SOURCE,
    maxEdges: 500,
    secure: ["secure", ...LOCKED],
  });
}

/** The drawn SVG as an image source: sanitized, and never part of Matter's DOM. */
function asImage(drawn: string, diagramType: string) {
  const svg = DOMPurify.sanitize(drawn, { USE_PROFILES: { svg: true, svgFilters: true } });
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg") throw new Error("No diagram was drawn.");
  const width = Number(root.getAttribute("viewBox")?.split(/[\s,]+/)[2]);
  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    alt: doc.querySelector("title")?.textContent || `A ${diagramType} diagram`,
    width: Number.isFinite(width) && width > 0 ? Math.ceil(width) : undefined,
  };
}

type Image = ReturnType<typeof asImage>;

/** Mermaid measures text in the live DOM, so it draws in a hidden host that leaves with it. */
async function draw(
  mermaid: Pick<Mermaid, "render">,
  source: string,
  signal: AbortSignal,
): Promise<Image> {
  const host = document.createElement("div");
  host.className = "matter-conversation conversation-mermaid-measure";
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  try {
    const id = `matter-mermaid-${crypto.randomUUID()}`;
    const { svg, diagramType } = await mermaid.render(id, source, host);
    signal.throwIfAborted();
    return asImage(svg, diagramType);
  } finally {
    host.remove();
  }
}

// Mermaid's configuration and scratch DOM are global, so one diagram draws at a time.
let drawing: Promise<unknown> = Promise.resolve();

function render(source: string, colors: Colors, signal: AbortSignal): Promise<Image> {
  const next = drawing.then(async () => {
    if (source.length > MAX_SOURCE) throw new Error("The diagram is too large to draw.");
    signal.throwIfAborted();
    const mermaid = (await import("mermaid")).default;
    signal.throwIfAborted();
    configure(mermaid, colors);
    return draw(mermaid, source, signal);
  });
  drawing = next.catch(() => undefined);
  return next;
}

type Outcome = { image: Image; problem?: never } | { image?: never; problem: string };

/** A `mermaid` code block whose fence has closed, drawn: the diagram, which
 * opens large, or its code, one switch apart; its problem and code when it
 * doesn't draw. */
export function MermaidDiagram({ source }: { source: string }) {
  // The colors it is drawn in, as one value: a theme that changes them draws it again.
  const colors = JSON.stringify(themeVariables(useMatterVariables()));
  const [drawn, setDrawn] = useState<Outcome & { source: string }>();
  const [code, setCode] = useState(false);
  const [large, setLarge] = useState(false);
  // Drawn in other colors, it stays until it is drawn in these, so nothing jumps.
  const shown = drawn?.source === source ? drawn : undefined;
  useEffect(() => {
    const stop = new AbortController();
    const settle = (outcome: Outcome) => {
      if (!stop.signal.aborted) setDrawn({ ...outcome, source });
    };
    render(source, JSON.parse(colors) as Colors, stop.signal).then(
      (image) => settle({ image }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        settle({ problem: message.slice(0, 400) });
      },
    );
    return () => stop.abort();
  }, [source, colors]);
  const image = shown?.image;
  let view: ReactNode;
  if (code || shown?.problem) {
    view = <HighlightedCode language="mermaid" code={source} complete />;
  } else if (image) {
    view = (
      <button
        type="button"
        className="conversation-diagram"
        aria-haspopup="dialog"
        onClick={() => setLarge(true)}
      >
        <img src={image.src} alt={image.alt} width={image.width} />
      </button>
    );
  } else {
    view = (
      <p className="conversation-mermaid-drawing">
        Drawing the diagram <Working label="Drawing the diagram" />
      </p>
    );
  }
  return (
    <CodeFrame
      language="mermaid"
      code={source}
      drawn={!code && !shown?.problem}
      actions={
        !shown?.problem && (
          <Tooltip label="Code">
            <button
              type="button"
              className="conversation-icon-button"
              aria-label="Code"
              aria-pressed={code}
              onClick={() => setCode((now) => !now)}
            >
              <ActionIcon kind="code" />
            </button>
          </Tooltip>
        )
      }
    >
      {shown?.problem && (
        <p className="conversation-mermaid-problem" role="status">
          This diagram didn't draw: {shown.problem}
        </p>
      )}
      {view}
      {large && image && (
        <LargeView
          src={image.src}
          alt={image.alt}
          width={image.width}
          grows
          onClose={() => setLarge(false)}
        />
      )}
    </CodeFrame>
  );
}
