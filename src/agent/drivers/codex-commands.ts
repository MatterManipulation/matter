import type * as Schema from "effect/Schema";
import type { Command } from "../../sdk/agent-commands.ts";
import type * as codex from "./codex-schemas.ts";
import type { InputPart } from "./engine.ts";
/** A skill Codex offers, typed after `/` by its name. */
export interface Skill {
  name: string;
  path: string;
  description: string;
}
/** Codex's own commands that its app server runs. Its others belong to its
 * terminal (its status, its pickers) or to Matter's controls (plan mode). */
const BUILT_IN = [
  {
    name: "review",
    description: "Review uncommitted changes, or review with custom instructions.",
    hint: "optional review instructions",
  },
  {
    name: "review-branch",
    description: "Review changes relative to a base branch.",
    hint: "branch name",
  },
  { name: "review-commit", description: "Review a specific commit.", hint: "commit sha" },
  { name: "compact", description: "Summarize the conversation to free up its context." },
] as const satisfies readonly Command[];
type BuiltIn = (typeof BUILT_IN)[number]["name"];
/** What Codex reviews, as `review/start` names it. */
type ReviewTarget =
  | {
      type: "uncommittedChanges";
    }
  | {
      type: "baseBranch";
      branch: string;
    }
  | {
      type: "commit";
      sha: string;
      title: null;
    }
  | {
      type: "custom";
      instructions: string;
    };
/** A message typed as one of Codex's commands, as Codex runs it. */
export type Typed =
  | {
      kind: "review";
      target: ReviewTarget;
    }
  | {
      kind: "compact";
    }
  /** A skill runs as Codex's own box sends it: the words with its `$name`,
   * and the skill itself beside them. */
  | {
      kind: "skill";
      input: unknown[];
    }
  /** It names a command but can't run as typed: nothing reaches Codex. */
  | {
      kind: "incomplete";
      reason: string;
    };
/** The skills Codex offers, from `skills/list`: the enabled ones, each once,
 * and none that a command of Codex's own already names. */
export function skillsOf(read: Schema.Schema.Type<typeof codex.skillsList>): Skill[] {
  const taken = new Set<string>(BUILT_IN.map((command) => command.name));
  const skills: Skill[] = [];
  for (const entry of read.data)
    for (const skill of entry.skills) {
      if (!skill.enabled || taken.has(skill.name)) continue;
      taken.add(skill.name);
      skills.push({
        name: skill.name,
        path: skill.path,
        description:
          skill.interface?.shortDescription ?? skill.shortDescription ?? skill.description,
      });
    }
  return skills;
}
/** What the box offers after `/`: Codex's own commands, then its skills,
 * which a message also names as `$name` anywhere in its words. */
export function commandsOf(skills: readonly Skill[]): Command[] {
  return [
    ...BUILT_IN,
    ...skills.map(({ name, description }) => ({
      name,
      ...(description ? { description } : {}),
      skill: "anywhere" as const,
    })),
  ];
}
/** The skills a message's words name as `$name`, each once, as Codex's own
 * box sends them beside the words: a name Codex offers, exactly, with a
 * sentence's closing mark after it left off. */
export function mentionedSkills(input: readonly InputPart[], skills: readonly Skill[]): unknown[] {
  const named = new Set<string>();
  for (const part of input)
    if (part.kind === "text")
      for (const [, token = ""] of part.text.matchAll(/(?<!\S)\$(\S+)/g))
        named.add(token.replace(/[.,;:!?)]+$/, ""));
  return skills
    .filter((skill) => named.has(skill.name))
    .map((skill) => ({ type: "skill", name: skill.name, path: skill.path }));
}
/** The command a message runs, when it is one: the person's words alone,
 * starting with `/` and a name Codex offers. Anything else reaches Codex as
 * the words they are. */
export function commandIn(
  input: readonly InputPart[],
  skills: readonly Skill[],
): Typed | undefined {
  const [only, ...more] = input;
  if (only?.kind !== "text" || more.length > 0) return undefined;
  const typed = only.text.trimStart();
  if (!typed.startsWith("/")) return undefined;
  const name = typed.slice(1).split(/\s/, 1)[0] ?? "";
  const rest = typed.slice(1 + name.length).trim();
  if (BUILT_IN.some((command) => command.name === name)) return builtIn(name as BuiltIn, rest);
  const skill = skills.find((each) => each.name === name);
  if (!skill) return undefined;
  const text = rest ? `$${name} ${rest}` : `$${name}`;
  return {
    kind: "skill",
    input: [
      { type: "text", text, text_elements: [] },
      { type: "skill", name: skill.name, path: skill.path },
    ],
  };
}
function builtIn(name: BuiltIn, rest: string): Typed {
  const [first = ""] = rest.split(/\s/, 1);
  switch (name) {
    case "review":
      return {
        kind: "review",
        target: rest ? { type: "custom", instructions: rest } : { type: "uncommittedChanges" },
      };
    case "review-branch":
      return first
        ? { kind: "review", target: { type: "baseBranch", branch: first } }
        : { kind: "incomplete", reason: "/review-branch needs the branch to review against." };
    case "review-commit":
      return first
        ? { kind: "review", target: { type: "commit", sha: first, title: null } }
        : { kind: "incomplete", reason: "/review-commit needs the commit to review." };
    case "compact":
      return { kind: "compact" };
  }
}
