import { posix, win32 } from "node:path";
import { shellWord } from "../../shell-word.ts";

/** The home's `matter` launcher, in `platform`'s path form. */
const matterLauncher = (home: string, platform: NodeJS.Platform): string =>
  (platform === "win32" ? win32 : posix).join(home, "bin", "matter");

/** The words of the command that starts `<home>/bin/matter mcp`, the home's bridge.
 * On Windows the launcher is a batch file, which a client starts through cmd. */
export const launcherWords = (home: string, platform: NodeJS.Platform): [string, ...string[]] => {
  const launcher = matterLauncher(home, platform);
  return platform === "win32" ? ["cmd", "/c", `${launcher}.cmd`, "mcp"] : [launcher, "mcp"];
};

/** That command as one line a shell takes, each word quoted where it must be. */
export function launcherLine(home: string, platform: NodeJS.Platform): string {
  return launcherWords(home, platform)
    .map((word) => shellWord(word, platform))
    .join(" ");
}
