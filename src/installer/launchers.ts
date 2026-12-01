import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { portable } from "../sdk/files.ts";
import { diskFailed } from "./failures.ts";

/** The commands Matter runs on its own Node, and the package each comes from;
 * `node` is that Node itself, for what they start in turn, such as a package's
 * install script, on a machine with no Node of its own. npm adds only versions
 * published a day or more ago; a lockfile's versions install as they are. */
const NODE_TOOLS = [
  { command: "node" },
  { command: "npm", from: "npm", args: ["--min-release-age=1"] },
  { command: "tsc", from: "typescript" },
  { command: "vitest", from: "vitest" },
] as const;

/** Where `command` starts in Matter's package `from`, by its `bin`. */
export const entryOf = Effect.fn("entryOf")(function* (
  packages: string,
  from: string,
  command: string,
) {
  const directory = join(packages, from);
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(directory, "package.json"), "utf8"),
    catch: diskFailed,
  });
  return yield* Effect.try({
    try: () => {
      // Preserve the native parse/bin failures, including a non-object manifest.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      const { bin } = JSON.parse(text);
      return join(directory, typeof bin === "string" ? bin : bin[command]);
    },
    catch: diskFailed,
  });
});

/** A launcher for each of `NODE_TOOLS` in `folder`, from Matter's packages,
 * on `node`: Electron's binary, run as Node, or node. */
export const writeNodeTools = Effect.fn("writeNodeTools")(function* (
  folder: string,
  packages: string,
  node: string,
) {
  yield* Effect.tryPromise({ try: () => mkdir(folder, { recursive: true }), catch: diskFailed });
  for (const tool of NODE_TOOLS)
    yield* writeLauncher(
      join(folder, tool.command),
      node,
      "from" in tool ? yield* entryOf(packages, tool.from, tool.command) : undefined,
      "args" in tool ? tool.args : [],
    );
});

/** The commands Matter places in `<home>/bin` and adds to the person's PATH. */
export const HOME_COMMANDS = ["matter", "matter-quark"] as const;

/** Only these commands join the person's PATH. Their private tools affect
 * the commands and their descendants, never the calling shell or Matter. */
export const writeHomeLaunchers = Effect.fn("writeHomeLaunchers")(function* (
  home: string,
  packages: string,
  node: string,
  tools: string,
) {
  const folder = join(home, "bin");
  yield* Effect.tryPromise({ try: () => mkdir(folder, { recursive: true }), catch: diskFailed });
  for (const command of HOME_COMMANDS)
    yield* writeLauncher(
      join(folder, command),
      node,
      yield* entryOf(packages, "@matter/sdk", command),
      [],
      tools,
    );
});

/** The shell and Windows batch scripts for a launcher. */
export function launcherScripts({
  node,
  entry,
  args,
  tools,
}: {
  node: string;
  entry: string | undefined;
  args: readonly string[];
  tools?: string;
}): { sh: string; cmd: string } {
  const shQuote = (value: string) => `'${portable(value).replaceAll("'", "'\\''")}'`;
  const program = [node, ...(entry ? [entry] : []), ...args];
  const sh = `#!/bin/sh\nPATH=${tools ? shQuote(tools) : '"$(cd "$(dirname "$0")" && pwd)"'}:"$PATH" ELECTRON_RUN_AS_NODE=1 exec ${program.map(shQuote).join(" ")} "$@"\n`;
  // A batch file reads `%` as a variable's start, and `%%` as `%`.
  const cmdValue = (value: string) => value.replaceAll("%", "%%");
  const cmdQuote = (value: string) => `"${cmdValue(value)}"`;
  const cmdPath = tools ? cmdValue(tools) : "%~dp0";
  const cmd = `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "PATH=${cmdPath};%PATH%"\r\nset ELECTRON_RUN_AS_NODE=1\r\n${program.map(cmdQuote).join(" ")} %*\r\n`;
  return { sh, cmd };
}

/** A command that runs `entry` on Matter's Node, or that Node alone, with
 * its own folder first on PATH, so what it starts finds Matter's Node as
 * `node`: a shell script, and on Windows a `.cmd` too, where PowerShell and
 * cmd run it. What it starts keeps the switch that makes Electron run as Node,
 * as a program that starts itself again (`fork`, `process.execPath`) needs. */
const writeLauncher = Effect.fn("writeLauncher")(function* (
  path: string,
  node: string,
  entry: string | undefined,
  args: readonly string[],
  tools?: string,
) {
  const { sh, cmd } = launcherScripts({ node, entry, args, tools });
  yield* Effect.tryPromise({
    try: () => writeFile(path, sh, { mode: 0o755 }),
    catch: diskFailed,
  });
  if (process.platform !== "win32") return;
  yield* Effect.tryPromise({
    try: () => writeFile(`${path}.cmd`, cmd),
    catch: diskFailed,
  });
});
