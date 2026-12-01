import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// While a migration of the home holds, nothing under `<home>/app/` may be
// removed, renamed away, renamed over or truncated (`src/updates/app-files.ts`),
// and three reviews found a new path around that rule. So it is held by
// construction: every file-system call that can change what is there lives in
// that one module, which asks the hold, and this reads the source of the
// files that touch the app folder to keep it so.

/** The one module every change under `<home>/app/` goes through. */
const MODULE = "src/updates/app-files.ts";

/** Calls that can remove, rename, truncate or write a path. A method call
 * (`.replace(`, an open handle's `.writeFile(`) is no file-system call. */
const CHANGES =
  /(?<![.\w$])(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|truncate|truncateSync|ftruncate|ftruncateSync|writeFile|writeFileSync|appendFile|appendFileSync|open|openSync|copyFile|copyFileSync|cp|cpSync|createWriteStream|removeTree|replace|replaceSync|extract)\s*\(/g;

/** The calls outside the module, each by its file and the text it starts
 * with, and why it can't take away what a recovery needs. */
const ALLOWED: readonly { file: string; call: string; why: string }[] = [
  {
    file: "src/updates/app-folder.ts",
    call: 'openSync(temporary, "wx"',
    why: "the start record's new temporary file: the loader counts a version's tries during a migration too, which the fallback needs",
  },
  {
    file: "src/updates/app-folder.ts",
    call: "replaceSync(temporary, file)",
    why: "the start record replaced whole by the loader, for the same reason",
  },
  {
    file: "src/updates/app-folder.ts",
    call: 'openSync(folder, "r")',
    why: "opened to read, flushing the start record's folder",
  },
  {
    file: "src/updates/app-folder.ts",
    call: "rmSync(temporary, { force: true })",
    why: "the start record's own temporary file, made by this very call, removed when its write or rename fails",
  },
  {
    file: "src/updates/app-folder.ts",
    call: "rmSync(startFile(home, version)",
    why: "the start record taken back (forgetStart), for the same reason",
  },
  {
    file: "src/updates/check.ts",
    call: 'open(archive, "r")',
    why: "the download opened to read",
  },
  {
    file: "src/updates/check.ts",
    call: "extract({ cwd: folder",
    why: "tar writes only into the unpacking folder its own step made",
  },
];

/** The files that touch the app folder: all of `src/updates/`, and any of
 * `src/home/` that reaches its paths. */
function touching(): string[] {
  const updates = readdirSync("src/updates")
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join("src/updates", name));
  const home = readdirSync("src/home")
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join("src/home", name))
    .filter((file) => /updates\/app-folder|appFolder\(|codeOf\(|versionFolder\(/.test(read(file)));
  return [...updates, ...home].map((file) => file.split("\\").join("/"));
}

const read = (file: string) => readFileSync(file, "utf8");
/** A file's code without its comments, each kept as blank space, so prose
 * never reads as a call: a block comment, or `//` at a line's start or after
 * a space, never one inside a string such as an address. */
const code = (file: string) =>
  read(file).replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/gm, (comment) =>
    comment.replace(/[^\n]/g, " "),
  );

test("every call that can change what is under <home>/app/ goes through the one module that asks the migration hold", () => {
  const outside: string[] = [];
  for (const file of touching()) {
    if (file === MODULE) continue;
    const source = code(file);
    for (const found of source.matchAll(CHANGES)) {
      const at = found.index ?? 0;
      const call = source.slice(at, at + 80);
      if (!ALLOWED.some((allowed) => allowed.file === file && call.startsWith(allowed.call)))
        outside.push(`${file}: ${call.split("\n")[0]}`);
    }
  }
  expect(outside).toEqual([]);
});

test("each allowed call is still there, so the list names only what the code does", () => {
  for (const { file, call } of ALLOWED) expect(code(file)).toContain(call);
});

test("the module holds the changes it guards", () => {
  const source = code(MODULE);
  for (const call of ["rm(", "removeTree(", "replace(", "open(", "writeFile("])
    expect(source).toContain(call);
});
