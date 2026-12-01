import { type ChildProcess, spawn } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import { endRecorded } from "../src/agent/process-tree.ts";
import type { Seen } from "../src/home/processes.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { pidOf } from "./pids.ts";

// What each look at an ID sees, in order, per ID: the last one stays. No
// look reaches the system, and no signal does either (`recorded`).
const looks = vi.hoisted(() => new Map<number, Seen[]>());
vi.mock("../src/home/processes.ts", async (original) => ({
  ...(await original<typeof import("../src/home/processes.ts")>()),
  seen: async (pid: number): Promise<Seen> => {
    const queue = looks.get(pid) ?? [];
    const now = queue.length > 1 ? queue.shift() : queue[0];
    if (!now) throw new Error(`No look scripted for ${pid}`);
    return now;
  },
}));
// Each wait looks once: what it sees then is its answer, with no deadline to wait out.
vi.mock("../src/process-exit.ts", async (original) => ({
  ...(await original<typeof import("../src/process-exit.ts")>()),
  waitForExit: async (subject: string, exited: (signal: AbortSignal) => Promise<boolean>) => {
    if (await exited(new AbortController().signal)) return;
    throw matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: `Couldn't verify ${subject} exited.`,
    });
  },
}));

const started: ChildProcess[] = [];
afterEach(() => {
  looks.clear();
  vi.restoreAllMocks();
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

/** An ID of this test's own, so even a signal let through could reach only its child. */
function ownId(): number {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  started.push(child);
  return pidOf(child);
}
const START = "boot:100";
const ours = { kind: "running", started: START } as const;
const another = { kind: "running", started: "boot:977" } as const;
const absent = { kind: "absent" } as const;
const unknown = { kind: "unknown" } as const;

/** Every signal is recorded and none is sent. */
function recorded() {
  const signals: unknown[][] = [];
  vi.spyOn(process, "kill").mockImplementation((target, signal) => {
    signals.push([target, signal]);
    return true;
  });
  return signals;
}
/** What says a group is gone, recorded: it answers at once. */
function groupsWaited() {
  const waited: number[] = [];
  return { waited, gone: async (pid: number) => void waited.push(pid) };
}

// Windows has no signals to send: a recorded process is ended outright there.
const unix = test.skipIf(process.platform === "win32");

unix(
  "an ID that couldn't be looked at first is never signalled in that end, though it reads as gone later, and the end isn't verified",
  async () => {
    const signals = recorded();
    const groups = groupsWaited();
    const a = ownId();
    const b = ownId();
    // A stranger has A's ID, unreadable; it exits in the grace, leaving its
    // group. B, ours, is asked, so there is a grace and a second pass.
    looks.set(a, [unknown, absent]);
    looks.set(b, [ours, ours, absent]);
    await expect(
      endRecorded(
        [
          { pid: a, started: START, group: true },
          { pid: b, started: START, group: false },
        ],
        0,
        groups.gone,
      ),
    ).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(signals).toEqual([
      [b, "SIGTERM"],
      [b, "SIGKILL"],
    ]);
    expect(groups.waited).toEqual([]);
  },
);

unix(
  "an ID another process had at the first look is ours no more: never signalled in that end, though it reads as gone later, and forgotten",
  async () => {
    const signals = recorded();
    const groups = groupsWaited();
    const a = ownId();
    const b = ownId();
    looks.set(a, [another, absent]);
    looks.set(b, [ours, ours, absent]);
    await endRecorded(
      [
        { pid: a, started: START, group: true },
        { pid: b, started: START, group: false },
      ],
      0,
      groups.gone,
    );
    expect(signals).toEqual([
      [b, "SIGTERM"],
      [b, "SIGKILL"],
    ]);
    expect(groups.waited).toEqual([]);
  },
);

unix(
  "a group that was ours at the first look is still ended once its leader has gone: what the leader left goes",
  async () => {
    const signals = recorded();
    const groups = groupsWaited();
    const a = ownId();
    looks.set(a, [ours, absent]);
    await endRecorded([{ pid: a, started: START, group: true }], 0, groups.gone);
    expect(signals).toEqual([
      [-a, "SIGTERM"],
      [-a, "SIGKILL"],
    ]);
    expect(groups.waited).toEqual([a]);
  },
);

unix(
  "a group that was ours is waited for whole when a later look at its leader fails: a failed look isn't a group gone",
  async () => {
    recorded();
    const groups = groupsWaited();
    const a = ownId();
    // Ours as it is asked and forced; then its leader's ID can't be looked at.
    looks.set(a, [ours, ours, unknown, absent]);
    await endRecorded([{ pid: a, started: START, group: true }], 0, groups.gone);
    expect(groups.waited).toEqual([a]);
  },
);

unix(
  "a process that couldn't be looked at first never reads as gone in that end: it isn't verified",
  async () => {
    const signals = recorded();
    const a = ownId();
    looks.set(a, [unknown, absent]);
    await expect(endRecorded([{ pid: a, started: START, group: false }], 0)).rejects.toMatchObject({
      code: "PROCESS_STOP_FAILED",
    });
    expect(signals).toEqual([]);
  },
);

unix(
  "a group whose leader no process is at the first look is never signalled in that end: only waited for",
  async () => {
    const signals = recorded();
    const groups = groupsWaited();
    const a = ownId();
    const b = ownId();
    // B, ours, is asked, so there is a grace and a second pass.
    looks.set(a, [absent]);
    looks.set(b, [ours, ours, absent]);
    await endRecorded(
      [
        { pid: a, started: START, group: true },
        { pid: b, started: START, group: false },
      ],
      0,
      groups.gone,
    );
    expect(signals).toEqual([
      [b, "SIGTERM"],
      [b, "SIGKILL"],
    ]);
    expect(groups.waited).toEqual([a]);
  },
);

unix(
  "a group whose leader no process is at the first look, and which doesn't empty, isn't verified",
  async () => {
    const signals = recorded();
    const a = ownId();
    looks.set(a, [absent]);
    await expect(
      endRecorded([{ pid: a, started: START, group: true }], 0, async () => {
        throw matterFailureOf({ code: "PROCESS_STOP_FAILED", message: "Its group still runs" });
      }),
    ).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(signals).toEqual([]);
  },
);
