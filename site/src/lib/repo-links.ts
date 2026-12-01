// Matter's own docs (docs/*.md) link to other docs and to files in the
// public repository (https://github.com/MatterManipulation/matter): a link to
// a doc the site renders goes to its page on the site, a link to another file
// or folder in the repository goes to GitHub, and a link to a path that no
// longer exists keeps its text without the link. The site's own pages link by
// address (`/docs/...`), and a relative link there fails the build.

import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { OFFICIAL_MARKETPLACE } from "../../../src/sdk/marketplace.ts";

/** Locate the repository root whether this module runs from `site/src/lib` or
 * from Astro's bundled build output during static page generation. */
function findRepoRoot(): string {
  for (const start of [import.meta.dirname, process.cwd()]) {
    let dir = resolve(start);
    while (true) {
      if (
        statSync(join(dir, "docs", "architecture.md"), { throwIfNoEntry: false })?.isFile() &&
        statSync(join(dir, "site", "astro.config.ts"), { throwIfNoEntry: false })?.isFile()
      )
        return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error("Could not find Matter's repository root");
}

const REPO_ROOT = findRepoRoot();
const REPO_URL = `https://github.com/${OFFICIAL_MARKETPLACE.owner}/matter`;

/** The repository docs the site renders, as paths under `docs/`. */
export const REPO_DOCS = [
  "architecture.md",
  "architecture/*.md",
  "quark-contract.md",
  "glossary.md",
  "decisions.md",
  "not-done.md",
];

/** `REPO_DOCS` as one test. A `*` stands for one file's name, and never a
 * hidden one, as the loader's glob reads it; a pattern in any other glob
 * syntax fails here, since this test wouldn't read it as the loader does. */
const RENDERED = new RegExp(
  `^(${REPO_DOCS.map((doc) => {
    if (!/^[\w./*-]+\.md$/.test(doc)) throw new Error(`REPO_DOCS can't hold ${doc}`);
    return doc.replace(/\.md$/, "").replaceAll(".", "\\.").replaceAll("*", "[^/.][^/]*");
  }).join("|")})\\.md$`,
);

/** The page a file under `docs/` is rendered as (`architecture/home` for
 * `architecture/home.md`), when the site renders it. */
export function repoPage(doc: string): string | undefined {
  return RENDERED.exec(doc)?.[1];
}

/** `link` as written in the doc `from` (a path under `docs/`), as a path from
 * the repository root; none when it leaves the repository. */
function resolved(link: string, from: string): string | undefined {
  const parts = ["docs", ...from.split("/").slice(0, -1)];
  for (const part of link.split("/")) {
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}

interface Node {
  type: string;
  url?: string;
  children?: Node[];
}

/** Whether a link names its own destination: an address, a place on the page,
 * or a path on the site. */
const whole = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("#") || url.startsWith("/");

/** Where a link in the repository doc `from` (a path under `docs/`) goes on
 * the site: unchanged when it leaves the repository, a page's address when it
 * names a doc the site renders, its public GitHub URL when it names a file or
 * folder in the repository, or none when that path doesn't exist. */
export function siteLink(url: string, from: string): string | undefined {
  if (whole(url)) return url;
  const [path = "", anchor] = url.split("#");
  const target = resolved(path, from);
  if (target === undefined) return undefined;
  const stat = statSync(join(REPO_ROOT, target), { throwIfNoEntry: false });
  if (!stat) return undefined;
  const suffix = anchor ? `#${anchor}` : "";
  if (stat.isFile() && target.startsWith("docs/")) {
    const page = repoPage(target.slice("docs/".length));
    if (page !== undefined) return `/docs/${page}${suffix}`;
  }
  if (!target) return `${REPO_URL}${suffix}`;
  const kind = stat.isDirectory() ? "tree" : "blob";
  return `${REPO_URL}/${kind}/main/${target}${suffix}`;
}

/** Skip a backtick inline-code span starting at `start`, returning the index
 * after its closing run, or `undefined` when unclosed. */
function skipCodeSpan(text: string, start: number): number | undefined {
  let ticks = 0;
  while (text[start + ticks] === "`") ticks += 1;
  let at = start + ticks;
  while (at < text.length) {
    if (text[at] === "`") {
      let end = 0;
      while (text[at + end] === "`") end += 1;
      if (end === ticks) return at + end;
      at += end;
    } else at += 1;
  }
  return undefined;
}

/** Parse `[label](url...)` starting at `start` (the `[`), returning its pieces
 * and the index after `)`, or `undefined` when not an inline link. */
function parseInlineLink(
  text: string,
  start: number,
): { label: string; url: string; rest: string; end: number } | undefined {
  let at = start + 1;
  let depth = 1;
  while (at < text.length && depth > 0) {
    const ch = text[at];
    if (ch === "\\") {
      at += 2;
      continue;
    }
    if (ch === "`") {
      const next = skipCodeSpan(text, at);
      at = next ?? at + 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") depth -= 1;
    at += 1;
  }
  if (depth !== 0 || text[at] !== "(") return undefined;
  const label = text.slice(start + 1, at - 1);
  let pos = at + 1;
  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  let url: string;
  if (text[pos] === "<") {
    const close = text.indexOf(">", pos + 1);
    if (close === -1) return undefined;
    url = text.slice(pos + 1, close);
    pos = close + 1;
  } else {
    const urlStart = pos;
    let parens = 0;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === "(") parens += 1;
      else if (ch === ")") {
        if (parens === 0) break;
        parens -= 1;
      } else if (/\s/.test(ch ?? "")) break;
      pos += 1;
    }
    url = text.slice(urlStart, pos);
  }
  const restStart = pos;
  let quote: string | undefined;
  let parens = 0;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\\") {
      pos += 2;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      parens += 1;
    } else if (ch === ")") {
      if (parens === 0) break;
      parens -= 1;
    }
    pos += 1;
  }
  if (text[pos] !== ")") return undefined;
  return { label, url, rest: text.slice(restStart, pos), end: pos + 1 };
}

/** Rewrite relative links in one non-fenced Markdown line using `siteLink`. */
function rewriteLine(line: string, from: string): string {
  let out = "";
  let at = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch === "`") {
      const end = skipCodeSpan(line, at);
      if (end !== undefined) {
        out += line.slice(at, end);
        at = end;
        continue;
      }
    }
    if (ch === "!" && line[at + 1] === "[") {
      const image = parseInlineLink(line, at + 1);
      if (image) {
        out += line.slice(at, image.end);
        at = image.end;
        continue;
      }
    }
    if (ch === "[") {
      const link = parseInlineLink(line, at);
      if (link) {
        const next = siteLink(link.url, from);
        if (next === undefined) out += link.label;
        else if (next === link.url) out += line.slice(at, link.end);
        else out += `[${link.label}](${next}${link.rest})`;
        at = link.end;
        continue;
      }
    }
    out += ch;
    at += 1;
  }
  return out;
}

/** Rewrite relative links in a repository doc's Markdown text the same way
 * `repoLinks` rewrites its AST for HTML, leaving fenced code, inline code and
 * images untouched. Used for `.md` exports and `llms-full.txt`. */
export function rewriteRepoLinks(markdown: string, from: string): string {
  const lines = markdown.split("\n");
  let fence: { char: string; length: number } | undefined;
  return lines
    .map((line) => {
      const open = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (!fence && open) {
        fence = { char: open[0] as string, length: open.length };
        return line;
      }
      if (fence) {
        const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
        if (close && close[0] === fence.char && close.length >= fence.length) fence = undefined;
        return line;
      }
      return rewriteLine(line, from);
    })
    .join("\n");
}

function rewrite(node: Node, from: string): Node[] {
  const children = node.children?.flatMap((child) => rewrite(child, from));
  if (node.type === "link" && node.url !== undefined) {
    const url = siteLink(node.url, from);
    if (url === undefined) return children ?? [];
    return [{ ...node, url, ...(children ? { children } : {}) }];
  }
  return [children ? { ...node, children } : node];
}

function checked(node: Node, path: string) {
  if (node.type === "link" && node.url !== undefined && !whole(node.url))
    throw new Error(`${path} links to ${node.url}: link to a page by its address, /docs/...`);
  for (const child of node.children ?? []) checked(child, path);
}

/** The remark plugin: every Markdown page passes through it. */
export function repoLinks() {
  return (tree: Node, file: { path: string }) => {
    // A path as the system writes it: Windows' separators are read as slashes.
    const path = file.path.replaceAll("\\", "/");
    if (path.includes("/site/src/")) return checked(tree, path);
    const from = path.slice(path.lastIndexOf("/docs/") + "/docs/".length);
    tree.children = tree.children?.flatMap((child) => rewrite(child, from));
  };
}
