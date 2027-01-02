import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { skillByQuarkCall } from "../../sdk/quark-call.ts";
import { tryPromiseToEnd } from "../../settled-promise.ts";
import { EngineStartFailed } from "./engine.ts";

/** Where OpenCode's copies of the quarks' skills are kept, under Matter's
 * home: the engine runtime empties it as it starts (`makeEngineRuntime`). */
export const opencodeSkillCopies = (home: string) => join(home, "cache", "opencode-skills");

const readManifest = Schema.decodeUnknownPromise(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      operations: Schema.Array(Schema.Unknown),
      skills: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  ),
);

/** The quarks' skills `folders` as OpenCode is given them: a copy of each in
 * `root`, saying first how its quark's tools are called, since OpenCode lists
 * none (`skillByQuarkCall`). A package's folder is named by what it holds,
 * and so is its copy: made once, and where the agent knows it at every start. */
export const copySkills = Effect.fn("OpenCode.copySkills")(
  (root: string, folders: readonly string[]) =>
    Effect.forEach(folders, (folder) =>
      tryPromiseToEnd({
        try: () => copied(root, folder),
        catch: (cause) =>
          new EngineStartFailed({
            message: "Matter couldn't give OpenCode the quarks' skills",
            cause,
          }),
      }),
    ),
);

async function copied(root: string, folder: string): Promise<string> {
  const from = dirname(folder);
  const copy = join(root, basename(from));
  if (existsSync(copy)) return copy;
  const { id, operations, skills } = await readManifest(
    await readFile(join(from, "quark.json"), "utf8"),
  );
  // Whole before it has its name: conversations start beside each other.
  const making = `${copy}.${randomUUID()}`;
  await cp(folder, making, { recursive: true });
  for (const { name } of operations.length ? skills : []) {
    const skill = join(making, name, "SKILL.md");
    await writeFile(skill, skillByQuarkCall(id, await readFile(skill, "utf8")));
  }
  await rename(making, copy).catch(async (error) => {
    await rm(making, { recursive: true, force: true });
    if (!existsSync(copy)) throw error;
  });
  return copy;
}
