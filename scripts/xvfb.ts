// An X display of a run's own on Linux (Xvfb, no TCP), for windows no person sees.
import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { groupLeader, groupOf, type ProcessGroup } from "../src/process-group.ts";

/** Starts one with a screen of `size` ("1280x1024"). Its group is answered at
 * once, for the caller to end whether or not it ever names its `display`. */
export function startXvfb(size: string): { group: ProcessGroup; display: Promise<string> } {
  // -noreset: each case is a launch of its own, and Xvfb otherwise resets as
  // its last client leaves, dropping a launch that connects just then.
  // -displayfd: it takes a free display and writes its number on fd 3.
  const server = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", `${size}x24`, "-noreset", "-nolisten", "tcp"],
    { ...groupLeader, stdio: ["ignore", "ignore", "pipe", "pipe"] },
  );
  let said = "";
  server.stderr?.on("data", (chunk) => {
    said += chunk;
  });
  const display = new Promise<string>((named, failed) => {
    let number = "";
    (server.stdio[3] as Readable).on("data", (chunk) => {
      number += chunk;
      if (number.includes("\n")) named(`:${number.trim()}`);
    });
    server.once("error", failed);
    server.once("exit", (code) =>
      failed(new Error(`Xvfb ended (${code}) before it named its display: ${said}`)),
    );
  });
  return { group: groupOf(server), display };
}
