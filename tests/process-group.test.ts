import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import {
  endSession,
  groupLeader,
  groupOf,
  linuxGroupLive,
  macGroupLive,
  systemSessions,
} from "../src/process-group.ts";
import { GATE, GATE_SHELL } from "../src/quark-host/owned-command.ts";
import { isSignallable, pidIn, pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Signal 0 only asks whether the process exists. */
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
const end = (pid: number) => {
  if (!isSignallable(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* Ended by the test. */
  }
};

/** A leader that starts a member and prints its ID; then lives on, or exits
 * and leaves the member running. Its group is made as Matter makes one, right
 * after it starts, or once its member runs. */
async function leading({ exits = false, contained = "at once" as "at once" | "late" } = {}) {
  // Detached on Windows, where Node ends the children it started when it
  // exits; a browser a tool opened outlives it, as this member then does.
  const member = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: process.platform === "win32" })`;
  const leader = spawn(
    process.execPath,
    [
      "-e",
      `const member = ${member};
       process.stdout.write(String(member.pid), () => ${exits ? "process.exit()" : "setInterval(() => {}, 1000)"});`,
    ],
    { ...groupLeader, stdio: ["ignore", "pipe", "ignore"] },
  );
  const early = contained === "at once" ? groupOf(leader) : undefined;
  const pid = await new Promise<number>((resolve) =>
    leader.stdout.once("data", (data: Buffer) => resolve(pidIn(data.toString()))),
  );
  cleanups.push(() => {
    end(pid);
    if (leader.pid) end(leader.pid);
  });
  return { leader, member: pid, group: early ?? groupOf(leader) };
}

test("a group ends whole, and another group lives on", async () => {
  const one = await leading();
  const other = await leading();
  one.group.kill();
  one.group.kill();
  await expect.poll(() => alive(one.member)).toBe(false);
  await expect.poll(() => alive(pidOf(one.leader))).toBe(false);
  expect(alive(other.member)).toBe(true);
});

// On Windows what a leader starts before its job is made stays outside it (`jobGroup`).
test.skipIf(process.platform === "win32")(
  "what a leader started before it was in its group ends with the group",
  async () => {
    const started = await leading({ contained: "late" });
    started.group.kill();
    await expect.poll(() => alive(started.member)).toBe(false);
  },
);

test("what a leader left running when it exited ends with its group", async () => {
  const left = await leading({ exits: true });
  await new Promise((resolve) => left.leader.once("exit", resolve));
  left.group.kill();
  await expect.poll(() => alive(left.member)).toBe(false);
});

test.skipIf(process.platform === "win32")(
  "a group whose leader has exited and been reaped is never signalled once another process has its ID",
  async () => {
    const leader = spawn(process.execPath, ["-e", ""], { ...groupLeader, stdio: "ignore" });
    const pid = pidOf(leader);
    const group = groupOf(leader);
    await new Promise((resolve) => leader.once("exit", resolve));
    // A recorder stands in for the system: the ID is another process's now, as
    // after reuse, so the group is gone. No signal reaches the system.
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (target === pid && signal === 0) return true;
      signals.push([target, signal]);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    try {
      await group.kill();
      expect(signals).toEqual([]);
    } finally {
      kill.mockRestore();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a group whose leader has exited, with no process under its ID, is still ended: what it left goes",
  async () => {
    const leader = spawn(process.execPath, ["-e", ""], { ...groupLeader, stdio: "ignore" });
    const pid = pidOf(leader);
    const group = groupOf(leader);
    await new Promise((resolve) => leader.once("exit", resolve));
    // The recorder answers as the system would for a group that ends at the signal.
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (signal !== 0) signals.push([target, signal]);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    try {
      await group.kill();
      expect(signals).toEqual([[-pid, "SIGKILL"]]);
    } finally {
      kill.mockRestore();
    }
  },
);

test("a released group runs on, and killing it after ends nothing", async () => {
  const done = await leading({ exits: true });
  await new Promise((resolve) => done.leader.once("exit", resolve));
  done.group.release();
  done.group.kill();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(alive(done.member)).toBe(true);
});

test.runIf(process.platform === "win32")(
  "on Windows a process that dies takes the groups it made with it",
  async () => {
    // An owner that makes a group, says its member's ID, and is then ended outright.
    const script = join(import.meta.dirname, "fixtures", "group-owner.ts");
    const owner = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
    const member = await new Promise<number>((resolve) =>
      owner.stdout.once("data", (data: Buffer) => resolve(pidIn(data.toString()))),
    );
    cleanups.push(() => end(member));
    expect(alive(member)).toBe(true);
    owner.kill("SIGKILL");
    await expect.poll(() => alive(member)).toBe(false);
  },
);

test("awaiting a group's end waits for its leader and members to exit", async () => {
  const started = await leading();
  await started.group.kill();
  expect(alive(pidOf(started.leader))).toBe(false);
  expect(alive(started.member)).toBe(false);
});

test.skipIf(process.platform === "win32")(
  "a group killed while its gate forks the watcher ends whole, the watcher too",
  async () => {
    const gates = Array.from({ length: 100 }, () => {
      const gate = spawn(GATE_SHELL, ["-c", GATE, "matter-command", "/bin/sleep", "5"], {
        ...groupLeader,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      });
      const control = gate.stdio[3] as Writable;
      // A group killed with its "go" unread resets the pipe on Linux, as the command's own is.
      control.on("error", () => {});
      // A watcher left alive ends its group once its pipe closes.
      cleanups.push(() => control.destroy());
      return {
        pid: pidOf(gate),
        group: groupOf(gate),
        control,
        spawned: new Promise((resolve) => gate.once("spawn", resolve)),
        exited: new Promise((resolve) => gate.once("exit", resolve)),
      };
    });
    await Promise.all(gates.map((gate) => gate.spawned));
    // Time for each gate's shell to start and wait on its pipe: a gate let go
    // while still starting forks only after the kill, and shows nothing.
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Each killed within a quarter of a millisecond of its go, as it forks the
    // watcher: macOS lets a process forked as its group's SIGKILL lands live
    // on, and one signal alone left the watcher in over half of these.
    const killed = gates.map(({ group, control }, index) => {
      control.write("go\n");
      const until = process.hrtime.bigint() + BigInt(index % 50) * 5_000n;
      while (process.hrtime.bigint() < until);
      return group.kill();
    });
    await Promise.all(killed);
    await Promise.all(gates.map((gate) => gate.exited));
    // Their leaders reaped, no process at all is left in any of their groups.
    const left = gates.filter(({ pid }) => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    expect(left.map(({ pid }) => pid)).toEqual([]);
  },
);

test("Linux group exit ignores zombies and vanished processes, but waits for a native writer", async () => {
  const proc = await tempFolder("proc-group");
  const stat = async (pid: number, state: string, group: number) => {
    await mkdir(join(proc, String(pid)), { recursive: true });
    await writeFile(
      join(proc, String(pid), "stat"),
      `${pid} (writer (native)) ${state} 1 ${group} 0`,
    );
  };
  const signal = new AbortController().signal;
  await mkdir(join(proc, "self"));
  await mkdir(join(proc, "12")); // Exited between listing and reading stat.
  await stat(13, "Z", 10);
  await stat(14, "S", 99);
  expect(await linuxGroupLive(10, signal, proc)).toBe(false);
  await stat(15, "D", 10); // Uninterruptible I/O can still write after SIGKILL.
  expect(await linuxGroupLive(10, signal, proc)).toBe(true);
  await stat(15, "X", 10);
  expect(await linuxGroupLive(10, signal, proc)).toBe(false);
  await mkdir(join(proc, "16", "stat"), { recursive: true });
  await expect(linuxGroupLive(10, signal, proc)).rejects.toThrow();
});

test("macOS group exit reads ps's listing: a member exiting or a zombie has gone, a traced or waiting one hasn't", () => {
  // `ps -A -o pgid=,stat=` as macOS prints it: group, then state.
  const listing = (...lines: string[]) => lines.map((line) => `  ${line}`).join("\n");
  const others = ["99 S", "1 Ss", "  412 R+"];
  expect(macGroupLive(listing(...others, "10 ?Es", "10 ?E", "10 Z"), 10)).toBe(false);
  expect(macGroupLive(listing(...others), 10)).toBe(false);
  for (const state of ["Us", "U", "S", "R", "SX"]) {
    expect(macGroupLive(listing(...others, "10 ?Es", `10 ${state}`), 10)).toBe(true);
  }
});

test.runIf(process.platform === "win32")(
  "on Windows ending a session is refused before any process is listed or ended",
  async () => {
    const asked: string[] = [];
    await expect(
      endSession(0, {
        members: async () => {
          asked.push("members");
          return [];
        },
        end: () => {
          asked.push("end");
          return "outside";
        },
      }),
    ).rejects.toThrow("session 0");
    expect(asked).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "ending a session signals only processes in it at that moment, never one a stale list names",
  async () => {
    // Another process, as a reused ID would name: listed, but in no session of ours.
    const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    const pid = pidOf(stranger);
    cleanups.push(() => end(pid));
    let listed = false;
    const signalled: number[] = [];
    await endSession(999_999, {
      members: async () => {
        if (listed) return [];
        listed = true;
        return [pid];
      },
      end: (member, id) => {
        const outcome = systemSessions.end(member, id);
        if (outcome === "ended") signalled.push(member);
        return outcome;
      },
    });
    expect(signalled).toEqual([]);
    expect(alive(pid)).toBe(true);
  },
);

test.runIf(process.platform === "linux")(
  "a look for a session lists every process in it, and none that left it or exited",
  async () => {
    const folder = await tempFolder("session-members");
    // `stat` prints a name as it is: this one reads as fields of another session.
    const odd = join(folder, "a) S 1 1 1 (b");
    await symlink("/bin/sh", odd);
    // The leader starts, in its session: one of an odd name, a job in a group of
    // its own, and one nothing reaps once it exits; and one that leaves it.
    const leader = spawn(
      "/bin/bash",
      [
        "-c",
        `exec 3<&0
         "$1" -c 'echo odd $$; read -r _' <&3 &
         set -m; sleep 1000 & echo job $!; set +m
         (sleep 0 & echo zombie $!; echo keeper $BASHPID; exec sleep 1000) &
         setsid /bin/sh -c 'echo gone $$; exec sleep 1000' &
         wait`,
        "bash",
        odd,
      ],
      { ...groupLeader, stdio: ["pipe", "pipe", "ignore"] },
    );
    const id = pidOf(leader);
    cleanups.push(() => end(id));
    const pids = new Map<string, number>();
    let printed = "";
    for await (const data of leader.stdout) {
      printed += data;
      for (const [, name, pid] of printed.matchAll(/^(\w+) (\d+)$/gm))
        pids.set(name as string, pidIn(pid as string));
      if (pids.size === 5) break;
    }
    for (const pid of pids.values()) cleanups.push(() => end(pid));
    const pid = (name: string) => pidOf({ pid: pids.get(name) });
    const stat = (name: string) => readFile(`/proc/${pid(name)}/stat`, "utf8");
    await vi.waitFor(async () => {
      expect(await stat("zombie")).toContain(") Z ");
      expect(await stat("odd")).toContain("(a) S 1 1 1 (b)");
    });

    const members = await systemSessions.members(id, new AbortController().signal);
    expect(members).toEqual(expect.arrayContaining([id, pid("odd"), pid("job")]));
    expect(members).not.toContain(pid("zombie"));
    expect(members).not.toContain(pid("gone"));

    const exited = once(leader, "exit");
    await endSession(id);
    await exited;
    // Ended, each still has its ID until the system reaps it.
    await vi.waitFor(() => expect([pid("odd"), pid("job")].filter(alive)).toEqual([]));
    expect(alive(pid("gone"))).toBe(true);
  },
);
