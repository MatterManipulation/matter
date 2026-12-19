import * as Schema from "effect/Schema";
import type { Problem } from "../sdk/problems.ts";

/** Settings → Skills: the person's own skills, in `~/.agents/skills` (the
 * Agent Skills standard's folder, `<name>/SKILL.md`), and what the page reads
 * of a quark's skill or of the guide to building quarks. */

/** One of the person's own skills, by its folder's name. `revision` is what
 * the page saw of it: a removal carries it and is refused once the skill
 * changed. `files` is the path Show files shows in its folder. `linked`: its
 * folder is itself a link, which a removal takes away, never what it leads to.
 * `claudeHasOwn`: Claude's skills folder holds another skill of this name,
 * which Claude reads in its place. */
export type YourSkill = {
  readonly name: string;
  readonly revision: string;
  readonly files: string;
  readonly linked: boolean;
  readonly claudeHasOwn: boolean;
} & (
  | { readonly state: "ready"; readonly description?: string; readonly body: string }
  /** Its `SKILL.md` can't be read: missing, or not text Matter can read. */
  | { readonly state: "unreadable" }
);

/** A skill of a quark whose skills agents get (`skillQuarks`), as main
 * answers it: the window's quarks carry no skills (`wireManifest`). The page
 * finds the quark's icon and name among its own by `installation`. */
export interface QuarkSkillListing {
  readonly installation: string;
  readonly quark: string;
  readonly name: string;
  readonly description: string;
  /** The quark is one Matter comes with. */
  readonly fromMatter: boolean;
}

/** One topic of the guide agents read before they build or change a quark:
 * its name, and when they read it. */
export interface GuideTopic {
  readonly name: string;
  readonly when: string;
}

/** What Matter's page reads the text of: a quark's skill, by its quark's ID
 * and the skill's name in its manifest, or a topic of the guide agents read
 * before they build or change a quark. The person's own are read whole with
 * the list. */
export const shownSkillSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("quark"),
    quark: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
    skill: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
  }),
  Schema.Struct({
    kind: Schema.Literal("guide"),
    topic: Schema.String.check(Schema.isBetweenCodePoints(1, 64)),
  }),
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

/** Why a skill on this computer isn't shared with the person's other computers. */
export type HeldBackReason = "link" | "tooLarge" | "tooManyFiles" | "name" | "unreadable";

/** A skill on this computer that sharing leaves alone, by its folder name. */
export interface HeldBackSkill {
  readonly name: string;
  readonly reason: HeldBackReason;
}

/** A paired computer this one can't share skills with now, for a reason the
 * person can act on (a computer that is merely away isn't listed). */
export interface UnsharedComputer {
  readonly id: string;
  readonly name: string;
  readonly reason: "needsUpdate";
}

/** What Settings → Skills shows of sharing the person's skills across
 * computers. While `<home>/skills-sync.json` can't be read, sharing pauses
 * untouched (`ok: false`, with `problem`). */
export type SkillsSyncView =
  | {
      readonly ok: true;
      readonly enabled: boolean;
      readonly unshared: readonly UnsharedComputer[];
      readonly heldBack: readonly HeldBackSkill[];
    }
  | {
      readonly ok: false;
      readonly problem: Problem;
    };

/** What the page asks of Matter about skills (`PageBridge`). */
export interface SkillsBridge {
  /** The person's own skills, by name; none while their folder doesn't exist. */
  yours(): Promise<readonly YourSkill[]>;
  /** The skills of the quarks whose skills agents get. */
  quarks(): Promise<readonly QuarkSkillListing[]>;
  /** The topics of the guide to building quarks. */
  guide(): Promise<readonly GuideTopic[]>;
  /** What a quark's skill, or a topic of the guide, tells agents. */
  read(skill: ShownSkill): Promise<string>;
  /** Removes the person's skill `name` as they saw it at `revision`. */
  remove(name: string, revision: string): Promise<void>;
  /** Copies a folder the person chooses into their skills: its name there,
   * or null when they chose none. */
  importFolder(): Promise<{ readonly name: string } | null>;
  /** Whether sharing is on, which computers can't share now, and which
   * skills on this computer are held back. */
  sync(): Promise<SkillsSyncView>;
  /** Turns sharing on or off across the person's connected computers. */
  setSync(enabled: boolean): Promise<SkillsSyncView>;
  /** Hears changes to sharing and watched skill files. */
  onSync(listener: (view: SkillsSyncView) => void): () => void;
}
