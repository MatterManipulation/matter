import { type ChildProcess, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { endRecorded } from "../src/agent/process-tree.ts";
import { leftover, processRecords, startTime } from "../src/home/processes.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const verifying = vi.hoisted(() => ({
  failure: undefined as Error | undefined,
  /** Each wait looks once: what it sees then is its answer, with no deadline to wait out. */
  once: false,
}));
vi.mock("../src/process-exit.ts", async (actual) => {
  const real = await actual<typeof import("../src/process-exit.ts")>();
  return {
    ...real,
    waitForExit: async (...args: Parameters<typeof real.waitForExit>) => {
      if (verifying.failure) throw verifying.failure;
      if (verifying.once) {
        const [subject, exited] = args;
        if (await exited(new AbortController().signal)) return;
        throw matterFailureOf({
          code: "PROCESS_STOP_FAILED",
          message: `Couldn't verify ${subject} exited.`,
        });
      }
      return real.waitForExit(...args);
    },
  };
});

/** The process whose `/proc` entry can't be read, as another account's is. */
const unreadable = vi.hoisted(() => ({ pid: undefined as number | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (async (path: unknown, ...rest: unknown[]) => {
      if (unreadable.pid !== undefined && path === `/proc/${unreadable.pid}/stat`)
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return (actual.readFile as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readFile,
  };
});

const started: ChildProcess[] = [];
afterEach(() => {
  verifying.failure = undefined;
  verifying.once = false;
  unreadable.pid = undefined;
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

test.skipIf(process.platform === "win32")(
  "a leftover that can't be verified gone doesn't stop Matter: it is answered, and stays recorded for the next start",
  async () => {
    const home = await tempFolder("reap");
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    started.push(child);
    const pid = pidOf(child);
    await vi.waitFor(async () => expect(await startTime(pid)).toBeDefined());
    const record = { pid, started: await startTime(pid), ends: "process" };
    const file = join(home, "processes.json");
    await writeFile(file, JSON.stringify([record]));
    const records = processRecords(home);
    verifying.failure = new Error("Still there");
    await expect(records.reap()).resolves.toEqual([verifying.failure]);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject([{ pid }]);
    // It isn't tried again until Matter next starts.
    verifying.failure = undefined;
    await expect(records.reap()).resolves.toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject([{ pid }]);
    await expect(processRecords(home).reap()).resolves.toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  },
);

const recorded = (ends: "process" | "group" | "session") => ({ started: "boot:100", ends });

test.each(["process", "group", "session"] as const)(
  "a recorded %s whose ID can't be looked at is kept, never ended: a failed look isn't a process gone",
  (ends) => {
    expect(leftover(recorded(ends), { kind: "unknown" })).toBe("keep");
  },
);

test("a record is ended only as itself, by its start: a group or session whose leader is gone is left", () => {
  const same = { kind: "running", started: "boot:100" } as const;
  const other = { kind: "running", started: "boot:977" } as const;
  for (const ends of ["process", "group", "session"] as const) {
    expect(leftover(recorded(ends), same)).toBe("end");
    // Another process has the ID now, or none has: it is nobody's to end.
    expect(leftover(recorded(ends), other)).toBe("forget");
    expect(leftover(recorded(ends), { kind: "absent" })).toBe("forget");
  }
});

test.skipIf(process.platform !== "linux")(
  "reaping sends no signal to a recorded group whose leader's start can't be read, and keeps its record",
  async () => {
    const home = await tempFolder("reap");
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    started.push(child);
    const pid = pidOf(child);
    await vi.waitFor(async () => expect(await startTime(pid)).toBeDefined());
    // The ID may have belonged to a different process when it was recorded.
    const record = { pid, started: "an-earlier-start", ends: "group" };
    const file = join(home, "processes.json");
    await writeFile(file, JSON.stringify([record]));
    const records = processRecords(home);
    // Every signal is recorded and none is sent: only the question whether a
    // process has the ID (signal 0, which sends nothing) reaches the system.
    const ask = process.kill.bind(process);
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (signal === 0) return ask(target, 0);
      signals.push([target, signal]);
      return true;
    });
    unreadable.pid = pid;
    try {
      expect(await records.reap()).toHaveLength(1);
      expect(signals).toEqual([]);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual([record]);
    } finally {
      kill.mockRestore();
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "a process an agent ran that Matter can't identify is never signalled and never reads as gone: its end isn't verified",
  async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    started.push(child);
    const pid = pidOf(child);
    await vi.waitFor(async () => expect(await startTime(pid)).toBeDefined());
    const record = { pid, started: (await startTime(pid)) ?? "", group: true };
    // Every signal is recorded and none is sent: only the question whether a
    // process has the ID (signal 0, which sends nothing) reaches the system.
    const ask = process.kill.bind(process);
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (signal === 0) return ask(target, 0);
      signals.push([target, signal]);
      return true;
    });
    unreadable.pid = pid;
    verifying.once = true;
    try {
      await expect(endRecorded([record], 0)).rejects.toMatchObject({
        code: "PROCESS_STOP_FAILED",
      });
      expect(signals).toEqual([]);
    } finally {
      kill.mockRestore();
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "at start, a group whose leader is gone is never signalled on its ID alone: its record is forgotten",
  async () => {
    const home = await tempFolder("reap");
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    started.push(child);
    const pid = pidOf(child);
    // With no leader, this ID could belong to another program's group.
    const record = { pid, started: "an-earlier-start", ends: "group" };
    const file = join(home, "processes.json");
    await writeFile(file, JSON.stringify([record]));
    // Every signal is recorded and none is sent; the system says no process has the ID.
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, "kill").mockImplementation((target, signal) => {
      if (signal !== 0) signals.push([target, signal]);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    unreadable.pid = pid;
    try {
      expect(await processRecords(home).reap()).toEqual([]);
      expect(signals).toEqual([]);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
    } finally {
      kill.mockRestore();
    }
  },
);
