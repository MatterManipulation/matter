import { join } from "node:path";
import { engineFolder } from "./engine-folder.ts";

/** OpenCode's own skills folder (opencode.ai/docs/skills). Its variables are
 * in its source (v2.3.0, `packages/util/src/global.ts`, `global-roots.ts`). */
export const opencodeSkillsDir = (
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
) =>
  join(
    engineFolder(env, "OPENCODE_CONFIG_DIR") ??
      join(engineFolder(env, "XDG_CONFIG_HOME") ?? join(userHome, ".config"), "opencode"),
    "skills",
  );
