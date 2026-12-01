import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where Matter notes what went wrong in it that no window shows, such as a
 * crash of its window: the shell's lines and the server's. No quark ID
 * starts with `_`. */
export const matterLogFile = (home: string) => join(home, "logs", "_matter.log");

/** A line of Matter's own, with a stack or what a process printed indented under it. */
export const matterLine = (line: string, detail?: string) =>
  `${new Date().toISOString()} ${line}\n${detail ? `${detail.replace(/^/gm, "  ")}\n` : ""}`;

/** A line of Matter's own log, written at once: the shell's, as the process
 * may end before anything async runs. The server's next write rotates it. */
export function writeMatterLineSync(home: string, line: string, detail?: string): void {
  mkdirSync(dirname(matterLogFile(home)), { recursive: true, mode: 0o700 });
  appendFileSync(matterLogFile(home), matterLine(line, detail), { mode: 0o600 });
}
