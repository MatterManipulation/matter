import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { commandLine } from "../src/sdk/commands.ts";
import { tempFolder } from "./temp-folder.ts";

const windows = process.platform === "win32";
/** A command that prints the arguments it received: on Windows a .cmd
 * script, as npm and pnpm are, that hands them to Node; elsewhere Node. */
async function echo(): Promise<[string, string[]]> {
  const folder = await tempFolder("commands");
  const print = join(folder, "print.cjs");
  await writeFile(print, "console.log(JSON.stringify(process.argv.slice(2)));\n");
  if (!windows) return [process.execPath, [print]];
  const script = join(folder, "print args.cmd");
  await writeFile(script, `@"${process.execPath}" "${print}" %*\r\n`);
  return [script, []];
}

test("every argument reaches the command as it was given", async () => {
  const [command, first] = await echo();
  const given = [
    "plain",
    "C:\\Users\\A B\\",
    'say "hi"',
    'a "quoted\\" end',
    "a&b|c<d>e^f(g)",
    "x!y!",
    "",
  ];
  const [file, args, options] = commandLine(command, [...first, ...given]);
  const received = execFileSync(file, args, { ...options, encoding: "utf8" });
  expect(JSON.parse(received)).toEqual(given);
});

test.each([
  ["C:\\100%\\tool.cmd", [], "C:\\100%\\tool.cmd"],
  ["npm.cmd", ["pack", "C:\\100%\\out"], "C:\\100%\\out"],
] as const)(
  "a Windows percent refusal names the passed text for the agent",
  (command, args, offending) => {
    const original = process;
    let refused: unknown;
    try {
      vi.stubGlobal("process", { platform: "win32" });
      commandLine(command, args);
    } catch (error) {
      refused = error;
    } finally {
      vi.stubGlobal("process", original);
    }
    expect(refused).toMatchObject({
      code: "PATH_HAS_PERCENT",
      message: "Windows can't pass text containing % to this command.",
      guidance: "Ask your agent to check what was passed to the command.",
      agentGuidance: expect.stringContaining(offending),
    });
  },
);
