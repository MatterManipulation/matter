import { join } from "node:path";
import { engineFolder } from "./engine-folder.ts";

/** Codex's own skills folder, as its app server's `skills/list` answers
 * (0.179.0). Its bundled ones are in a hidden folder there. */
export const codexSkillsDir = (
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
) => join(engineFolder(env, "CODEX_HOME") ?? join(userHome, ".codex"), "skills");
