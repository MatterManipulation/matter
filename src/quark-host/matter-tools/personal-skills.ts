import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { yourSkillNameSchema } from "../../contract/skills.ts";
import { matterFailure } from "../../sdk/coded-error.ts";
import { FileError, missingFile } from "../../sdk/files.ts";
import { QUARK_LIMITS } from "../../sdk/limits.ts";
import { skillFile } from "../../sdk/skill-file.ts";

/** The configured personal skills folder, trusted wherever the person keeps it. */
export class AgentSkillsRoot extends Context.Service<AgentSkillsRoot, string>()(
  "@matter/AgentSkillsRoot",
) {}

export class PersonalSkillUnavailable extends matterFailure<PersonalSkillUnavailable>()(
  "PERSONAL_SKILL_UNAVAILABLE",
  {
    message: "That personal skill isn't available here.",
    agentGuidance:
      "In a Matter conversation, call matter_skill with no arguments for the names. Neither the named folder nor its SKILL.md may be a link.",
  },
) {}

const unavailable = () => new PersonalSkillUnavailable();
const validName = Schema.is(yourSkillNameSchema);

/** Match names from disk exactly, including on case-insensitive volumes.
 * An agent can ask only for SKILL.md itself, never a path or a sibling. */
const folders = (root: string) =>
  Effect.tryPromise({
    try: () => readdir(root, { withFileTypes: true }),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed([]),
    ),
    Effect.mapError(unavailable),
    Effect.map((entries) =>
      entries
        .filter(
          (entry) => entry.isDirectory() && !entry.name.startsWith(".") && validName(entry.name),
        )
        .map((entry) => entry.name),
    ),
  );

const regular = async (path: string) => {
  const stat = await lstat(path);
  return stat.isFile() && stat.nlink === 1 && stat.size <= QUARK_LIMITS.resultBytes
    ? stat
    : undefined;
};

export const personalSkillNames = (root: string) =>
  Effect.flatMap(folders(root), (names) =>
    Effect.filter(
      names,
      (name) =>
        Effect.tryPromise(() => regular(join(root, name, "SKILL.md"))).pipe(
          Effect.map(Boolean),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 8 },
    ),
  );

export const personalSkill = (root: string, name: string) =>
  Effect.gen(function* () {
    if (!(yield* folders(root)).includes(name)) return yield* unavailable();
    const folder = join(root, name);
    const path = join(folder, "SKILL.md");
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const parent = await lstat(folder);
        if (!parent.isDirectory()) throw unavailable();
        const file = await regular(path);
        if (!file) throw unavailable();
        const handle = await open(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
        try {
          // A swap between checking the entry and opening it must not redirect a read.
          const opened = await handle.stat();
          const current = await lstat(folder);
          if (
            opened.dev !== file.dev ||
            opened.ino !== file.ino ||
            current.dev !== parent.dev ||
            current.ino !== parent.ino
          )
            throw unavailable();
          return skillFile(await handle.readFile({ encoding: "utf8", signal })).body.trim();
        } finally {
          await handle.close();
        }
      },
      catch: unavailable,
    });
  });
