import { cp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { QUARK_PACKAGE } from "../../sdk/build/package-manifest.ts";
import { tryPromiseToEnd } from "../../settled-promise.ts";
import { EngineStartFailed } from "./engine.ts";

/** Antigravity's own skills folder, which no variable moves
 * (antigravity.google/docs/skills; `agy` 1.6.1 lists what it holds). */
export const antigravitySkillsDir = (userHome: string) =>
  join(userHome, ".gemini", "config", "skills");

const Plugin = Schema.fromJsonString(Schema.Struct({ name: Schema.String }));

const failed = (cause: unknown) =>
  new EngineStartFailed({ message: "Matter couldn't copy the quarks' skills", cause });
const step = <A>(run: () => Promise<A>) => tryPromiseToEnd({ try: run, catch: failed });

/**
 * The quarks' skills as a folder `agy` finds skills in, in `temp`: a copy of
 * each, named as the other engines name it (`matter-<quark>:<skill>`), since
 * `agy` takes a skill's own name and a project's skill can share it. A folder
 * given to `agy` is one it may write in unasked, and it follows no link in
 * it: so copies, with no link to a package left in them. What a link leads to
 * outside its package is left out: `agy` would read it unasked.
 */
export const copySkills = Effect.fn("Antigravity.copySkills")(function* (
  temp: string,
  folders: readonly string[],
) {
  const root = join(temp, "skills");
  for (const folder of folders) {
    const manifest = yield* step(() =>
      readFile(join(dirname(folder), QUARK_PACKAGE.claudePlugin), "utf8"),
    );
    const plugin = yield* Schema.decodeEffect(Plugin)(manifest).pipe(Effect.mapError(failed));
    for (const entry of yield* step(() => readdir(folder, { withFileTypes: true }))) {
      if (!entry.isDirectory()) continue;
      // No quark's ID holds a dot, so two skills' folders are never one; a
      // Windows folder's name can't hold the colon.
      const copy = join(root, ".agents", "skills", `${plugin.name}.${entry.name}`);
      yield* copySkillFolder(
        plugin.name,
        dirname(folder),
        join(folder, entry.name),
        copy,
        ["."],
        (text) => text.replace(/^name:.*$/m, () => `name: ${plugin.name}:${entry.name}`),
      );
    }
  }
  return root;
});

/** Copies `from`, a folder of `quark`'s package `pack`, to `copy`, with no link left
 * in it: what one leads to stands in its place, and is left out where that is
 * outside the package. The SKILL.md of each of `skills`, folders in `from`, is
 * written new, as `said` makes it from its text. */
export const copySkillFolder = Effect.fn("copySkillFolder")(function* (
  quark: string,
  pack: string,
  from: string,
  copy: string,
  skills: readonly string[],
  said: (text: string) => string,
) {
  const real = yield* step(() => realpath(pack));
  const left: string[] = [];
  const within = async (path: string) => {
    if (`${await realpath(path)}${sep}`.startsWith(`${real}${sep}`)) return true;
    left.push(relative(pack, path));
    return false;
  };
  const files = skills.map((skill) => join(skill, "SKILL.md"));
  yield* step(() =>
    cp(from, copy, {
      recursive: true,
      dereference: true,
      filter: async (path) => !files.includes(relative(from, path)) && (await within(path)),
    }),
  );
  for (const file of files) {
    if (!(yield* step(() => within(join(from, file))))) continue;
    const text = yield* step(() => readFile(join(from, file), "utf8"));
    yield* step(() => writeFile(join(copy, file), said(text)));
  }
  for (const path of left)
    yield* Effect.logWarning(
      `${quark}'s ${path} leads outside its package: an engine's copy leaves it out`,
    );
});
