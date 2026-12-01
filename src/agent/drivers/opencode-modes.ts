// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/provider-opencode/src/server/v2/adapter.ts
import { ACCESS_NAMES, PLAN_DESCRIPTION } from "../engines.ts";
import type { EngineMode } from "./engine.ts";
import { SECRET_FILES } from "./opencode-secrets.ts";

/** One of OpenCode's permission rules: the last rule an action and its
 * resource match decides it. A session's rules come after its agent's, and
 * a subagent's session copies its parent's as it starts. */
export interface Rule {
  readonly action: string;
  readonly resource: string;
  readonly effect: "allow" | "ask" | "deny";
}

const rule = (action: string, effect: Rule["effect"], resource = "*"): Rule => ({
  action,
  resource,
  effect,
});

// Ordinary reads do not ask in "Asks before each change", wherever the file is.
const READS = ["read", "glob", "grep", "list", "question", "skill", "subagent"];
const SECRETS = SECRET_FILES.map((pattern) => rule("read", "ask", pattern));

interface Posture {
  readonly name: string;
  readonly description?: string;
  /** OpenCode's agent for the mode: its plan agent only plans. */
  readonly agent: "build" | "plan";
  readonly rules: readonly Rule[];
}

/** Matter's modes on OpenCode, by Matter's IDs for them, each as the rules
 * that make OpenCode ask before what the mode doesn't let run alone: an
 * asked action reaches Matter's approval, and nothing else is ever run. */
export const MODES = {
  "full-access": { name: ACCESS_NAMES.own, agent: "build", rules: [rule("*", "allow")] },
  "auto-edit": {
    name: ACCESS_NAMES.decides,
    agent: "build",
    // Edits inside the folder run; a command, or anything outside it, asks.
    rules: [rule("shell", "ask"), rule("external_directory", "ask"), ...SECRETS],
  },
  supervised: {
    name: ACCESS_NAMES.asks,
    agent: "build",
    // OpenCode checks the folder separately from the act. Let that check
    // pass: edit and shell still ask, inside the folder and outside it.
    rules: [
      rule("*", "ask"),
      rule("external_directory", "allow"),
      ...READS.map((action) => rule(action, "allow")),
      ...SECRETS,
    ],
  },
  plan: {
    name: "Plan",
    description: PLAN_DESCRIPTION,
    agent: "plan",
    // As "Asks before each change", with no edit at all but the plan agent's
    // own plan file (`planRules`).
    rules: [
      rule("*", "ask"),
      ...READS.map((action) => rule(action, "allow")),
      rule("edit", "deny"),
      ...SECRETS,
    ],
  },
} as const satisfies Record<string, Posture>;
type ModeId = keyof typeof MODES;

/** `mode`'s posture, or none for one Matter doesn't know: such a mode fails
 * closed, never opening a session under rules nobody chose. */
export function postureOf(mode: string): Posture | undefined {
  return Object.hasOwn(MODES, mode) ? MODES[mode as ModeId] : undefined;
}

/** `posture`'s rules in a session whose agent has `agentRules`: the plan
 * agent keeps the edits its own rules allow on a named path (its plan file),
 * which the posture's edit deny would otherwise end. */
export function planRules(posture: Posture, agentRules: readonly Rule[]): readonly Rule[] {
  if (posture.agent !== "plan") return posture.rules;
  const own = agentRules.filter(
    (each) => each.action === "edit" && each.effect === "allow" && each.resource !== "*",
  );
  return [...posture.rules, ...own];
}

export const ENGINE_MODES: EngineMode[] = (Object.keys(MODES) as ModeId[]).map((id) => {
  const { name, ...rest } = MODES[id];
  return { id, name, ...("description" in rest ? { description: rest.description } : {}) };
});
