// Environments for scripts/ci/clone-quarks.ts and scripts/ci/quarks.ts.
import { delimiter, join } from "node:path";

/** git's environment for anonymous clones: strips ambient git auth and config
 * variables and disables interactive credential prompts. */
export function anonymousGitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (
      key === "GIT_ASKPASS" ||
      key === "SSH_ASKPASS" ||
      key === "GIT_CONFIG_PARAMETERS" ||
      key === "GIT_CONFIG_COUNT" ||
      /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)
    )
      continue;
    cleaned[key] = value;
  }
  return {
    ...cleaned,
    GIT_TERMINAL_PROMPT: "0",
  };
}

/** A quark's environment: the check's home and its kit's tools first on PATH,
 * npm's downloads in `npmCache`. */
export function quarkEnvironment(
  env: NodeJS.ProcessEnv,
  { home, kitTools, npmCache }: { home: string; kitTools: string; npmCache: string },
): NodeJS.ProcessEnv {
  return {
    ...env,
    MATTER_HOME: home,
    PATH: [join(home, "bin"), kitTools, env.PATH].join(delimiter),
    npm_config_cache: npmCache,
  };
}
