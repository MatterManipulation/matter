// Makes a group whose leader starts a member, prints the member's ID, and
// waits to be ended: what it holds goes with it.
import { spawn } from "node:child_process";
import { groupLeader, groupOf } from "../../src/process-group.ts";

// Detached on Windows, where Node ends the children it started when it exits;
// a browser a tool opened outlives it, as this member then does.
const member = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: process.platform === "win32" })`;
const leader = spawn(
  process.execPath,
  [
    "-e",
    `const member = ${member}; process.stdout.write(String(member.pid)); setInterval(() => {}, 1000);`,
  ],
  { ...groupLeader, stdio: ["ignore", "pipe", "ignore"] },
);
groupOf(leader);
leader.stdout.once("data", (data: Buffer) => process.stdout.write(data));
setInterval(() => {}, 1000);
