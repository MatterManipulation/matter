/** Linux stat fields counted after the command, which may contain parentheses. */
export function procStatFields(stat: string) {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return {
    state: fields[0],
    parent: Number(fields[1]),
    group: Number(fields[2]),
    session: Number(fields[3]),
    tick: fields[19] ?? "",
  };
}

/** The system a state was read on: each writes its letters differently.
 * Windows reads none: it compares a process's creation time instead
 * (`startTime`, `src/home/processes.ts`), and a Job Object ends a group whole. */
export type StateSystem = "linux" | "darwin";

/** Whether a process in `state`, as read on `system`, has exited; no state
 * at all is a process gone.
 * - Linux, `/proc/<pid>/stat`'s one letter (proc(5)): `Z` a zombie, `X` dead.
 * - macOS, `ps -o stat` (ps(1)): the first letter is the run state, where `Z`
 *   is a zombie and `?` one ps can't name; the letters after it are flags,
 *   where `E` is a process trying to exit and `X` one being traced, which
 *   runs. A killed process sits in `?E` or `?Es` for a moment. */
export const hasExited = (state: string | undefined, system: StateSystem) => {
  if (state === undefined) return true;
  if (system === "linux") return state.startsWith("Z") || state === "X";
  return state.startsWith("Z") || state.slice(1).includes("E");
};
