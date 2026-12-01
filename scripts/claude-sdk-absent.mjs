// What of Claude's SDK (`@anthropic-ai/claude-agent-sdk`) a packaged Matter
// holds, which must be nothing: a Matter downloads it from npm as Claude is
// first used (src/agent/claude-sdk-fetch.ts), and Matter's licence doesn't
// cover it. Its name, version and integrity, and the notice, ship as strings
// of Matter's own, which nothing here counts.
//   node scripts/claude-sdk-absent.mjs <the app's folder>
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { tokenizer, tokTypes } from "acorn";
import { extract } from "tar";

const root = resolve(import.meta.dirname, "..");
const SDK = "@anthropic-ai/claude-agent-sdk";
const CODE = /\.(c|m)?js$/;

/** Every entry under `folder`, by its path relative to it. */
const entriesIn = async (folder) =>
  (await readdir(folder, { recursive: true, withFileTypes: true })).map((entry) => ({
    entry,
    path: relative(folder, join(entry.parentPath, entry.name)),
  }));

/** Whether a path goes through one of the SDK's packages, or its CLI's. */
const throughSdk = (path) =>
  path
    .split(/[\\/]/)
    .some(
      (name, at, names) => names[at - 1] === "@anthropic-ai" && name.startsWith("claude-agent-sdk"),
    );

/** The string literals of the module `code` of 32 to 160 characters that
 * name Claude, as JavaScript reads them: each one whole, never the code
 * between two, and written as it reads, with no escape, so a bundler that
 * keeps it keeps these very bytes. */
export function wordsIn(code) {
  const words = new Set();
  const tokens = tokenizer(code, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowHashBang: true,
  });
  for (const { type, value, start, end } of tokens) {
    if (type !== tokTypes.string || typeof value !== "string") continue;
    if (value.length < 32 || value.length > 160 || !value.includes("Claude")) continue;
    if (code.slice(start + 1, end - 1) === value) words.add(value);
  }
  return words;
}

/** The SDK's own words (`wordsIn`), from the dev dependency's runtime
 * files. One that Matter's own source writes too, as Claude Code's
 * settings folder, isn't the SDK's alone. */
async function fingerprints() {
  const installed = join(root, "node_modules", SDK);
  const prints = new Set();
  for (const { entry, path } of await entriesIn(installed))
    if (entry.isFile() && CODE.test(entry.name) && !path.includes("node_modules"))
      for (const text of wordsIn(await readFile(join(installed, path), "utf8"))) prints.add(text);
  for (const { entry, path } of await entriesIn(join(root, "src")))
    if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      const own = await readFile(join(root, "src", path), "utf8");
      for (const text of prints) if (own.includes(text)) prints.delete(text);
    }
  if (prints.size === 0) throw new Error(`${SDK} has no words of its own to look for`);
  return [...prints].map((text) => Buffer.from(text));
}

/** What of the SDK `folder` holds: a path through its package, a source map
 * whose bundle took a file of it, code holding its words (`prints`), or a
 * declaration that names it; each kit archive in it expanded and read the same. */
async function findingsIn(folder, prints, at) {
  const found = [];
  for (const { entry, path } of await entriesIn(folder)) {
    const shown = join(at, path);
    if (throughSdk(path)) found.push(`${shown}: a file of ${SDK}'s`);
    if (!entry.isFile()) continue;
    const file = join(folder, path);
    if (entry.name.endsWith(".map")) {
      const text = await readFile(file, "utf8");
      let map;
      try {
        map = JSON.parse(text);
      } catch (error) {
        throw new Error(`${shown} isn't a source map this check can read: ${error.message}`);
      }
      const sources = map.sources ?? [];
      for (const source of sources)
        if (source.includes(SDK)) found.push(`${shown}: its bundle took ${source}`);
    } else if (/\.d\.[cm]?ts$/.test(entry.name)) {
      if ((await readFile(file, "utf8")).includes(SDK))
        found.push(`${shown}: a declaration that names ${SDK}`);
    } else if (CODE.test(entry.name)) {
      const bytes = await readFile(file);
      const print = prints.find((each) => bytes.includes(each));
      if (print) found.push(`${shown}: code with the SDK's words ${JSON.stringify(String(print))}`);
    } else if (entry.name === "kit.tgz") {
      const expanded = await mkdtemp(join(tmpdir(), "matter-kit-sdk-"));
      try {
        await extract({ file, cwd: expanded, strict: true });
        found.push(...(await findingsIn(expanded, prints, `${shown}${sep}`)));
      } finally {
        await rm(expanded, { recursive: true, force: true });
      }
    }
  }
  return found;
}

/** What of Claude's SDK the app at `app` holds: none, in a Matter one may ship. */
export async function claudeSdkIn(app) {
  return findingsIn(app, await fingerprints(), "");
}

if (process.argv[1] === import.meta.filename) {
  const found = await claudeSdkIn(resolve(process.argv[2]));
  if (found.length) {
    console.error(`The app holds Claude's SDK:\n${found.join("\n")}`);
    process.exit(1);
  }
  console.log("The app holds nothing of Claude's SDK.");
}
