import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, parse, sep } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test, vi } from "vitest";
import type { FolderAsk } from "../src/sdk/folders.ts";
import { FOLDER_LIST_BOUND, listFolder } from "../src/server/folder-listing.ts";
import { tempFolder } from "./temp-folder.ts";

const FOLDERS: FolderAsk = { files: false, hidden: false };
const listed = (path: string | undefined, ask = FOLDERS, home?: string) =>
  Effect.runPromise(
    listFolder({ ...ask, ...(path === undefined ? {} : { path }) }, process.platform, home),
  );

test("one folder lists its folders by their full paths, its parent, and its home to start", async () => {
  const home = await tempFolder("chooser-home");
  await mkdir(join(home, "projects"));
  await mkdir(join(home, ".hidden"));
  await writeFile(join(home, "notes.txt"), "words");
  const start = await listed(undefined, FOLDERS, home);
  expect(start).toMatchObject({ path: home, home, separator: sep });
  expect(start.parent).toBe(join(home, ".."));
  expect(start.entries).toEqual([
    { name: "projects", path: join(home, "projects"), kind: "folder" },
  ]);
  // `~` is the home there; hidden names and files come when asked.
  const all = await listed("~", { files: true, hidden: true }, home);
  expect(all.entries.map((entry) => [entry.name, entry.kind])).toEqual([
    [".hidden", "folder"],
    ["projects", "folder"],
    ["notes.txt", "file"],
  ]);
  const narrowed = await listed(home, { ...FOLDERS, prefix: "PRO" }, home);
  expect(narrowed.entries.map((entry) => entry.name)).toEqual(["projects"]);
  const top = await listed(parse(home).root, FOLDERS, home);
  expect(top.parent).toBe(process.platform === "win32" ? "" : null);
});

test("a link is listed and never followed further; a file shows only with an ending asked", async () => {
  const home = await tempFolder("chooser-links");
  await mkdir(join(home, "real"));
  await symlink(
    join(home, "real"),
    join(home, "linked"),
    process.platform === "win32" ? "junction" : undefined,
  );
  await writeFile(join(home, "paper.pdf"), "");
  await writeFile(join(home, "draft.md"), "");
  const shown = await listed(home, { files: true, hidden: false, extensions: ["pdf"] }, home);
  expect(shown.entries.map((entry) => [entry.name, entry.kind])).toEqual([
    ["linked", "link"],
    ["real", "folder"],
    ["paper.pdf", "file"],
  ]);
});

test("a folder that isn't there, or a file asked as one, fails coded; a long one says it stopped", async () => {
  const home = await tempFolder("chooser-bounds");
  await expect(listed(join(home, "gone"), FOLDERS, home)).rejects.toMatchObject({
    code: "FOLDER_MISSING",
  });
  await writeFile(join(home, "file"), "");
  await expect(listed(join(home, "file"), FOLDERS, home)).rejects.toMatchObject({
    code: "FOLDER_MISSING",
  });
  const many = join(home, "many");
  await mkdir(many);
  await Promise.all(
    Array.from({ length: FOLDER_LIST_BOUND.names + 1 }, (_, at) => mkdir(join(many, `f${at}`))),
  );
  const long = await listed(many, FOLDERS, home);
  expect(long.entries).toHaveLength(FOLDER_LIST_BOUND.names);
  expect(long.stopped).toBe("many");
});

afterEach(() => vi.restoreAllMocks());

test("each name read counts against the time, a name the ask leaves out included", async () => {
  const home = await tempFolder("chooser-slow");
  const quiet = join(home, "quiet");
  await mkdir(quiet);
  await Promise.all(["a", "b", "c"].map((name) => mkdir(join(quiet, `.${name}`))));
  // A clock past the bound at each look: the first name read is too late.
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => (now += FOLDER_LIST_BOUND.ms + 1));
  const slow = await listed(quiet, FOLDERS, home);
  expect(slow.entries).toEqual([]);
  expect(slow.stopped).toBe("slow");
});

test("the byte bound counts what the answer carries: each name and its full path", async () => {
  const home = await tempFolder("chooser-bytes");
  // Short names under a long path: their paths pass the bound before the names do.
  const deep = join(home, "d".repeat(200), "e".repeat(200));
  await mkdir(deep, { recursive: true });
  const count = 900;
  await Promise.all(Array.from({ length: count }, (_, at) => mkdir(join(deep, `f${at}`))));
  const long = await listed(deep, FOLDERS, home);
  expect(long.stopped).toBe("many");
  const carried = long.entries.reduce(
    (sum, entry) => sum + Buffer.byteLength(entry.name) + Buffer.byteLength(entry.path),
    0,
  );
  expect(carried).toBeLessThanOrEqual(FOLDER_LIST_BOUND.bytes);
  expect(long.entries.length).toBeLessThan(count);
});
