// Each Electron test file draws on an X display of its own. One display has
// one keyboard focus, so files that shared the suite's display took each
// other's focus (a focus check red in the suite and green alone). Where
// there is no display to draw on, the files skip as before.

import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { afterAll } from "vitest";
import { groupLeader, groupOf } from "../src/process-group.ts";

if (process.platform === "linux" && process.env.DISPLAY) {
  // -noreset: each case is a launch of its own, and Xvfb otherwise resets as
  // its last client leaves, dropping a launch that connects just then.
  // -displayfd: it takes a free display and writes its number on fd 3.
  const server = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", "1280x1024x24", "-noreset", "-nolisten", "tcp"],
    { ...groupLeader, stdio: ["ignore", "ignore", "pipe", "pipe"] },
  );
  const group = groupOf(server);
  afterAll(() => group.kill());
  let said = "";
  server.stderr?.on("data", (chunk) => {
    said += chunk;
  });
  const display = await new Promise<string>((resolve, reject) => {
    let number = "";
    (server.stdio[3] as Readable).on("data", (chunk) => {
      number += chunk;
      if (number.includes("\n")) resolve(number.trim());
    });
    server.once("exit", (code) =>
      reject(new Error(`Xvfb ended (${code}) before it named its display: ${said}`)),
    );
  });
  process.env.DISPLAY = `:${display}`;
}
