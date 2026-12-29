import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Koffi from "koffi";
import { creationTime, endProcess, processIdentity } from "../job-objects.ts";
import { procStatFields } from "../proc-stat.ts";
import { waitForExit } from "../process-exit.ts";
import { endSession, idTaken, waitForGroupExit } from "../process-group.ts";
import { underRosetta } from "../rosetta.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { writeWholeSync } from "../sdk/files.ts";
import { fileFailure, HomeFileUnreadable, STRICT } from "./file.ts";
import { Home } from "./home.ts";

const run = promisify(execFile);

/** What ending a recorded process ends: that process alone, its whole
 * process group, or every process in the session it leads, as a PTY's
 * program does (`endSession`), which only macOS and Linux record. */
const PROCESS_ENDS = ["process", "group", "session"] as const;
export type Ends = (typeof PROCESS_ENDS)[number];

/** A process Matter started, as its record names it: its ID and its start
 * time together, since an ID alone may name another process by the next
 * start, and what ending it ends. */
type ProcessRecord = { pid: number; started: string; ends: Ends };

/** `<home>/processes.json` in today's format. `kill(-1)` would signal every
 * process the person owns, so no record names it. */
const recordsSchema = Schema.Array(
  Schema.Struct({
    pid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
    started: Schema.String.check(Schema.isMinLength(1)),
    ends: Schema.Literals(PROCESS_ENDS),
  }),
);
const readRecords = Schema.decodeUnknownSync(recordsSchema);
const recordsText = (records: readonly ProcessRecord[]) =>
  `${JSON.stringify(Schema.encodeSync(recordsSchema)(records, STRICT))}\n`;
/** The records `text` holds. Text that isn't JSON is what a power cut left of
 * a write the disk never had whole (empty, cut short or zeros), and a crash of
 * Matter alone never does: every process it named ended with the power, so it
 * is read as none. JSON of another format is refused. */
const recordsIn = (text: string): readonly ProcessRecord[] => {
  let found: unknown;
  try {
    found = JSON.parse(text);
  } catch {
    return [];
  }
  return readRecords(found, STRICT);
};
/** The record of Matter's processes couldn't be written. */
class ProcessRecordsUnsaved extends matterFailure<ProcessRecordsUnsaved>()(
  "HOME_FILE_WRITE_FAILED",
  {
    fields: { file: Schema.String, reason: Schema.String },
    unsent: ["reason"],
    message: "Matter couldn't save which programs it started.",
    guidance: "Check disk space and write access, then restart Matter.",
    agentGuidance: ({ file, reason }) =>
      `Check disk space and write access, then restart Matter.\n${file} couldn't be saved: ${reason}`,
  },
) {}

// On a Mac, `ps` says when a process started. It prints the time in local
// time; in UTC a change of time zone between two runs of Matter doesn't change it.
const ps = (pid: number) => ["/bin/ps", ["-o", "lstart=", "-p", String(pid)]] as const;
const psOptions = { encoding: "utf8", env: { TZ: "UTC", LC_ALL: "C" } } as const;

const linux = process.platform === "linux";
// On Windows a group is a job its owner ends: a record names its leader alone.
const windows = process.platform === "win32";
const procStat = (pid: number | string) => `/proc/${pid}/stat`;

/** This boot of a Linux machine, as the system names it; undefined if it
 * doesn't say. Linux counts a process's start in ticks of its boot. */
let boot: string | undefined | null = null;
function linuxBoot(): string | undefined {
  if (boot === null)
    try {
      boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    } catch {
      boot = undefined;
    }
  return boot || undefined;
}

/** A Linux process from its /proc/<pid>/stat: its parent, and when it started:
 * the boot, and the clock tick of that boot, which together no other process
 * shares. A tick alone could match another boot's process, so without the
 * boot there is no start time. */
export function procProcess(stat: string): { parent: number; started: string } {
  const { parent, tick } = procStatFields(stat);
  const boot = linuxBoot();
  if (!boot || !tick) throw new Error("Linux didn't say when the process started");
  return { parent, started: `${boot}:${tick}` };
}

/** When process `pid` started; undefined when none runs. */
export async function startTime(pid: number): Promise<string | undefined> {
  try {
    if (linux) return procProcess(await readFile(procStat(pid), "utf8")).started;
    if (windows) return creationTime(pid)?.toString();
    const native = macStartTime(pid);
    if (native !== undefined) return native;
    const [command, args] = ps(pid);
    return (await run(command, args, psOptions)).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** What looking for a process found. A look that failed is not a process
 * that is gone: only the system saying none has the ID is. */
export type Seen = { kind: "running"; started: string } | { kind: "absent" } | { kind: "unknown" };

/** What has the ID now, for whoever is about to end a process it recorded.
 * Windows answers in one look, its three answers its own (`processIdentity`). */
export async function seen(pid: number): Promise<Seen> {
  if (windows) {
    const now = processIdentity(pid);
    return now.kind === "running" ? { kind: "running", started: now.created } : now;
  }
  const started = await startTime(pid);
  if (started !== undefined) return { kind: "running", started };
  return idTaken(pid) ? { kind: "unknown" } : { kind: "absent" };
}

/** Whether what has the ID now is the recorded process itself: running since
 * the recorded start. Nothing else is Matter's to signal: a
 * look that failed proves nothing, and an ID no process has may be another
 * program's group's by now. */
export const isRecorded = (identity: { started: string }, now: Seen): boolean =>
  now.kind === "running" && now.started === identity.started;

/**
 * What the next Matter does with a process an earlier one recorded, from what
 * it sees of the ID now:
 * - `end`: it is that process, running since the recorded start (`isRecorded`),
 *   with its group or session.
 * - `forget`: another process has the ID, or none has. A group or session
 *   whose leader is gone is left as it is: once it has emptied, its ID could
 *   lead another program's, which no look tells apart.
 * - `keep`: what has the ID couldn't be told. Nothing is ended on a guess,
 *   and the record stays for the next start.
 */
export function leftover(record: { started: string }, now: Seen): "end" | "forget" | "keep" {
  if (now.kind === "unknown") return "keep";
  return isRecorded(record, now) ? "end" : "forget";
}

/** `startTime` at once, so a process is recorded before anything else runs;
 * throws or is empty when none runs. */
function startTimeNow(pid: number): string {
  if (linux) return procProcess(readFileSync(procStat(pid), "utf8")).started;
  if (windows) return creationTime(pid)?.toString() ?? "";
  const native = macStartTime(pid);
  if (native !== undefined) return native;
  const [command, args] = ps(pid);
  return execFileSync(command, args, psOptions).trim();
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `ps -o lstart=` in UTC, as `ps` would print it for a process that
 * started at `seconds` past the epoch, so a record made either way matches. */
function lstart(seconds: number): string {
  const at = new Date(seconds * 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${DAYS[at.getUTCDay()]} ${MONTHS[at.getUTCMonth()]} ${String(at.getUTCDate()).padStart(2, " ")} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())} ${at.getUTCFullYear()}`;
}

/** How macOS says when a process started, from `proc_pidinfo` through
 * koffi: as `ps` says it, without starting `ps`, which takes milliseconds a
 * command's start can't spare. None off macOS, or when it can't say. */
let pidinfo: ((pid: number, buffer: Buffer) => number) | null | undefined;
function macStartTime(pid: number): string | undefined {
  if (process.platform !== "darwin" || underRosetta()) return undefined;
  if (pidinfo === undefined)
    try {
      const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
      const call = koffi
        .load("/usr/lib/libproc.dylib")
        .func(
          "int proc_pidinfo(int pid, int flavor, uint64_t arg, _Out_ uint8_t *buffer, int size)",
        );
      pidinfo = (target, buffer) =>
        call(target, PROC_PIDTBSDINFO, 0, buffer, buffer.length) as number;
    } catch {
      pidinfo = null;
    }
  if (!pidinfo) return undefined;
  const info = Buffer.alloc(BSDINFO_SIZE);
  if (pidinfo(pid, info) !== BSDINFO_SIZE) return undefined;
  return lstart(Number(info.readBigUInt64LE(BSDINFO_START)));
}
/** `struct proc_bsdinfo`, and where its start time is in it. */
const PROC_PIDTBSDINFO = 3;
const BSDINFO_SIZE = 136;
const BSDINFO_START = 120;

/**
 * Every process Matter starts on one home, written to `<home>/processes.json`
 * as each starts and ends: quark processes, the agent's, installs, builds and
 * Git. One instance per Matter main process writes the file. A process whose
 * event loop is blocked
 * can't notice Matter dying, so the next Matter on this home ends each recorded
 * process that still runs with its recorded start time.
 */
export function processRecords(home: string) {
  const file = join(home, "processes.json");
  /** What a Matter that died on this home left, read before this one records
   * anything and kept in the file until `reap` has ended it. */
  let left: ProcessRecord[];
  try {
    left = [...recordsIn(readFileSync(file, "utf8"))];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw fileFailure(file, error);
    left = [];
  }
  let unreaped = left;
  const owned = new Map<number, ProcessRecord>();
  // Written synchronously and whole, so a process is recorded before anything
  // else runs. Never flushed: a program waits for this write to start, and the
  // system keeps it when Matter dies; what loses it, a power cut, ends every
  // recorded process too (`recordsIn`). On Windows the rename waits while the
  // file is open, blocking this process: a reader in it reads the file at once,
  // or its open file outlasts the wait.
  const save = () => {
    try {
      writeWholeSync(file, recordsText([...left, ...owned.values()]), { mode: 0o600 });
    } catch (error) {
      throw new ProcessRecordsUnsaved({ file, reason: problemText(error) });
    }
  };
  /** Records a process Matter just started. `started` is a start time the
   * caller confirmed with `startTime`; absent, it is read now. Throws when it
   * can't record it, and the caller ends the process. */
  const add = ({ pid, started, ends }: { pid: number; started?: string; ends: Ends }) => {
    const identity: ProcessRecord = {
      pid,
      ends,
      started: started ?? startTimeNow(pid),
    };
    if (!identity.started) throw new Error(`Process ${pid} isn't running`);
    owned.set(pid, identity);
    try {
      save();
    } catch (error) {
      owned.delete(pid);
      throw error;
    }
  };
  const remove = (pid: number) => {
    if (!owned.delete(pid)) return;
    save();
  };
  return {
    add,
    remove,
    /** Records the process group a tool Matter runs leads (an install, Git),
     * or the session a PTY's program leads, and returns what drops the record
     * once it has ended. Throws as `add` does. */
    track(pid: number, ends: Exclude<Ends, "process"> = "group"): () => void {
      add({ pid, ends });
      return () => remove(pid);
    },
    /** Ends what a Matter that died on this home left running: each process
     * it recorded whose ID still has its recorded start time. One that can't
     * be verified gone, such as a member of a group another account owns, is
     * no reason not to start: it is answered, and stays recorded for the next
     * start. Once that is done, reaping again finds nothing. */
    async reap(): Promise<unknown[]> {
      if (unreaped.length === 0) return [];
      const stuck: ProcessRecord[] = [];
      const failures: unknown[] = [];
      for (const record of unreaped) {
        const { pid, started, ends } = record;
        if (owned.has(pid)) continue;
        try {
          const fate = leftover(record, await seen(pid));
          if (fate === "forget") continue;
          if (fate === "keep") {
            stuck.push(record);
            failures.push(
              new Error(
                `Process ${pid} couldn't be identified, so it wasn't ended and stays recorded`,
              ),
            );
            continue;
          }
          if (ends === "session") {
            await endSession(pid);
            continue;
          }
          let refused: unknown;
          // Windows has no signals: the process is ended through a handle that
          // checks it is still the one recorded. Its job held the rest.
          if (windows) {
            if (endProcess(pid, started) === "unknown")
              refused = new Error(`Windows wouldn't let Matter end process ${pid}`);
          } else
            try {
              process.kill(ends === "group" ? -pid : pid, "SIGKILL");
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH") refused = error;
            }
          if (ends === "group" && !windows) await waitForGroupExit(pid, { refused, killing: true });
          else
            await waitForExit(`recorded process ${pid}`, async () => {
              // Gone once the system says so, or another process has its ID:
              // a look that fails proves neither.
              const now = await seen(pid);
              if (now.kind === "unknown")
                throw new Error(`Process ${pid} couldn't be identified after it was ended`);
              const live = now.kind === "running" && now.started === started;
              if (live && refused) throw refused;
              return !live;
            });
        } catch (error) {
          stuck.push(record);
          failures.push(error);
        }
      }
      unreaped = [];
      left = stuck;
      save();
      return failures;
    },
  };
}
export type ProcessRecords = ReturnType<typeof processRecords>;

/** `processes.json` of Matter's home, with main its one writer. */
export class RecordedProcesses extends Context.Service<
  RecordedProcesses,
  {
    /** Why any of what a Matter that died on this home left running couldn't
     * be ended as this one opened the ledger: that stays recorded for the
     * next start. */
    readonly stillRunning: readonly unknown[];
    /** The same records, for the owners that aren't services yet: a home has
     * one writer of this file, never two. */
    readonly unmovedRecords: ProcessRecords;
  }
>()("@matter/RecordedProcesses") {
  static readonly layer: Layer.Layer<RecordedProcesses, HomeFileUnreadable, Home> = Layer.effect(
    RecordedProcesses,
    Effect.gen(function* () {
      const home = yield* Home;
      const records = yield* Effect.try({
        try: () => processRecords(home.path),
        catch: (error) => {
          if (error instanceof HomeFileUnreadable) return error;
          throw error;
        },
      });
      // Before any other file of the home is opened: one that can't be read
      // ends the start, and what a crash left must not outlive that.
      const stillRunning = yield* Effect.promise(() => records.reap());
      return { stillRunning, unmovedRecords: records };
    }),
  );
}
