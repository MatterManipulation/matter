// Draws the docs' Mermaid diagrams in the reader's theme. A page that has none
// never loads this: docs-client.ts imports it only when it finds one. The
// source stays in the page as text until its drawing takes its place, so a
// page without scripts still says what the diagram says.

import { latestOnly } from "./latest-only.ts";

type Mermaid = typeof import("mermaid")["default"];

/** Mermaid's `base` theme, in Matter's colour roles as the page paints them now. */
function colours() {
  const style = getComputedStyle(document.documentElement);
  const role = (name: string) => style.getPropertyValue(name).trim();
  return {
    background: "transparent",
    fontFamily: role("--matter-font") || "sans-serif",
    fontSize: "15px",
    primaryColor: role("--matter-window"),
    primaryTextColor: role("--matter-text-strong"),
    primaryBorderColor: role("--matter-border"),
    secondaryColor: role("--matter-raised"),
    tertiaryColor: role("--matter-sunken"),
    lineColor: role("--matter-text-faint"),
    textColor: role("--matter-text"),
    noteBkgColor: role("--matter-raised"),
    noteTextColor: role("--matter-text"),
    noteBorderColor: role("--matter-border"),
    actorBkg: role("--matter-window"),
    actorBorder: role("--matter-border"),
    actorTextColor: role("--matter-text-strong"),
    signalColor: role("--matter-text-secondary"),
    signalTextColor: role("--matter-text"),
    labelBoxBkgColor: role("--matter-raised"),
    edgeLabelBackground: role("--matter-sunken"),
    clusterBkg: "transparent",
    clusterBorder: role("--matter-border-subtle"),
  };
}

/** How far a diagram may shrink to fit its frame before it scrolls sideways
 * instead: shrunk further, its words can't be read. */
const SMALLEST = 0.66;
/** A phone's width: a sequence diagram's lanes are drawn closer there. */
const NARROW = "(max-width: 600px)";

/** Draws one figure, unless a newer drawing waits by the time it is ready: what
 * it drew is then in the colours the page has left. */
async function draw(mermaid: Mermaid, figure: HTMLElement, id: string, stale: () => boolean) {
  const source = figure.querySelector<HTMLElement>(".diagram-source")?.textContent ?? "";
  const frame = figure.querySelector<HTMLElement>(".diagram-drawn");
  if (!source || !frame) return;
  try {
    const { svg } = await mermaid.render(id, source);
    if (stale()) return;
    frame.innerHTML = svg;
    const drawn = frame.querySelector("svg");
    const width = Number(drawn?.getAttribute("viewBox")?.split(/[\s,]+/)[2]);
    if (drawn && Number.isFinite(width) && width > 0) {
      drawn.removeAttribute("height");
      drawn.style.maxWidth = `${Math.ceil(width)}px`;
      drawn.style.minWidth = `${Math.ceil(width * SMALLEST)}px`;
    }
    figure.dataset.drawn = "";
  } catch {
    // What couldn't be drawn stays as its text.
    delete figure.dataset.drawn;
  }
}

export async function drawDiagrams(figures: readonly HTMLElement[]) {
  const mermaid = (await import("mermaid")).default;
  const narrow = matchMedia(NARROW);
  let drawings = 0;
  // Mermaid keeps one configuration, so the diagrams draw one after another,
  // and a theme changed meanwhile draws them all once more, in its colours.
  const all = latestOnly(async (stale) => {
    const run = ++drawings;
    const theme = colours();
    const lanes = narrow.matches
      ? { width: 88, actorMargin: 8, boxMargin: 6, messageMargin: 30 }
      : { width: 150, actorMargin: 48 };
    mermaid.initialize({
      theme: "base",
      themeVariables: theme,
      fontFamily: theme.fontFamily,
      htmlLabels: false,
      securityLevel: "strict",
      startOnLoad: false,
      suppressErrorRendering: true,
      flowchart: { useMaxWidth: true, padding: 14 },
      sequence: { useMaxWidth: true, mirrorActors: false, wrap: true, ...lanes },
    });
    for (const [index, figure] of figures.entries()) {
      if (stale()) return;
      await draw(mermaid, figure, `diagram-${run}-${index}`, stale);
    }
  });
  all();
  narrow.addEventListener("change", all);
  // A diagram is drawn in the theme's colours, so another theme or font draws it again.
  new MutationObserver(all).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-font", "data-mode"],
  });
}
