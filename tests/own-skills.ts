import { join } from "node:path";
import type { OwnSkillsFolders } from "../src/server/person-skills.ts";

/** Each agent's own skills folder for a test, in `home`: never a real one. */
export const ownSkillsIn = (home: string): OwnSkillsFolders => ({
  claude: join(home, "claude-skills"),
  codex: join(home, "codex-skills"),
  opencode: join(home, "opencode-skills"),
  pi: join(home, "pi-skills"),
  antigravity: join(home, "antigravity-skills"),
});
