// What a docs page does in the browser: copy itself as Markdown, open the
// system tabs on the visitor's own system, and mark the outline's heading the
// reader has reached. Nothing runs while nothing happens.
import { systemOf } from "../../platform.ts";

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy-page]")) {
  const label = button.textContent;
  button.addEventListener("click", async () => {
    button.textContent = "Copying…";
    try {
      const response = await fetch(button.dataset.copyPage ?? "");
      if (!response.ok) throw new Error(`${response.status}`);
      await navigator.clipboard.writeText(await response.text());
      button.textContent = "Copied";
    } catch {
      button.textContent = "Couldn't copy";
    }
    window.setTimeout(() => {
      button.textContent = label;
    }, 1600);
  });
}

// Code by system opens on the visitor's own, where the page has it.
const system = systemOf({
  userAgent: navigator.userAgent,
  platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
    ?.platform,
  touch: navigator.maxTouchPoints > 1,
});
if (system)
  for (const input of document.querySelectorAll<HTMLInputElement>(
    `.system-tabs input[value="${system}"]`,
  ))
    input.checked = true;

// Diagrams draw in the reader's theme; a page without one loads nothing for them.
const diagrams = [...document.querySelectorAll<HTMLElement>("[data-diagram]")];
if (diagrams.length)
  void import("./diagrams.ts").then(({ drawDiagrams }) => drawDiagrams(diagrams));

// Copy buttons on code.
for (const pre of document.querySelectorAll<HTMLPreElement>(".prose pre:not(.diagram-source)")) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-copy";
  button.textContent = "Copy";
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(
        pre.querySelector("code")?.textContent ?? pre.textContent,
      );
      button.textContent = "Copied";
    } catch {
      button.textContent = "Couldn't copy";
    }
    window.setTimeout(() => {
      button.textContent = "Copy";
    }, 1600);
  });
  pre.append(button);
}

// The outline follows the reading: the last heading above the top third.
const links = new Map(
  [...document.querySelectorAll<HTMLAnchorElement>(".docs-outline a")].map((link) => [
    decodeURIComponent(link.hash.slice(1)),
    link,
  ]),
);
const headings = [...links.keys()]
  .map((id) => document.getElementById(id))
  .filter((heading): heading is HTMLElement => heading !== null);
if (headings.length) {
  let shown: HTMLAnchorElement | undefined;
  const mark = () => {
    const line = window.innerHeight / 3;
    const reached = headings.filter((heading) => heading.getBoundingClientRect().top < line).at(-1);
    const link = reached ? links.get(reached.id) : undefined;
    if (link === shown) return;
    shown?.removeAttribute("aria-current");
    link?.setAttribute("aria-current", "location");
    shown = link;
  };
  let queued = false;
  window.addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        mark();
      });
    },
    { passive: true },
  );
  mark();
}

// Each heading links to itself, for sharing a place on the page.
for (const heading of document.querySelectorAll<HTMLElement>(".prose :is(h2, h3, h4)[id]")) {
  const link = document.createElement("a");
  link.className = "heading-link";
  link.href = `#${heading.id}`;
  link.setAttribute("aria-label", `Link to ${heading.textContent ?? "this section"}`);
  link.textContent = "#";
  heading.prepend(link);
}
