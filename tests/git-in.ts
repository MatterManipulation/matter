import { execFileSync } from "node:child_process";

/** Git in `folder`, committing as a test's own author whatever the person's
 * settings: what it prints, without the last line's end. */
export const gitIn = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
