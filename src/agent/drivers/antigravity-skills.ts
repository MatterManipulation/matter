import { createHash } from "node:crypto";
import { cp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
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
  new EngineStartFailed({ message: "Matter couldn't give Antigravity the quarks' skills", cause });
const step = <A>(run: () => Promise<A>) => tryPromiseToEnd({ try: run, catch: failed });

/** The folder in `temps` for the skills of `conversation`, the same at each of
 * its starts: `agy` writes each skill's path ahead of the conversation, so a
 * new one empties the provider's prompt cache. No session removes it, since the
 * next can start before the last has ended: each fills it anew, and what is
 * left goes with `temps`. */
export const skillsTemp = (temps: string, conversation: string) =>
  join(temps, `skills-${createHash("sha256").update(conversation).digest("hex").slice(0, 16)}`);

/**
 * The quarks' skills as a folder `agy` finds skills in, in `temp`, in place of
 * what an earlier start left there: a copy of each, named as the other engines
 * name it (`matter-<quark>:<skill>`), since `agy` takes a skill's own name and
 * a project's skill can share it. A folder given to `agy` is one it may write
 * in unasked, and it follows no link in it: so copies, with no link to a
 * package left in them. What a link leads to outside its package is left out:
 * `agy` would read it unasked.
 */
export const copySkills = Effect.fn("Antigravity.copySkills")(function* (
  temp: string,
  folders: readonly string[],
) {
  const root = join(temp, "skills");
  yield* step(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const folder of folders) {
    const manifest = yield* step(() =>
      readFile(join(dirname(folder), QUARK_PACKAGE.claudePlugin), "utf8"),
    );
    const plugin = yield* Schema.decodeEffect(Plugin)(manifest).pipe(Effect.mapError(failed));
    const real = yield* step(() => realpath(dirname(folder)));
    const left: string[] = [];
    const within = async (path: string) => {
      if (`${await realpath(path)}${sep}`.startsWith(`${real}${sep}`)) return true;
      left.push(relative(dirname(folder), path));
      return false;
    };
    for (const entry of yield* step(() => readdir(folder, { withFileTypes: true }))) {
      if (!entry.isDirectory()) continue;
      const from = join(folder, entry.name);
      const skill = join(from, "SKILL.md");
      // No quark's ID holds a dot, so two skills' folders are never one; a
      // Windows folder's name can't hold the colon.
      const copy = join(root, ".agents", "skills", `${plugin.name}.${entry.name}`);
      yield* step(() =>
        cp(from, copy, {
          recursive: true,
          dereference: true,
          filter: async (path) => path !== skill && (await within(path)),
        }),
      );
      if (!(yield* step(() => within(skill)))) continue;
      const text = yield* step(() => readFile(skill, "utf8"));
      yield* step(() =>
        writeFile(
          join(copy, "SKILL.md"),
          text.replace(/^name:.*$/m, () => `name: ${plugin.name}:${entry.name}`),
        ),
      );
    }
    for (const path of left)
      yield* Effect.logWarning(
        `${plugin.name}'s ${path} leads outside its package: Antigravity's copy leaves it out`,
      );
  }
  return root;
});
