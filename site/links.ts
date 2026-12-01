// node site/links.ts: fails when a page of the built site links to a page or
// a place on a page that isn't there, or when any built file carries one of
// the third-party engine marks from `src/ui/AgentIcon.tsx`. `pnpm site:pages`
// runs it last.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { AGENT_ENGINES } from "../src/sdk/agents.ts";

const dist = join(import.meta.dirname, "dist");
const agentIconSource = join(import.meta.dirname, "../src/ui/AgentIcon.tsx");
/** Paths the Worker answers itself (worker.ts), not files of the build. */
const ANSWERED = [/^\/download\//];

function allFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? allFiles(path) : [path];
  });
}

/** Distinctive strings for each engine mark, read directly from
 * `src/ui/AgentIcon.tsx` so the check follows the component. */
function engineMarks(): readonly { engine: string; needle: string }[] {
  const source = readFileSync(agentIconSource, "utf8");
  const marks: { engine: string; needle: string }[] = [];
  for (const [, engine = "", value = ""] of source.matchAll(
    /\b([a-z]+):\s*\{[^}]*\b(?:d|picture):\s*"([^"]{16,})"/gs,
  ))
    marks.push({ engine, needle: value.slice(0, 64) });
  const missing = AGENT_ENGINES.filter((id) => !marks.some((mark) => mark.engine === id));
  if (missing.length) {
    console.error(`Could not read engine marks from ${agentIconSource} for: ${missing.join(", ")}`);
    process.exit(1);
  }
  return marks;
}

/** The file a site path is served from, as Cloudflare serves the build. */
function served(path: string): string | undefined {
  const clean = decodeURIComponent(path).replace(/\/$/, "");
  for (const candidate of [clean, `${clean}.html`, join(clean, "index.html")]) {
    const file = join(dist, candidate);
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  return undefined;
}

const ids = new Map<string, Set<string>>();
function idsOf(file: string): Set<string> {
  let known = ids.get(file);
  if (!known) {
    known = new Set(
      [...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] ?? ""),
    );
    ids.set(file, known);
  }
  return known;
}

const builtFiles = allFiles(dist);
const broken: string[] = [];
for (const file of builtFiles.filter((path) => path.endsWith(".html"))) {
  const page = `/${relative(dist, file)}`;
  for (const [, href = ""] of readFileSync(file, "utf8").matchAll(/\shref="([^"]+)"/g)) {
    if (!href.startsWith("/") && !href.startsWith("#")) continue;
    const [path = "", anchor] = href.split("#");
    if (ANSWERED.some((answered) => answered.test(path))) continue;
    const target = path ? served(path) : file;
    if (!target) broken.push(`${page} → ${href}`);
    else if (anchor && target.endsWith(".html") && !idsOf(target).has(decodeURIComponent(anchor)))
      broken.push(`${page} → ${href} (no such place on the page)`);
  }
}
if (broken.length) {
  console.error(`Broken links in the built site:\n${[...new Set(broken)].join("\n")}`);
  process.exit(1);
}

const marks = engineMarks();
const leaked: string[] = [];
for (const file of builtFiles) {
  const text = readFileSync(file, "utf8");
  for (const { engine, needle } of marks)
    if (text.includes(needle)) leaked.push(`/${relative(dist, file)} (${engine})`);
}
if (leaked.length) {
  console.error(`Third-party engine marks found in the built site:\n${leaked.join("\n")}`);
  process.exit(1);
}

console.log("Every link in the built site leads somewhere.");
