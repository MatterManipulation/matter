import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";
import { isRecorded, procProcess, type Seen, seen, startTime } from "../home/processes.ts";
import { endProcess } from "../job-objects.ts";
import { hasExited, procStatFields } from "../proc-stat.ts";
import { waitForExit } from "../process-exit.ts";
import { idTaken, waitForGroupExit } from "../process-group.ts";
import { matterFailure } from "../sdk/coded-error.ts";

/** Engine processes (`ids`, their PIDs) whose first look failed. */
class ExitUnidentified extends matterFailure<ExitUnidentified>()("PROCESS_STOP_FAILED", {
  fields: { ids: Schema.String },
  unsent: ["ids"],
  message: "Matter couldn't confirm that the agent stopped.",
  guidance: "Restart Matter before starting this quark again.",
  agentGuidance: ({ ids }) =>
    `Restart Matter before starting this quark again.\nCouldn't verify engine process ${ids} exited: what has its ID couldn't be looked at.`,
}) {}

// On Windows a group is a job: it holds every descendant, and only its owner
// ends it. A recorded process is ended alone and outright: Windows has no asking.
const windows = process.platform === "win32";
const hasProcChildren = process.platform === "linux" && existsSync("/proc/thread-self/children");

/** How long a process asked to stop has before it is forced. */
const GRACE_MS = 2_000;

const run = promisify(execFile);

/** A process as Matter records it: its ID and its start time, read by the
 * registry's one `startTime`, so an ID the system has given to another
 * process since is never signalled and crash cleanup matches what it recorded. */
export interface ProcessIdentity {
  pid: number;
  started: string;
}

/** Every process below `leader`, while it is still the process recorded: its
 * ID may name another process by now, whose children aren't Matter's. A
 * process that leaves its parent's group with `setsid` (an engine's tool
 * may) is still its parent's child, so this finds what a group kill
 * misses. */
export function descendantsOf(leader: ProcessIdentity): Promise<ProcessIdentity[]> {
  return below([leader]);
}

/** Every process below each of `roots` that is still the process recorded,
 * from one look at the process list: a root that ended found nothing.
 * On Linux, tracking walks `children` files; ending processes (`full`) keeps
 * the whole-`/proc` scan, since proc(5) warns `children` can omit surviving
 * siblings while others exit. */
async function below(roots: readonly ProcessIdentity[], full = false): Promise<ProcessIdentity[]> {
  if (windows) return [];
  const still = async (root: ProcessIdentity) => (await startTime(root.pid)) === root.started;
  const live: ProcessIdentity[] = [];
  for (const root of roots) if (await still(root)) live.push(root);
  if (live.length === 0) return [];
  const walk =
    process.platform === "linux"
      ? !full && hasProcChildren
        ? (pid: number) => walkFrom(pid, linuxChildren)
        : await linuxWalk()
      : (pid: number) => walkFrom(pid, pgrepChildren);
  const found = new Map<string, ProcessIdentity>();
  for (const root of live) {
    const under = await walk(root.pid);
    // And still after the walk, which takes a while: what it found is the root's.
    if (await still(root)) for (const each of under) found.set(`${each.pid}:${each.started}`, each);
  }
  return [...found.values()];
}

/** Walks down from `pid`, asking `childrenOf` for each process's direct children. */
async function walkFrom(
  pid: number,
  childrenOf: (parent: number) => Promise<ProcessIdentity[]>,
  visited = new Set([pid]),
): Promise<ProcessIdentity[]> {
  const found: ProcessIdentity[] = [];
  for (const child of await childrenOf(pid)) {
    if (visited.has(child.pid)) continue;
    visited.add(child.pid);
    found.push(child, ...(await walkFrom(child.pid, childrenOf, visited)));
  }
  return found;
}

/** On Linux, direct children of `pid` from `/proc/<pid>/task/<tid>/children`,
 * keeping those whose `stat` still names `pid` as their parent. */
async function linuxChildren(pid: number): Promise<ProcessIdentity[]> {
  const found: ProcessIdentity[] = [];
  const seen = new Set<number>();
  for (const tid of await readdir(`/proc/${pid}/task`).catch(() => [])) {
    const text = await readFile(`/proc/${pid}/task/${tid}/children`, "utf8").catch(() => "");
    for (const token of text.split(" ")) {
      const child = Number(token);
      if (!Number.isInteger(child) || child <= 0 || seen.has(child)) continue;
      seen.add(child);
      try {
        const { parent, started } = procProcess(await readFile(`/proc/${child}/stat`, "utf8"));
        if (parent === pid) found.push({ pid: child, started });
      } catch {
        // Ended meanwhile.
      }
    }
  }
  return found;
}

/** On Linux, from /proc: every process's parent, read once, then walked down
 * from whichever process is asked. */
export async function linuxWalk(): Promise<(pid: number) => Promise<ProcessIdentity[]>> {
  const children = new Map<number, ProcessIdentity[]>();
  for (const entry of await readdir("/proc")) {
    const child = Number(entry);
    // The other entries are the system's own, such as `self`.
    if (!Number.isInteger(child)) continue;
    try {
      const { parent, started } = procProcess(await readFile(`/proc/${entry}/stat`, "utf8"));
      children.set(parent, [...(children.get(parent) ?? []), { pid: child, started }]);
    } catch {
      // Ended meanwhile.
    }
  }
  const under = (parent: number): ProcessIdentity[] =>
    (children.get(parent) ?? []).flatMap((child) => [child, ...under(child.pid)]);
  return async (pid) => under(pid);
}

/** On a Mac, from `pgrep`: a process's direct children. */
async function pgrepChildren(pid: number): Promise<ProcessIdentity[]> {
  let children: number[];
  try {
    const { stdout } = await run("/usr/bin/pgrep", ["-P", String(pid)]);
    children = stdout.split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
  const found: ProcessIdentity[] = [];
  for (const child of children) {
    const started = await startTime(child);
    if (started) found.push({ pid: child, started });
  }
  return found;
}

/**
 * What an end may do with a recorded process, decided at its first look in
 * that end and never raised by a later one: what has the ID can change
 * between looks (an ID can be given to another process, which can exit
 * again leaving a group of its own), so a later look alone authorizes
 * nothing. Matter signals only what it has seen running as recorded in that
 * end.
 * - `ours`: the first look saw it running since the recorded start
 *   (`isRecorded`). It may be signalled. A group stays ours when a later look
 *   finds no process on the ID: its leader ended under this end, and a
 *   group's ID goes to no new process while a member lives.
 * - `leaderless`: a group whose ID no process had at the first look. It was
 *   never seen, so it is never signalled; it is waited for, and its end isn't
 *   verified while it doesn't empty.
 * - `gone`: another process has the ID, or a single process has none: never
 *   signalled, and nothing to wait for. A later look that sees so ends one
 *   that was ours or leaderless the same.
 * - `unknown`: the first look failed. Never signalled and never gone: the end
 *   fails `PROCESS_STOP_FAILED` for it at once.
 * A later look that fails leaves the standing as it was: nothing is sent on
 * that look, and only the wait says it is gone.
 */
type Standing = "ours" | "leaderless" | "gone" | "unknown";

/** A record's standing after a look that saw `now`: its first, or a later one. */
function standing(
  identity: ProcessIdentity,
  group: boolean,
  before: Standing | undefined,
  now: Seen,
): Standing {
  if (before === undefined) {
    if (now.kind === "unknown") return "unknown";
    if (isRecorded(identity, now)) return "ours";
    return group && now.kind === "absent" ? "leaderless" : "gone";
  }
  if (now.kind === "unknown" || before === "gone" || before === "unknown") return before;
  if (before === "ours" && isRecorded(identity, now)) return "ours";
  return group && now.kind === "absent" ? before : "gone";
}

/** One recorded process through one end, its standing kept from look to look. */
interface Ending {
  readonly identity: ProcessIdentity;
  readonly group: boolean;
  /** Undefined until its first look. */
  standing: Standing | undefined;
}
const ending = (identity: ProcessIdentity, group: boolean): Ending => ({
  identity,
  group,
  standing: undefined,
});
/** Looks at what has its ID now, and lowers its standing as that look says. */
async function look(each: Ending): Promise<Seen> {
  const now = await seen(each.identity.pid);
  each.standing = standing(each.identity, each.group, each.standing, now);
  return now;
}

/** Signals a process, or its group, while it stands as `ours` and this look
 * at its ID didn't fail. Says whether it was signalled: not one that has
 * ended, nor on Windows, which has no signals and ends it outright, through
 * a handle that checks it is still the one recorded (its job holds the rest). */
async function signal(each: Ending, how: NodeJS.Signals): Promise<boolean> {
  const { identity, group } = each;
  const now = await look(each);
  if (each.standing !== "ours" || now.kind === "unknown") return false;
  if (windows) {
    endProcess(identity.pid, identity.started);
    return false;
  }
  try {
    process.kill(group ? -identity.pid : identity.pid, how);
    return true;
  } catch {
    // Ended meanwhile.
    return false;
  }
}

/** What `recorded` processes still running started since they were last
 * looked at, which no record names: ended with them. A process whose parent
 * has ended is no longer anyone's to find. */
async function unrecorded(recorded: readonly ProcessIdentity[]): Promise<ProcessIdentity[]> {
  const named = (found: ProcessIdentity) =>
    recorded.some((record) => record.pid === found.pid && record.started === found.started);
  return (await below(recorded, true)).filter((found) => !named(found));
}

/** Waits until the process `each` records can no longer write: it is gone,
 * its ID names another, or it has ended and awaits its parent. One that
 * outlasts the wait fails `PROCESS_STOP_FAILED`: a sent signal isn't proof,
 * and a look at the ID that failed proves nothing, so it is never gone. */
function exited(each: Ending): Promise<void> {
  const { identity } = each;
  return waitForExit(`engine process ${identity.pid}`, async (abort) => {
    const now = await look(each);
    if (each.standing === "gone") return true;
    if (each.standing === "unknown" || now.kind === "unknown") return false;
    // Its leader, or the process itself, has gone; a group is `groupExited`'s.
    if (now.kind === "absent") return true;
    // Windows reads an ended process as absent, whoever still holds it: one
    // it sees running runs.
    if (windows) return false;
    if (process.platform === "linux") {
      try {
        return hasExited(
          procStatFields(
            await readFile(`/proc/${identity.pid}/stat`, { encoding: "utf8", signal: abort }),
          ).state,
          "linux",
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
        throw error;
      }
    }
    const { stdout } = await run("/bin/ps", ["-o", "stat=", "-p", String(identity.pid)], {
      signal: abort,
    });
    return hasExited(stdout.trim(), "darwin");
  });
}

/** Waits until a recorded group that stands as ours, or leaderless, has no
 * process left that can write. A group outlives its leader, so the leader's
 * exit alone proves nothing of its members; one whose leader this look
 * couldn't see is waited for all the same, as waiting signals nothing. */
async function groupExited(each: Ending, gone: GroupGone): Promise<void> {
  await look(each);
  if (each.standing === "ours" || each.standing === "leaderless") await gone(each.identity.pid);
}
/** The end of what was ours fails for each process whose first look failed:
 * known at once, so no deadline is waited out for it. */
function unidentifiedFailure(unknown: readonly Ending[]): ExitUnidentified | undefined {
  if (unknown.length === 0) return undefined;
  const ids = unknown.map((each) => each.identity.pid).join(", ");
  return new ExitUnidentified({ ids });
}
/** Answers once group `pid` has no process left that can write (`waitForGroupExit`). */
type GroupGone = (pid: number) => Promise<void>;

/** Ends processes as recorded, each alone or with its group, and what they
 * started since they were last looked at: asked first, then forced after
 * `graceMs`; on Windows, which has no asking, at once. Only what was still
 * running when asked waits the grace, so ending none is instant. Answers once
 * none of them can still write; one that can't be verified gone fails
 * `PROCESS_STOP_FAILED`, and its owner keeps its record. */
export async function endRecorded(
  records: readonly (ProcessIdentity & { group: boolean })[],
  graceMs = GRACE_MS,
  groupGone: GroupGone = waitForGroupExit,
): Promise<void> {
  // The records are ended even when the look fails; its failure is thrown once they are.
  const looked = await unrecorded(records).then(
    (found) => ({ found }),
    (error: unknown) => ({ found: [], error }),
  );
  const all = [
    ...records.map((record) => ending(record, record.group)),
    ...looked.found.map((found) => ending(found, false)),
  ];
  let asked = false;
  for (const each of all) if (await signal(each, "SIGTERM")) asked = true;
  // After the grace, every one still ours is forced, and one gone is let be.
  if (asked) {
    await new Promise((resolve) => setTimeout(resolve, graceMs));
    for (const each of all) await signal(each, "SIGKILL");
  }
  const unknown = all.filter((each) => each.standing === "unknown");
  for (const each of all) {
    if (each.standing === "unknown") continue;
    if (each.group && !windows) await groupExited(each, groupGone);
    await exited(each);
  }
  const unidentified = unidentifiedFailure(unknown);
  if (unidentified) throw unidentified;
  if ("error" in looked) throw looked.error;
}

/** Ends a group and every descendant known to belong to it, with what the
 * leader and those descendants started since they were last looked at:
 * asked first, then forced after `GRACE_MS`. Waits until the recorded
 * identities and every descendant found while ending them can no longer
 * write. On Windows it does nothing: whoever owns their job ends them all. */
export async function endTree(
  leader: ProcessIdentity,
  descendants: readonly ProcessIdentity[],
): Promise<void> {
  if (windows) return;
  const all = [
    ending(leader, true),
    ...[...descendants, ...(await unrecorded([leader, ...descendants]))].map((each) =>
      ending(each, false),
    ),
  ];
  // A connector command normally exits by itself. Only a group or process
  // actually asked to stop needs the grace period, as in endRecorded.
  let asked = false;
  for (const each of all) if (await signal(each, "SIGTERM")) asked = true;
  if (asked) {
    // Short-lived app servers normally exit at once. Keep the full grace
    // period for any surviving group member or recorded escapee.
    try {
      await waitForExit(
        "engine process tree",
        () => !idTaken(-leader.pid) && all.every(({ identity }) => !idTaken(identity.pid)),
        GRACE_MS,
      );
    } catch {
      // The grace expired. Force and verify the exit below as usual.
    }
  }
  for (const each of all) await signal(each, "SIGKILL");
  // The registry keeps every identity until it is gone or awaits reaping.
  const unknown = all.filter((each) => each.standing === "unknown");
  for (const each of all) if (each.standing !== "unknown") await exited(each);
  const unidentified = unidentifiedFailure(unknown);
  if (unidentified) throw unidentified;
}
