import * as Schema from "effect/Schema";

/** Settings → Skills: the person's own skills, in `~/.agents/skills` (the
 * Agent Skills standard's folder, `<name>/SKILL.md`), and what the page reads
 * of a quark's skill or of the guide to building quarks. */

/** One of the person's own skills, by its folder's name. `revision` is what
 * the page saw of it: a removal carries it and is refused once the skill
 * changed. `files` is the path Show files shows in its folder. `linked`: its
 * folder is itself a link, which a removal takes away, never what it leads to. */
export type YourSkill = {
  readonly name: string;
  readonly revision: string;
  readonly files: string;
  readonly linked: boolean;
} & (
  | { readonly state: "ready"; readonly description?: string; readonly body: string }
  /** Its `SKILL.md` can't be read: missing, or not text Matter can read. */
  | { readonly state: "unreadable" }
);

/** A skill Matter's page opens to read: a quark's, by its quark's ID and the
 * skill's name in its manifest, or the guide agents read before they build or
 * change a quark. The person's own are read whole with the list. */
export const shownSkillSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("quark"),
    quark: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
    skill: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
  }),
  Schema.Struct({ kind: Schema.Literal("guide") }),
]);
export type ShownSkill = typeof shownSkillSchema.Type;

/** A name the page sends for one of the person's skills: one folder's name in
 * `~/.agents/skills`, never a path. The server checks it again where it joins
 * it to that folder (`skillFolder`, `person-skills.ts`). */
export const yourSkillNameSchema = Schema.String.check(
  Schema.isBetweenCodePoints(1, 255),
  Schema.makeFilter((name) => name !== "." && name !== ".." && !/[/\\:\0]/.test(name), {
    message: "a skill's folder name",
  }),
);

/** What the page asks of Matter about skills (`PageBridge`). */
export interface SkillsBridge {
  /** The person's own skills, by name; none while their folder doesn't exist. */
  yours(): Promise<readonly YourSkill[]>;
  /** What a quark's skill tells agents, or the guide's index of topics. */
  read(skill: ShownSkill): Promise<string>;
  /** Removes the person's skill `name` as they saw it at `revision`. */
  remove(name: string, revision: string): Promise<void>;
  /** Copies a folder the person chooses into their skills: its name there,
   * or null when they chose none. */
  importFolder(): Promise<{ readonly name: string } | null>;
}
