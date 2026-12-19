import { join } from "node:path";

/** The person's own skills folder, as the Agent Skills standard places it.
 * Codex, OpenCode, Pi and Antigravity read it there themselves; Matter links
 * its skills for Claude (`claude-skills.ts`) and lists them in Settings →
 * Skills (`person-skills.ts`). */
export const personSkillsFolder = (userHome: string) => join(userHome, ".agents", "skills");
