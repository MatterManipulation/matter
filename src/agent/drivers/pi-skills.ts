import { join } from "node:path";
import { engineFolder } from "./engine-folder.ts";

/** Pi's own skills folder, as its RPC's `get_commands` answers (1.10.0). */
export const piSkillsDir = (env: Readonly<Record<string, string | undefined>>, userHome: string) =>
  join(engineFolder(env, "PI_CODING_AGENT_DIR") ?? join(userHome, ".pi", "agent"), "skills");
