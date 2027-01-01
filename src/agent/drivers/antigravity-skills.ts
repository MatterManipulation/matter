import { cp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { skillByQuarkCall } from "../../sdk/quark-call.ts";
import { tryPromiseToEnd } from "../../settled-promise.ts";
import { EngineStartFailed } from "./engine.ts";

/** Antigravity's own skills folder, which no variable moves
 * (antigravity.google/docs/skills; `agy` 1.6.1 lists what it holds). */
export const antigravitySkillsDir = (userHome: string) =>
  join(userHome, ".gemini", "config", "skills");

const Manifest = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, operations: Schema.Array(Schema.Unknown) }),
);

const failed = (cause: unknown) =>
  new EngineStartFailed({ message: "Matter couldn't give the agent the quarks' skills", cause });
const step = <A>(run: () => Promise<A>) => tryPromiseToEnd({ try: run, catch: failed });

/**
 * The quarks' skills as a folder `engine` finds skills in, in `temp`: a copy
 * of each, saying how its quark's tools are called, as neither engine lists
 * them (`skillByQuarkCall`). OpenCode's keeps its folder's name, its ID there.
 * Antigravity's is named as the other engines name it (`matter-<quark>:<skill>`),
 * since `agy` takes a skill's own name and a project's skill can share it. A folder
 * given to `agy` is one it may write in unasked, and it follows no link in
 * it: so copies, with no link to a package left in them. What a link leads to
 * outside its package is left out: `agy` would read it unasked.
 */
export const copySkills = Effect.fn("Agent.copySkills")(function* (
  temp: string,
  folders: readonly string[],
  engine: "antigravity" | "opencode",
) {
  const root = join(temp, "skills");
  for (const folder of folders) {
    const manifest = yield* step(() => readFile(join(dirname(folder), "quark.json"), "utf8"));
    const { id, operations } = yield* Schema.decodeEffect(Manifest)(manifest).pipe(
      Effect.mapError(failed),
    );
    // As its package's plugin is named (`QUARK_PACKAGE.claudePlugin`).
    const plugin = `matter-${id}`;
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
      const copy =
        engine === "opencode"
          ? join(root, plugin, entry.name)
          : join(root, ".agents", "skills", `${plugin}.${entry.name}`);
      yield* step(() =>
        cp(from, copy, {
          recursive: true,
          dereference: true,
          filter: async (path) => path !== skill && (await within(path)),
        }),
      );
      if (!(yield* step(() => within(skill)))) continue;
      const own = yield* step(() => readFile(skill, "utf8"));
      const text = operations.length ? skillByQuarkCall(id, own) : own;
      const named =
        engine === "opencode"
          ? text
          : text.replace(/^name:.*$/m, () => `name: ${plugin}:${entry.name}`);
      yield* step(() => writeFile(join(copy, "SKILL.md"), named));
    }
    for (const path of left)
      yield* Effect.logWarning(
        `${plugin}'s ${path} leads outside its package: the agent's copy leaves it out`,
      );
  }
  return root;
});
