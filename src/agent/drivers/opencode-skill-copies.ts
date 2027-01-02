import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { replace } from "../../sdk/files.ts";
import { skillByQuarkCall } from "../../sdk/quark-call.ts";
import { copySkillFolder } from "./antigravity-skills.ts";

/** Where OpenCode's copies of the quarks' skills are kept, under Matter's
 * home: the engine runtime empties it as it starts (`makeEngineRuntime`). */
export const opencodeSkillCopies = (home: string) => join(home, "cache", "opencode-skills");

/** The quarks' skills `folders` as OpenCode is given them: a copy of each in
 * `home`, saying first how its quark's tools are called where they aren't
 * listed (`skillByQuarkCall`). A package's folder is named by what it holds,
 * and so is its copy: made once, and where the agent knows it at every start.
 * One that can't be copied is given as it is. */
export const copySkills = (home: string, folders: readonly string[]) =>
  Effect.forEach(folders, (folder) =>
    copied(opencodeSkillCopies(home), folder).pipe(
      Effect.catchCause((cause) =>
        Effect.as(Effect.logError(`OpenCode is given ${folder} uncopied`, cause), folder),
      ),
    ),
  );

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    operations: Schema.Array(Schema.Unknown),
    skills: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String }))),
  }),
);

const copied = Effect.fnUntraced(function* (root: string, folder: string) {
  const from = dirname(folder);
  const copy = join(root, basename(from));
  if (existsSync(copy)) return copy;
  const text = yield* Effect.tryPromise(() => readFile(join(from, "quark.json"), "utf8"));
  const { id, operations, skills = [] } = yield* Schema.decodeEffect(Manifest)(text);
  const names = skills.map(({ name }) => name);
  // Whole before it has its name: conversations start beside each other.
  const making = `${copy}.${randomUUID()}`;
  yield* copySkillFolder(id, from, folder, making, names, (skill) =>
    operations.length ? skillByQuarkCall(id, skill) : skill,
  ).pipe(
    Effect.andThen(replace(making, copy)),
    Effect.catch((error) => (existsSync(copy) ? Effect.void : Effect.fail(error))),
    Effect.ensuring(Effect.promise(() => rm(making, { recursive: true, force: true }))),
  );
  return copy;
});
