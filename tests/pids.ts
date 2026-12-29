import { readFileSync } from "node:fs";

/** The ID of a process a test started or found, or a failure when there is
 * none: a stand-in 0 would make `process.kill(0)` signal the test runner's
 * whole process group, and -1 every process the person owns. */
export function pidOf(process: { readonly pid?: number } | undefined): number {
  const pid = process?.pid;
  if (pid === undefined || !isSignallable(pid)) throw new Error(`No process to signal: ${pid}`);
  return pid;
}

/** Whether `pid` names one process a test may signal: not 0, a group, or 1, init. */
export const isSignallable = (pid: number): boolean => Number.isInteger(pid) && pid > 1;

/** The ID a process printed or wrote, as `pidOf`: empty output, which
 * `Number` reads as 0, is a failure. */
export const pidIn = (text: string): number => pidOf({ pid: Number(text.trim()) });

/** Whether the system still knows `pid`: signal 0 only asks, and sends nothing.
 * The tests' own, so what they hold about an end isn't judged by the code that made it. */
export function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Whether `pid` still runs: `alive`, and on Linux not one that has ended and
 * only waits for its parent to reap it. */
export function running(pid: number): boolean {
  if (process.platform === "linux") {
    try {
      if (readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.startsWith("Z "))
        return false;
    } catch {
      return false;
    }
  }
  return alive(pid);
}

/** Ends a process a test left, if it still runs. */
export function end(pid: number): void {
  if (!isSignallable(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* Ended by the test. */
  }
}
