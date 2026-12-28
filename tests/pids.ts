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

/** Whether a process with `pid` is there, asked of the system itself, apart
 * from what Matter's own code answers. */
export function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
