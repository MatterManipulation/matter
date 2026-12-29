// Matter's own docs (docs/*.md) link to other docs and to files in the
// public repository (https://github.com/MatterManipulation/matter): a link to
// a doc the site renders goes to its page on the site, a link to another file
// or folder in the repository goes to GitHub, and a link to a path that no
// longer exists keeps its text without the link. The site's own pages link by
// address (`/docs/...`), and a relative link there fails the build.

import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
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
export const REPO_DOCS = ["architecture.md", "quark-contract.md", "glossary.md"];

/** The page a file under `docs/` is rendered as (`architecture` for
 * `architecture.md`), when the site renders it. */
export function repoPage(doc: string): string | undefined {
  return REPO_DOCS.includes(doc) ? doc.replace(/\.md$/, "") : undefined;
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
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Whether a link names its own destination: an address, a place on the page,
 * or a path on the site. */
const whole = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("#") || url.startsWith("/");

/** Where a link in the repository doc `from` (a path under `docs/`) goes on
 * the site: unchanged when it leaves the repository, a page's address when it
 * names a doc the site renders, its public GitHub URL when it names a file or
 * folder in the repository, or none when that path doesn't exist. */
function siteLink(url: string, from: string): string | undefined {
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

/** Rewrite relative links in a repository doc's Markdown text the same way
 * `repoLinks` rewrites its AST for HTML, leaving everything else as written.
 * Used for `.md` exports and `llms-full.txt`. */
export function rewriteRepoLinks(markdown: string, from: string): string {
  let out = "";
  let at = 0;
  const visit = (node: Node) => {
    if (node.type !== "link" || node.url === undefined) return node.children?.forEach(visit);
    const next = siteLink(node.url, from);
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (next === node.url || start === undefined || end === undefined) return;
    const labelEnd = node.children?.at(-1)?.position?.end.offset ?? start + 1;
    const label = markdown.slice(start, labelEnd);
    // from the label's end: `](`, the address, then a title if it has one
    const title = /^\]\(\s*(?:<[^>]*>|\S*?)(\s[\s\S]*)?\)$/.exec(
      markdown.slice(labelEnd, end),
    )?.[1];
    out += markdown.slice(at, start);
    out += next === undefined ? label.slice(1) : `${label}](${next}${title ?? ""})`;
    at = end;
  };
  visit(fromMarkdown(markdown));
  return out + markdown.slice(at);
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
