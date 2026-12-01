// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyAppearance } from "../src/renderer/appearance.ts";
import { DEFAULT_APPEARANCE, themeVariables } from "../src/sdk/appearance.ts";
import { MarkdownText } from "../src/ui/conversation/markdown/MarkdownText.tsx";
import { draw, MermaidDiagram } from "../src/ui/conversation/markdown/MermaidDiagram.tsx";
import { appearanceSnapshot } from "./appearance-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // jsdom lays nothing out: Mermaid measures its labels as boxes of one size.
  const svg = SVGElement.prototype as unknown as Record<string, unknown>;
  svg.getBBox = () => ({ x: 0, y: 0, width: 40, height: 16 });
  svg.getComputedTextLength = () => 40;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const { themes } = appearanceSnapshot();
const paint = (theme: string) =>
  act(async () => {
    await applyAppearance(document.documentElement, themes, { ...DEFAULT_APPEARANCE, theme });
  });
/** The diagram as drawn: its SVG's source. */
const drawn = () => {
  const src = container.querySelector("img")?.getAttribute("src") ?? "";
  return decodeURIComponent(src.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
};
const raised = (theme: string) => {
  const palette = themes.find(({ id }) => id === theme)?.palette;
  if (!palette) throw new Error(`No ${theme}`);
  return themeVariables(palette)["--matter-raised"];
};

test("a diagram's renderer measures offscreen at a fixed width without exposing scratch output", async () => {
  const style = document.createElement("style");
  style.textContent = await readFile("src/renderer/styles/conversation.css", "utf8");
  document.head.append(style);
  try {
    await draw(
      {
        render: async (_id, _source, host) => {
          if (!host) throw new Error("No measurement host");
          const computed = getComputedStyle(host);
          expect(computed.visibility).toBe("hidden");
          expect(computed.position).toBe("fixed");
          expect(computed.left).toBe("-10000px");
          expect(computed.width).toBe("1000px");
          return {
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
            diagramType: "flowchart",
          };
        },
      },
      "graph TD; A-->B",
      new AbortController().signal,
    );
  } finally {
    style.remove();
  }
});

test("a diagram is drawn again in the colors of the theme switched to", async () => {
  await paint("catppuccin-latte");
  await act(async () => root.render(<MermaidDiagram source={"graph TD\n  A --> B"} />));
  // The first draw loads Mermaid from its many files in node_modules, which a
  // freshly started Windows scans one by one: over ten seconds there.
  await vi.waitFor(() => expect(drawn()).toContain(raised("catppuccin-latte")), {
    timeout: 30_000,
  });

  await paint("tokyo-night");
  // The diagram in the old colors stays until the new one is drawn, so nothing jumps.
  expect(drawn()).toContain(raised("catppuccin-latte"));
  await vi.waitFor(() => expect(drawn()).toContain(raised("tokyo-night")), { timeout: 10_000 });
  expect(drawn()).not.toContain(raised("catppuccin-latte"));
});

test("a diagram still being written shows its code; once its fence closes it draws, its code a switch away, and opens large", async () => {
  await paint("tokyo-night");
  const answer = (text: string) =>
    act(async () => root.render(<MarkdownText text={text} record={undefined} />));
  const code = () => container.querySelector("pre")?.textContent ?? "";
  const toggle = () =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === "Code",
    );

  await answer("Here:\n\n```mermaid\ngraph TD\n  A --> B");
  expect(code()).toContain("A --> B");
  expect(container.querySelector("img")).toBeNull();
  expect(toggle()).toBeUndefined();

  await answer("Here:\n\n```mermaid\ngraph TD\n  A --> B\n```\n");
  await vi.waitFor(() => expect(container.querySelector("img")).not.toBeNull(), {
    timeout: 30_000,
  });
  expect(container.querySelector("pre")).toBeNull();
  expect(toggle()?.getAttribute("aria-pressed")).toBe("false");

  await act(async () => toggle()?.click());
  expect(code()).toContain("A --> B");
  expect(container.querySelector("img")).toBeNull();
  expect(toggle()?.getAttribute("aria-pressed")).toBe("true");

  await act(async () => toggle()?.click());
  await act(async () => container.querySelector("img")?.click());
  expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
    container.querySelector("img")?.alt,
  );
});
