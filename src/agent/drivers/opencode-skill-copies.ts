import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import type { QuarkManifest } from "../../sdk/contracts.ts";
import { skillByQuarkCall } from "../../sdk/quark-call.ts";
import { EngineStartFailed } from "./engine.ts";

/** Where OpenCode's copies of the quarks' skills are kept, under Matter's
 * home: the engine runtime empties it as it starts (`makeEngineRuntime`). */
export const opencodeSkillCopies = (home: string) => join(home, "cache", "opencode-skills");

/** The quarks' skills `folders` as OpenCode is given them: a copy of each in
 * `home`, saying first how its quark's tools are called where they aren't
 * listed (`skillByQuarkCall`). A package's folder is named by what it holds,
 * and so is its copy: made once, and where the agent knows it at every start. */
export const copySkills = (home: string, folders: readonly string[]) =>
  Effect.try({
    try: () => folders.map((folder) => copied(opencodeSkillCopies(home), folder)),
    catch: (cause) =>
      new EngineStartFailed({ message: "Matter couldn't give OpenCode the quarks' skills", cause }),
  });

/** Made in one go, a few small files, so no other start meets it half made. */
function copied(root: string, folder: string): string {
  const from = dirname(folder);
  const copy = join(root, basename(from));
  if (existsSync(copy)) return copy;
  const {
    id,
    operations,
    skills = [],
  }: QuarkManifest = JSON.parse(readFileSync(join(from, "quark.json"), "utf8"));
  const making = `${copy}.making`;
  cpSync(folder, making, { recursive: true });
  for (const { name } of operations.length ? skills : []) {
    const skill = join(making, name, "SKILL.md");
    writeFileSync(skill, skillByQuarkCall(id, readFileSync(skill, "utf8")));
  }
  renameSync(making, copy);
  return copy;
}
