// Every process Matter starts leads a group of its own, which ends whole:
// what the process started in turn goes with it. On macOS and Linux a group is
// a process group; on Windows, a Job Object that also ends its processes when
// Matter lets go of it unreleased, so a Matter that dies takes its groups with it.
import { type ChildProcess, execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay, setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";
import type * as Koffi from "koffi";
import { createJob, type HeldProcess, holdProcess, type Job, WindowsError } from "./job-objects.ts";
import { hasExited, procStatFields } from "./proc-stat.ts";
import { waitForExit } from "./process-exit.ts";
import { underRosetta } from "./rosetta.ts";
import { matterFailure } from "./sdk/coded-error.ts";

/** Windows couldn't hold a process Matter started in a job of its own. */
class ProcessNotContained extends matterFailure<ProcessNotContained>()("PROCESS_NOT_CONTAINED", {
  fields: { reason: Schema.String },
  unsent: ["reason"],
  message: "Matter couldn't keep control of a program it started.",
  guidance:
    "Restart Matter. If it keeps happening, look for something that runs Matter's tools as administrator: Windows won't let Matter end those.",
  agentGuidance: ({ reason }) =>
    `Restart Matter. If it keeps happening, look for something that runs Matter's tools as administrator: Windows won't let Matter end those.\nMatter couldn't keep a process it started in a group of its own: ${reason}`,
}) {}

const windows = process.platform === "win32";

/** Spawn options that make a child lead a group of its own. On Windows,
 * where `detached` would open a console, the window is hidden instead and
 * `groupOf` makes the group. */
export const groupLeader: { detached?: true; windowsHide?: true } = windows
  ? { windowsHide: true }
  : { detached: true };

/** A process Matter started, and what it starts in turn. Its owner ends with
 * it one way, once: `kill` or `release`; after either, both are nothing. Its
 * leader exiting changes nothing: what it left runs on until one of them, as a
 * process group outlives its leader. */
export interface ProcessGroup {
  /** Ends every process in it and waits until none can still write. */
  kill(): Promise<void>;
  /** Leaves what runs in it running, for an owner done with it, as with a
   * command that has finished: a sign-in's browser opened from it lives on. On
   * Windows it still ends with the process that made the group, as Node puts
   * each child it starts in a job that ends with it, and the group's within. */
  release(): void;
}

/** The group a child just spawned with `groupLeader` leads. On Windows it is
 * put in a job of its own here; when Windows refuses, the child is ended and a
 * coded error thrown: Matter runs nothing it couldn't end. A child that didn't
 * start leads a group of nothing. */
export function groupOf(child: ChildProcess): ProcessGroup {
  const pid = child.pid;
  if (pid === undefined) return { kill: async () => {}, release() {} };
  return windows ? jobGroup(child, pid) : processGroup(child, pid);
}

function processGroup(child: ChildProcess, pid: number): ProcessGroup {
  let released = false;
  let ending: Promise<void> | undefined;
  return {
    kill() {
      if (released) return Promise.resolve();
      if (ending) return ending;
      ending = (async () => {
        // Once Node has reaped the leader, its ID is free for another process,
        // and no new process takes the ID of a group that still has a member:
        // one under it means the group is gone, and the signal would be another's.
        if ((child.exitCode !== null || child.signalCode !== null) && idTaken(pid)) return;
        let refused: unknown;
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          // macOS can refuse a signal to an already exited, unreaped group.
          // The process table below must still confirm that nothing runs.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") refused = error;
          else child.kill("SIGKILL");
        }
        await waitForGroupExit(pid, { refused, killing: true });
      })();
      // Owners that only send a kill still leave awaiters the same failure.
      void ending.catch(() => {});
      return ending;
    },
    release() {
      if (!ending) released = true;
    },
  };
}

/** A signal alone is not an exit: old writers must be gone before stores are
 * collected. `refused` is why the group's SIGKILL was refused, reported if it
 * lives on. `killing` sends SIGKILL again whenever a look still finds the
 * group: macOS lets a process forked as its group's signal lands live on, as
 * the watcher a command's gate forks would (`quark-host/owned-command.ts`). */
export async function waitForGroupExit(
  pid: number,
  { refused, killing = false }: { refused?: unknown; killing?: boolean } = {},
): Promise<void> {
  const run = promisify(execFile);
  await waitForExit(`process group ${pid}`, async (signal) => {
    // No process has the group at all: none to list, the usual end, once the
    // system has reaped the last of them, which takes it a moment.
    for (let wait = 1; wait <= 16; wait *= 2) {
      if (groupEmpty(pid)) return true;
      // Right after a look found it, as the first signal is: no new process
      // takes the ID of a group that still has a member.
      if (killing)
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          // Gone since the look; any other refusal counts once one lives on.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") refused ??= error;
        }
      await delay(wait, undefined, { signal });
    }
    const live =
      process.platform === "linux"
        ? await linuxGroupLive(pid, signal)
        : macGroupLive(
            (
              await run("/bin/ps", ["-A", "-o", "pgid=,stat="], {
                env: { LC_ALL: "C" },
                signal,
              })
            ).stdout,
            pid,
          );
    if (live && refused) throw refused;
    return !live;
  });
}

/** Whether a process has this ID: signal 0 asks the system and sends
 * nothing, and only "no such process" says none has. */
export function idTaken(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Whether no process, a zombie's included, is in group `pid`: the system
 * says at once, where listing them takes a `ps`. */
function groupEmpty(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Whether macOS's `ps -A -o pgid=,stat=` lists a process of group `pid`
 * that hasn't exited. Only macOS reads this: Linux reads `/proc`, and Windows
 * waits for no group, whose Job Object ends it whole. */
export function macGroupLive(listing: string, pid: number): boolean {
  return listing
    .trim()
    .split("\n")
    .some((line) => {
      const [group, state] = line.trim().split(/\s+/);
      return Number(group) === pid && !hasExited(state, "darwin");
    });
}

/** How many `stat` files `linuxStats` reads before other work has its turn. */
const STATS_A_TURN = 16;

/** Every process on this Linux computer, as its `stat` says it is. Each is read
 * synchronously: awaiting each takes over ten times as long, and closing a
 * terminal waits for them all. A disappearing stat belongs to a process that
 * exited mid-scan. */
async function* linuxStats(signal: AbortSignal, proc: string) {
  for (const [index, entry] of (await readdir(proc)).entries()) {
    if (index % STATS_A_TURN === 0) await nextTurn(undefined, { signal });
    if (!Number.isInteger(Number(entry))) continue;
    try {
      const stat = procStatFields(readFileSync(join(proc, entry, "stat"), "utf8"));
      yield { pid: Number(entry), ...stat };
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
}

/** Whether a process of group `pid` runs: a zombie has exited. */
export async function linuxGroupLive(
  pid: number,
  signal: AbortSignal,
  proc = "/proc",
): Promise<boolean> {
  for await (const { group, state } of linuxStats(signal, proc))
    if (group === pid && !hasExited(state, "linux")) return true;
  return false;
}

/** How a session is read and ended: the processes in it as listed, and the
 * signal to one, given only while it is in the session: `outside` when it
 * isn't (gone, or another process under a reused ID), `refused` when the
 * system won't let Matter end it. Matter's is the system's. */
export interface SessionAccess {
  members(id: number, signal: AbortSignal): Promise<number[]>;
  end(pid: number, id: number): "ended" | "outside" | "refused";
}
export const systemSessions: SessionAccess = {
  members: (id, signal) => sessionMembers(id, signal),
  end(pid, id) {
    // Checked at once before the signal: the contract says what that leaves.
    if (!inSessionNow(pid, id)) return "outside";
    try {
      process.kill(pid, "SIGKILL");
      return "ended";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM" ? "refused" : "outside";
    }
  },
};

/** Whether `pid` is in session `id` now, and hasn't exited. */
function inSessionNow(pid: number, id: number): boolean {
  if (process.platform !== "linux") return sessionCall()(pid) === id;
  try {
    const { session, state } = procStatFields(
      readFileSync(join("/proc", String(pid), "stat"), "utf8"),
    );
    return session === id && !hasExited(state, "linux");
  } catch {
    return false;
  }
}

/**
 * Ends every process in the session `id` leads, a PTY's program's, and waits
 * until none can still write: the program, what it started, and each job's
 * process group, which the program's group alone misses. A session is named
 * by its leader's ID, which no new process takes while any process is in it;
 * one that makes a session of its own, as a daemon does, has left it. One
 * that runs as another account (`sudo` in a terminal) refuses Matter's
 * signal; it hears its terminal hang up, as in any terminal, and isn't
 * waited for. Windows refuses before anything is listed: there a session holds
 * the whole desktop, or every service for a run over ssh, and a Job Object
 * holds what Matter starts.
 */
export async function endSession(
  id: number,
  access: SessionAccess = systemSessions,
): Promise<void> {
  if (windows) throw new Error(`Matter ends no session on Windows, so not session ${id}`);
  const refused = new Set<number>();
  await waitForExit(`session ${id}`, async (signal) => {
    const left = (await access.members(id, signal)).filter((pid) => !refused.has(pid));
    if (left.length === 0) return true;
    // One that forks as it is signalled leaves its child in the session, which the next list holds.
    for (const pid of left) if (access.end(pid, id) === "refused") refused.add(pid);
    return false;
  });
}

/** The processes in session `id` that haven't exited. */
async function sessionMembers(id: number, signal: AbortSignal): Promise<number[]> {
  const members: number[] = [];
  if (process.platform === "linux") {
    for await (const { pid, session, state } of linuxStats(signal, "/proc"))
      if (session === id && !hasExited(state, "linux")) members.push(pid);
    return members;
  }
  // macOS's ps prints no session, so the system is asked for each process's;
  // under Rosetta, where it can't be, ps's process group stands for it.
  const { stdout } = await promisify(execFile)("/bin/ps", ["-A", "-o", "pid=,stat=,pgid="], {
    env: { LC_ALL: "C" },
    signal,
  });
  const sessionOf = underRosetta() ? undefined : sessionCall();
  for (const line of stdout.trim().split("\n")) {
    const [pid, state, group] = line.trim().split(/\s+/);
    const session = sessionOf ? sessionOf(Number(pid)) : Number(group);
    if (!hasExited(state, "darwin") && session === id) members.push(Number(pid));
  }
  return members;
}

let getsid: ((pid: number) => number) | undefined;
/** `getsid(2)` from the system library, bound at first use: -1 for a process
 * gone. Under Rosetta, where koffi's calls into the system crash, the process
 * group `ps` says: a session's leader starts as its first group's, so its
 * session still ends with that group, though not a job its shell moved to
 * another group. */
function sessionCall() {
  if (getsid) return getsid;
  if (underRosetta()) {
    getsid = (pid) => {
      try {
        const group = execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], {
          encoding: "utf8",
          env: { LC_ALL: "C" },
        }).trim();
        return group ? Number(group) : -1;
      } catch {
        return -1;
      }
    };
    return getsid;
  }
  // By name, as job-objects.ts loads it: koffi is one of the kit's packages.
  const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
  const bound = koffi.load("/usr/lib/libSystem.B.dylib").func("int getsid(int pid)");
  getsid = (pid) => bound(pid) as number;
  return getsid;
}

/** From its assignment on, whatever the leader starts is in its job, and that
 * is the whole containment. Node starts the leader before it can be put in a
 * job, so what it starts in that first moment stays outside and outlives it. */
function jobGroup(child: ChildProcess, pid: number): ProcessGroup {
  let job: Job | undefined;
  let leader: HeldProcess | undefined;
  try {
    const held = holdProcess(pid);
    if (held instanceof WindowsError) throw held;
    // Node holds its handle until it has seen it exit, so it can't be gone.
    if (held === "gone") throw new Error(`Windows has no process ${pid}, though Node started it`);
    leader = held;
    job = createJob();
    leader.assign(job);
    return { kill: job.end, release: job.release };
  } catch (error) {
    child.kill();
    job?.end();
    throw new ProcessNotContained({
      reason: error instanceof Error ? error.message : String(error),
    });
  } finally {
    leader?.close();
  }
}
