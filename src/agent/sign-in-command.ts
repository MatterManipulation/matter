import type { Platform } from "../platforms.ts";

/** A command for a person to run, in the shell it is written for. */
export interface ShellCommand {
  readonly language: "sh" | "powershell";
  readonly code: string;
}

/** Characters a POSIX shell and PowerShell each read as part of a bare word. */
const BARE_POSIX = /^[\w@%+=:,./-]+$/;
const BARE_POWERSHELL = /^[\w:\\.-]+$/;

/** The command that runs the binary at `path` on `platform`: its full path,
 * which no PATH can change, in single quotes where that shell needs them
 * (PowerShell runs a quoted path through `&`). */
export function commandRunning(path: string, platform: Platform): ShellCommand {
  if (platform.startsWith("win32"))
    return {
      language: "powershell",
      code: BARE_POWERSHELL.test(path) ? path : `& '${path.replaceAll("'", "''")}'`,
    };
  return {
    language: "sh",
    code: BARE_POSIX.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`,
  };
}
