import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WindowsIdentity } from "../src/job-objects.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { tempFolder } from "./temp-folder.ts";

// Windows' end of what Matter recorded, run here as Windows runs it: the
// platform reads as Windows before Matter's modules load, the native read of
// an ID answers what each test scripts, and every end and signal is recorded,
// never sent. Linux can't open a Windows handle, so `processIdentity` and
// `endProcess` themselves are proven only on Windows.
vi.hoisted(() => Object.defineProperty(process, "platform", { value: "win32" }));

/** What each look at an ID answers, in order, per ID: the last one stays. */
const looks = vi.hoisted(() => new Map<number, WindowsIdentity[]>());
/** What each end of an ID answers, and every end asked. */
const ends = vi.hoisted(() => ({
  answers: new Map<number, "ended" | "gone" | "unknown">(),
  asked: [] as [number, string][],
}));
vi.mock("../src/job-objects.ts", async (original) => ({
  ...(await original<typeof import("../src/job-objects.ts")>()),
  processIdentity: (pid: number): WindowsIdentity => {
    const queue = looks.get(pid) ?? [];
    const now = queue.length > 1 ? queue.shift() : queue[0];
    if (!now) throw new Error(`No look scripted for ${pid}`);
    return now;
  },
  endProcess: (pid: number, created: string) => {
    ends.asked.push([pid, created]);
    return ends.answers.get(pid) ?? "ended";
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

const { endRecorded } = await import("../src/agent/process-tree.ts");
const { processRecords } = await import("../src/home/processes.ts");
const { identityOf } = await import("../src/job-objects.ts");

/** No signal leaves the test: Windows sends none, and a stray would show here. */
const signals: unknown[][] = [];
vi.spyOn(process, "kill").mockImplementation((target, signal) => {
  signals.push([target, signal]);
  return true;
});

afterEach(() => {
  looks.clear();
  ends.answers.clear();
  ends.asked.length = 0;
  signals.length = 0;
});

// IDs no process of this machine's is ever sent anything for: nothing is.
const PID = 4242;
const CREATED = "133445566778899000";
const ours = { kind: "running", created: CREATED } as const;
const another = { kind: "running", created: "133445566000000000" } as const;
const absent = { kind: "absent" } as const;
const unknown = { kind: "unknown" } as const;
const record = { pid: PID, started: CREATED, group: false };

describe("Windows ending what an agent ran", () => {
  test("one seen running as recorded is ended through its handle, and verified once it is absent", async () => {
    looks.set(PID, [ours, absent]);
    await endRecorded([record], 0);
    expect(ends.asked).toEqual([[PID, CREATED]]);
    expect(signals).toEqual([]);
  });

  test("one Windows won't let Matter look at is never ended and never taken for gone", async () => {
    looks.set(PID, [unknown]);
    await expect(endRecorded([record], 0)).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(ends.asked).toEqual([]);
  });

  test("one ended, then hidden from Matter's look, isn't verified gone", async () => {
    looks.set(PID, [ours, unknown]);
    await expect(endRecorded([record], 0)).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(ends.asked).toEqual([[PID, CREATED]]);
  });

  test("one still running after it was ended isn't verified gone", async () => {
    looks.set(PID, [ours, ours]);
    await expect(endRecorded([record], 0)).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
  });

  test.each([
    ["another process has its ID", another],
    ["no process has its ID", absent],
  ])("one whose %s is never ended, and is gone", async (_, now) => {
    looks.set(PID, [now]);
    await endRecorded([record], 0);
    expect(ends.asked).toEqual([]);
  });
});

describe("Windows reaping what a Matter that died left", () => {
  /** A home whose ledger holds `records`, as format 2 writes them. */
  async function ledger(records: { pid: number; started: string; ends: string }[]) {
    const home = join(await tempFolder("windows-reap"), "home");
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "processes.json"), `${JSON.stringify(records)}\n`);
    return home;
  }
  const kept = async (home: string) =>
    JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as unknown[];

  test("one Windows won't let Matter look at is kept, said, and never ended", async () => {
    const home = await ledger([{ pid: PID, started: CREATED, ends: "process" }]);
    looks.set(PID, [unknown]);
    const failures = await processRecords(home).reap();
    expect(failures).toHaveLength(1);
    expect(ends.asked).toEqual([]);
    expect(await kept(home)).toEqual([{ pid: PID, started: CREATED, ends: "process" }]);
  });

  test("one Windows won't let Matter end is kept and said", async () => {
    const home = await ledger([{ pid: PID, started: CREATED, ends: "group" }]);
    looks.set(PID, [ours, ours]);
    ends.answers.set(PID, "unknown");
    const failures = await processRecords(home).reap();
    expect(failures).toHaveLength(1);
    expect(await kept(home)).toEqual([{ pid: PID, started: CREATED, ends: "group" }]);
  });

  test("one seen running as recorded is ended, and its record goes once it is absent", async () => {
    const home = await ledger([{ pid: PID, started: CREATED, ends: "group" }]);
    looks.set(PID, [ours, absent]);
    expect(await processRecords(home).reap()).toEqual([]);
    expect(ends.asked).toEqual([[PID, CREATED]]);
    expect(await kept(home)).toEqual([]);
    expect(signals).toEqual([]);
  });

  test.each([
    ["another process has its ID", another],
    ["no process has its ID", absent],
  ])("one whose %s is forgotten, never ended", async (_, now) => {
    const home = await ledger([{ pid: PID, started: CREATED, ends: "process" }]);
    looks.set(PID, [now]);
    expect(await processRecords(home).reap()).toEqual([]);
    expect(ends.asked).toEqual([]);
    expect(await kept(home)).toEqual([]);
  });
});

describe("Windows' answer to a look", () => {
  // ERROR_INVALID_PARAMETER is "no such process"; ERROR_ACCESS_DENIED (5),
  // what a process with rights above Matter's answers, is a refusal.
  test.each([
    ["no such process", { opened: false, error: 87 }, absent],
    ["a refused handle", { opened: false, error: 5 }, unknown],
    ["a process that has ended, still held", { opened: true, ended: true }, absent],
    ["a creation time Windows didn't give", { opened: true }, unknown],
    ["a running process", { opened: true, created: 133445566778899000n }, ours],
  ])("%s", (_, answer, found) => {
    expect(identityOf(answer)).toEqual(found);
  });
});
