import { execFileSync } from "node:child_process";

let translated: boolean | undefined;
/** Whether this process is x64 code Rosetta runs on Apple silicon, as macOS
 * says (sysctl.proc_translated): there koffi's calls into the system crash
 * (koffi 3), so Matter asks `ps` instead. Read once; never on other machines. */
export function underRosetta(): boolean {
  if (process.platform !== "darwin" || process.arch !== "x64") return false;
  translated ??=
    execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
      encoding: "utf8",
    }).trim() === "1";
  return translated;
}
