import type { SkillEntry } from "../../contract/skills.ts";

/** The file every skill has, at its top: what agents read first. */
export const SKILL_FILE = "SKILL.md";

/** A new file's path as typed: most here are Markdown, so one named without
 * a type is. */
export const withType = (typed: string) => (nameOf(typed).includes(".") ? typed : `${typed}.md`);

/** The folder `path` is in; "" at the skill's top. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const pathIn = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Whether `path` is `at` or lies in it. */
export const isWithin = (path: string, at: string) => path === at || path.startsWith(`${at}/`);

/** Where `path` is once `from` has moved to `to`. */
export const rebased = (path: string, from: string, to: string) =>
  isWithin(path, from) ? to + path.slice(from.length) : path;

/** The folders `path` lies in, outermost first. */
export const foldersOver = (path: string): string[] => {
  const folder = folderOf(path);
  return folder ? [...foldersOver(folder), folder] : [];
};

/** What `folder` holds, as the list shows it: the skill's own file, then
 * folders, then files, each by name. */
export const entriesIn = (entries: readonly SkillEntry[], folder: string) => {
  const rank = (entry: SkillEntry) =>
    entry.path === SKILL_FILE ? 0 : entry.kind === "folder" ? 1 : 2;
  return entries
    .filter((entry) => folderOf(entry.path) === folder)
    .sort(
      (left, right) =>
        rank(left) - rank(right) ||
        left.path.localeCompare(right.path, undefined, { numeric: true }),
    );
};

/** The folders `entry` can move to: every one but its own, itself and those in it. */
export const destinations = (entries: readonly SkillEntry[], entry: SkillEntry) =>
  ["", ...entries.filter((each) => each.kind === "folder").map((each) => each.path)]
    .filter((folder) => canMove(entry, folder))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));

export const canMove = (entry: SkillEntry, folder: string) =>
  entry.path !== SKILL_FILE && folder !== folderOf(entry.path) && !isWithin(folder, entry.path);

/** The files in `folder`, however deep. */
export const filesWithin = (entries: readonly SkillEntry[], folder: string) =>
  entries.filter((each) => each.kind === "file" && isWithin(each.path, folder)).length;
