// Shared subprocess runner and log summary helpers for scripts/ci/clone-quarks.ts
// and scripts/ci/quarks.ts.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { stripVTControlCharacters } from "node:util";

/** Runs a command, its output appended to `log`, in a process group of its
 * own; its exit code, or null when `deadline` (ms) stopped the whole group:
 * what the command started, a test's shells among them, goes with it. */
export const run = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; log: string; deadline?: number },
) =>
  new Promise<number | null>((done, failed) => {
    const out = createWriteStream(options.log, { flags: "a" });
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stopped = false;
    const deadline =
      options.deadline === undefined
        ? undefined
        : setTimeout(() => {
            stopped = true;
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          }, options.deadline);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on("error", failed);
    child.on("close", (code) => {
      clearTimeout(deadline);
      out.end();
      done(stopped ? null : code);
    });
  });

/** What marks a log's failure, the surest first: a failed test file or test,
 * a type error, a thrown error, then npm's own. A heuristic over free-form
 * output, for the summary alone: the log's tail is shown with it. A coded
 * failure (`PROVIDER_MISSING: …`) names a provider that failed before it. */
const FAILURE_MARKS = [
  /^\s*FAIL\s/,
  /error TS\d+/,
  /^\s*\w*Error: /,
  /npm (ERR!|error)/,
  /^[A-Z][A-Z_]+: /,
  /\s×\s/,
];

/** The first line of a log that says what failed, for a run's summary. */
export const firstFailure = (log: string) => {
  const lines = stripVTControlCharacters(log).split("\n");
  for (const mark of FAILURE_MARKS) {
    const line = lines.find((each) => mark.test(each));
    if (line) return line.trim();
  }
  return (
    lines
      .filter((line) => line.trim())
      .at(-1)
      ?.trim() ?? "no output"
  );
};

/** A failure as GitHub shows it: a line naming it, then its log's last lines, folded. */
export const reported = (title: string, log: string) => {
  const first = firstFailure(log);
  console.log(`::error title=${title}::${first}`);
  console.log(`::group::${title}: the log's last lines`);
  console.log(stripVTControlCharacters(log).trim().split("\n").slice(-80).join("\n"));
  console.log("::endgroup::");
};
