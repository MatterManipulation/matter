import { join } from "node:path";
import * as Schema from "effect/Schema";
import { matterFailure } from "./coded-error.ts";

/** The system's own tar. A Mac always has it in /usr/bin; Windows in System32,
 * where Git for Windows' tar, ahead on PATH, would read `C:\…` as a host.
 * Linux distributions put it on PATH. */
export function systemTar(): string {
  if (process.platform === "darwin") return "/usr/bin/tar";
  if (process.platform === "win32")
    return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return "tar";
}

/** A command or an argument (`path`) that cmd.exe would expand. */
class PathHasPercent extends matterFailure<PathHasPercent>()("PATH_HAS_PERCENT", {
  fields: { path: Schema.String },
  message: "Windows can't pass text containing % to this command.",
  guidance: "Ask your agent to check what was passed to the command.",
  agentGuidance: ({ path }) =>
    `Pass a command and arguments without %. If the offending value is a path, move or rename that path before trying again.\nWindows can't pass "${path}" to a command.`,
}) {}

/** What runs `command` with `args`, as Node's spawn takes it. Elsewhere that is
 * them as they are. On Windows npm and pnpm are `.cmd` scripts, which only
 * cmd.exe runs: the command line goes through it whole, each argument quoted,
 * as Node itself quotes nothing it hands a shell. */
export function commandLine(
  command: string,
  args: readonly string[],
): [file: string, args: string[], options: { windowsVerbatimArguments?: boolean }] {
  if (process.platform !== "win32") return [command, [...args], {}];
  // cmd.exe expands %NAME% even inside quotes, and nothing escapes it there.
  const expanded = [command, ...args].find((value) => value.includes("%"));
  if (expanded) throw new PathHasPercent({ path: expanded });
  const line = [command, ...args].map(quoted).join(" ");
  // No AutoRun commands, and no !NAME! expansion, whatever the registry says.
  return [
    process.env.ComSpec ?? "cmd.exe",
    ["/d", "/v:off", "/s", "/c", `"${line}"`],
    { windowsVerbatimArguments: true },
  ];
}

/** An argument as both readers of the line take it whole: cmd.exe, for which a
 * quote pair keeps & | < > ^ ( ) plain, and the program, which reads "" inside
 * quotes as one quote and backslashes before a quote as escapes, so a run of
 * them there is doubled. */
function quoted(value: string): string {
  if (value !== "" && !/[\s"&|<>^()]/.test(value)) return value;
  const inside = value.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, "$1$1");
  return `"${inside}"`;
}
