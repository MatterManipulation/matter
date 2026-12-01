import { accessSync, constants as fs, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, resolve } from "node:path";

const windows = process.platform === "win32";

/** The environment a program Matter starts for a quark gets: `base`
 * without what made Matter's own process run as Node, with `overrides`
 * (null removes one), each in place of a name that differs only in case on
 * Windows, whose names have none. */
export function programEnv(
  base: NodeJS.ProcessEnv,
  overrides: Record<string, string | null> | undefined,
): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (windows)
      for (const inherited of Object.keys(env))
        if (inherited.toUpperCase() === key.toUpperCase()) delete env[inherited];
    if (value === null) delete env[key];
    else env[key] = value;
  }
  return env;
}

/** Why `cwd` can't be a program's folder, if it can't. */
export function folderProblem(cwd: string): string | undefined {
  try {
    if (statSync(cwd).isDirectory()) return undefined;
    return `${cwd} isn't a folder.`;
  } catch {
    return `The folder ${cwd} isn't there.`;
  }
}

/**
 * The program `file` names, as a shell finds it: a path from `cwd`, otherwise
 * the first executable in the environment's PATH, and on Windows with one of
 * PATHEXT's endings when it has none of its own. Undefined when there is
 * none, which a quark hears as a failure to start rather than a program that
 * exited. With `executable: false`, any file of that name, runnable or not.
 */
export function programAt(
  file: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  { executable = true }: { readonly executable?: boolean } = {},
): string | undefined {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => (windows ? key.toUpperCase() === name : key === name))?.[1];
  const endings = windows
    ? ["", ...(variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
    : [""];
  const runnable = (path: string) => {
    try {
      if (!statSync(path).isFile()) return false;
      if (executable && !windows) accessSync(path, fs.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const named = (path: string) => endings.map((ending) => path + ending).find(runnable);
  if (/[\\/]/.test(file)) return named(resolve(cwd, file));
  // As spawn looks it up (libuv's execvpe): the PATH of its own environment,
  // or the system's default without one; on macOS and Linux an empty entry
  // is its folder, and a relative one is read from its folder too.
  for (const folder of (variable("PATH") ?? (windows ? "" : "/usr/bin:/bin")).split(delimiter)) {
    if (!folder && windows) continue;
    const found = named(resolve(cwd, folder, file));
    if (found) return found;
  }
  return undefined;
}

/** A path as people read it: the home folder as ~, except on Windows, where
 * nobody writes it so. */
/** `text` with the person's `home` folder written as `~` wherever a path in
 * it starts there, as `displayPath` writes one path: no line a person reads
 * spells out their home, whatever its length. */
export function homeShown(text: string, home: string = homedir()): string {
  if (windows || home.length < 2) return text;
  const escaped = home.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  // Not the start of a longer name: "/home/ad" leaves "/home/ada" alone.
  return text.replace(new RegExp(`${escaped}(?![\\w.-])`, "g"), "~");
}

export const displayPath = (path: string) =>
  !windows && (path === homedir() || path.startsWith(`${homedir()}/`))
    ? `~${path.slice(homedir().length)}`
    : path;
