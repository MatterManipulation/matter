// What the docs' Markdown means beyond CommonMark, kept to what reads as plain
// Markdown too, since every page is also served as Markdown:
// - GitHub's note syntax (`> [!NOTE]`, `> [!WARNING]`) is a callout;
// - consecutive code fences tagged `system=macos|windows|linux` are tabs;
// - an image alone in its paragraph at `figure:<name>` is that diagram (figures.ts);
// - a `mermaid` code fence is a diagram, drawn in the browser (diagrams.ts).
import { drawFigure } from "./figures.ts";

interface Node {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  lang?: string | null;
  meta?: string | null;
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

const SYSTEM_NAMES = { macos: "macOS", windows: "Windows", linux: "Linux" } as const;
type System = keyof typeof SYSTEM_NAMES;
const CALLOUTS: Record<string, { kind: "note" | "warning"; title: string }> = {
  NOTE: { kind: "note", title: "Note" },
  TIP: { kind: "note", title: "Tip" },
  IMPORTANT: { kind: "note", title: "Important" },
  WARNING: { kind: "warning", title: "Warning" },
  CAUTION: { kind: "warning", title: "Caution" },
};

const element = (
  hName: string,
  hProperties: Record<string, unknown>,
  children: Node[] = [],
): Node => ({ type: "element", data: { hName, hProperties }, children });

function systemOf(node: Node): System | undefined {
  if (node.type !== "code") return undefined;
  const tagged = /(?:^|\s)system=(\w+)/.exec(node.meta ?? "")?.[1];
  if (tagged === undefined) return undefined;
  if (!(tagged in SYSTEM_NAMES)) throw new Error(`A code fence names an unknown system: ${tagged}`);
  return tagged as System;
}

function callout(node: Node): Node {
  const first = node.children?.[0];
  const text = first?.type === "paragraph" ? first.children?.[0] : undefined;
  const marker = text?.type === "text" ? /^\[!(\w+)\]\s*/.exec(text.value ?? "") : null;
  const kind = marker ? CALLOUTS[marker[1] ?? ""] : undefined;
  if (!marker || !kind || !text || !first) return node;
  text.value = (text.value ?? "").slice(marker[0].length);
  if (!text.value) first.children = first.children?.slice(1);
  if (!first.children?.length) node.children = node.children?.slice(1);
  return {
    ...node,
    data: { hName: "div", hProperties: { className: ["callout"], dataKind: kind.kind } },
    children: [
      element("span", { className: ["callout-title"] }, [{ type: "text", value: kind.title }]),
      ...(node.children ?? []),
    ],
  };
}

/** A paragraph that is only a `figure:` image, as that figure drawn. */
function figure(node: Node): Node | undefined {
  const only =
    node.type === "paragraph" && node.children?.length === 1 ? node.children[0] : undefined;
  if (only?.type !== "image" || !only.url?.startsWith("figure:")) return undefined;
  const name = only.url.slice("figure:".length);
  const alt = only.alt ?? "";
  if (!alt) throw new Error(`The figure ${name} needs a line saying what it shows`);
  const drawn = drawFigure(name, alt);
  if (drawn === undefined) throw new Error(`No figure named ${name}`);
  const label = alt.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  return {
    type: "html",
    value: `<figure class="figure" role="img" aria-label="${label}">${drawn}</figure>`,
  };
}

/** A `mermaid` fence as a figure: its source as text, which the browser draws
 * over (diagrams.ts) and which stands for it where nothing draws. */
function diagram(node: Node): Node | undefined {
  if (node.type !== "code" || node.lang !== "mermaid") return undefined;
  const source = (node.value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return {
    type: "html",
    value: `<figure class="figure diagram" data-diagram><div class="diagram-drawn"></div><pre class="diagram-source">${source}</pre></figure>`,
  };
}

/** The remark plugin. */
export function docsMarkdown() {
  return (tree: Node) => {
    let groups = 0;
    const visit = (node: Node) => {
      if (!node.children) return;
      const children: Node[] = [];
      for (let at = 0; at < node.children.length; ) {
        const child = node.children[at] as Node;
        if (!systemOf(child)) {
          const kept =
            figure(child) ??
            diagram(child) ??
            (child.type === "blockquote" ? callout(child) : child);
          visit(kept);
          children.push(kept);
          at += 1;
          continue;
        }
        const fences: { system: System; code: Node }[] = [];
        while (at < node.children.length) {
          const next = node.children[at] as Node;
          const system = systemOf(next);
          if (!system) break;
          if (fences.some((fence) => fence.system === system))
            throw new Error(`Two code fences for ${system} in a row`);
          fences.push({ system, code: next });
          at += 1;
        }
        groups += 1;
        const name = `system-${groups}`;
        children.push(
          element("div", { className: ["system-tabs"], style: `--tabs:${fences.length}` }, [
            ...fences.flatMap(({ system }, index) => [
              element("input", {
                type: "radio",
                name,
                id: `${name}-${system}`,
                value: system,
                checked: index === 0,
              }),
              element("label", { htmlFor: `${name}-${system}` }, [
                { type: "text", value: SYSTEM_NAMES[system] },
              ]),
            ]),
            ...fences.map(({ system, code }) =>
              element("div", { className: ["system-panel"], dataSystem: system }, [code]),
            ),
          ]),
        );
      }
      node.children = children;
    };
    visit(tree);
  };
}
