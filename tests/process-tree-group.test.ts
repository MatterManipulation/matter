import { execFileSync, spawn } from "node:child_process";
import { afterEach, expect, test } from "vitest";
import { endRecorded } from "../src/agent/process-tree.ts";
import { startTime } from "../src/home/processes.ts";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { pidIn, pidOf } from "./pids.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
/** Whether a process has ended: gone, or ended and not yet reaped. */
const ended = (pid: number) => {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })
      .trim()
      .startsWith("Z");
  } catch {
    // ps finds no such process.
    return true;
  }
};

// Windows has no process groups: a recorded process is ended alone there.
test.skipIf(process.platform === "win32")(
  "a recorded group whose leader has gone is never signalled, and its end fails while its members run",
  async () => {
    // A group of this test's own: its leader, and a member that ignores being asked to end.
    const leader = spawn(
      process.execPath,
      [
        "-e",
        `const member = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
         process.stdout.write(String(member.pid));
         setInterval(() => {}, 1000);`,
      ],
      { ...groupLeader, stdio: ["ignore", "pipe", "ignore"] },
    );
    const group = groupOf(leader);
    cleanups.push(() => group.kill());
    const member = await new Promise<number>((resolve) =>
      leader.stdout.once("data", (data: Buffer) => resolve(pidIn(data.toString()))),
    );
    const record = {
      pid: pidOf(leader),
      started: (await startTime(pidOf(leader))) ?? "",
      group: true,
    };
    // The leader ends first, as an engine that crashed has: its group lives on.
    const gone = new Promise((resolve) => leader.once("exit", resolve));
    leader.kill("SIGKILL");
    await gone;
    expect(ended(member)).toBe(false);
    // What says the group is gone is held here: the member still runs.
    const asked: number[] = [];
    await expect(
      endRecorded([record], 0, async (pid) => {
        asked.push(pid);
        throw matterFailureOf({ code: "PROCESS_STOP_FAILED", message: "Its group still runs" });
      }),
    ).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(asked).toEqual([record.pid]);
    // Its leader wasn't seen running, so nothing was sent.
    expect(ended(member)).toBe(false);
  },
);
