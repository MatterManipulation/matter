// Environments and mode decision for scripts/ci/clone-quarks.ts and scripts/ci/quarks.ts.
import { delimiter, join } from "node:path";

/** Temporary workflow switch while the official quark repositories are still private. */
export const QUARKS_PRIVATE_VAR = "OFFICIAL_QUARKS_PRIVATE";

export type QuarksMode =
  | { readonly action: "skip"; readonly summary: string }
  | { readonly action: "run" };

/** Decides whether the official quarks check runs or skips.
 * Only an explicit `"true"` skips the check; anything else (unset, `"false"`,
 * or any other string) runs it so every clone error fails the job. */
export function quarksMode(value: string | undefined): QuarksMode {
  if (value === "true") {
    return {
      action: "skip",
      summary: `Official quarks check skipped (${QUARKS_PRIVATE_VAR}=true): checked nothing.`,
    };
  }
  return { action: "run" };
}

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
