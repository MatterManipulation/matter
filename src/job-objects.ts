// Windows' Job Objects, process handles and the named mutex Matter's main
// holds, through koffi. Only Windows loads this module's native half, at its
// first use.
import { createRequire } from "node:module";
import type * as Koffi from "koffi";
import { waitForExit } from "./process-exit.ts";

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SYNCHRONIZE = 0x00100000;
const WAIT_OBJECT_0 = 0;
// What OpenProcess fails with for an ID no process has.
const ERROR_INVALID_PARAMETER = 87;

type Handle = unknown;
interface Kernel32 {
  CreateJobObjectW(attributes: null, name: null): Handle;
  CreateMutexW(attributes: null, initialOwner: number, name: string): Handle;
  SetInformationJobObject(job: Handle, kind: number, info: object, size: number): number;
  OpenProcess(access: number, inherit: number, pid: number): Handle;
  AssignProcessToJobObject(job: Handle, process: Handle): number;
  IsProcessInJob(process: Handle, job: Handle, result: number[]): number;
  TerminateJobObject(job: Handle, code: number): number;
  QueryInformationJobObject(
    job: Handle,
    kind: number,
    info: Buffer,
    size: number,
    returned: null,
  ): number;
  TerminateProcess(process: Handle, code: number): number;
  WaitForSingleObject(handle: Handle, milliseconds: number): number;
  CloseHandle(handle: Handle): number;
  GetProcessTimes(
    process: Handle,
    created: bigint[],
    exited: bigint[],
    kernel: bigint[],
    user: bigint[],
  ): number;
  GetLastError(): number;
}

type Bound = Kernel32 & { extendedSize: number };
let kernel32: Bound | undefined;

/** Where the bound functions are kept for every copy of this module a process
 * loads: koffi's type names are its process's, so a second copy that named
 * them again (Matter's build, which loads its source and then its bundled
 * tool) would be refused. */
const BOUND: unique symbol = Symbol.for("matter.job-objects.kernel32") as never;
const shared = globalThis as { [BOUND]?: Bound };

/** The functions, bound once a process, at first use. */
function bound() {
  if (kernel32) return kernel32;
  kernel32 = shared[BOUND];
  if (kernel32) return kernel32;
  // By name, so no bundle's import list shows it: scripts/kit-build.mjs adds it to
  // @matter/testing's dependencies by hand.
  const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
  const lib = koffi.load("kernel32.dll");
  koffi.pointer("HANDLE", koffi.opaque());
  const basic = koffi.struct("JOBOBJECT_BASIC_LIMIT_INFORMATION", {
    PerProcessUserTimeLimit: "int64_t",
    PerJobUserTimeLimit: "int64_t",
    LimitFlags: "uint32_t",
    MinimumWorkingSetSize: "size_t",
    MaximumWorkingSetSize: "size_t",
    ActiveProcessLimit: "uint32_t",
    Affinity: "uintptr_t",
    PriorityClass: "uint32_t",
    SchedulingClass: "uint32_t",
  });
  const counters = koffi.struct("IO_COUNTERS", {
    ReadOperationCount: "uint64_t",
    WriteOperationCount: "uint64_t",
    OtherOperationCount: "uint64_t",
    ReadTransferCount: "uint64_t",
    WriteTransferCount: "uint64_t",
    OtherTransferCount: "uint64_t",
  });
  const extended = koffi.struct("JOBOBJECT_EXTENDED_LIMIT_INFORMATION", {
    BasicLimitInformation: basic,
    IoInfo: counters,
    ProcessMemoryLimit: "size_t",
    JobMemoryLimit: "size_t",
    PeakProcessMemoryUsed: "size_t",
    PeakJobMemoryUsed: "size_t",
  });
  // Win32's BOOL is an int; a FILETIME is 100 ns ticks since 1601, a uint64.
  const fn = (definition: string) => lib.func(definition) as never;
  kernel32 = {
    CreateJobObjectW: fn(
      "HANDLE __stdcall CreateJobObjectW(void *attributes, const char16_t *name)",
    ),
    CreateMutexW: fn(
      "HANDLE __stdcall CreateMutexW(void *attributes, int initialOwner, const char16_t *name)",
    ),
    SetInformationJobObject: fn(
      "int __stdcall SetInformationJobObject(HANDLE job, int kind, const JOBOBJECT_EXTENDED_LIMIT_INFORMATION *info, uint32_t size)",
    ),
    OpenProcess: fn("HANDLE __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)"),
    AssignProcessToJobObject: fn(
      "int __stdcall AssignProcessToJobObject(HANDLE job, HANDLE process)",
    ),
    IsProcessInJob: fn(
      "int __stdcall IsProcessInJob(HANDLE process, HANDLE job, _Out_ int *result)",
    ),
    TerminateJobObject: fn("int __stdcall TerminateJobObject(HANDLE job, uint32_t code)"),
    QueryInformationJobObject: fn(
      "int __stdcall QueryInformationJobObject(HANDLE job, int kind, void *info, uint32_t size, void *returned)",
    ),
    TerminateProcess: fn("int __stdcall TerminateProcess(HANDLE process, uint32_t code)"),
    WaitForSingleObject: fn(
      "uint32_t __stdcall WaitForSingleObject(HANDLE handle, uint32_t milliseconds)",
    ),
    CloseHandle: fn("int __stdcall CloseHandle(HANDLE handle)"),
    GetProcessTimes: fn(
      "int __stdcall GetProcessTimes(HANDLE process, _Out_ uint64_t *created, _Out_ uint64_t *exited, _Out_ uint64_t *kernel, _Out_ uint64_t *user)",
    ),
    GetLastError: fn("uint32_t __stdcall GetLastError()"),
    extendedSize: koffi.sizeof(extended),
  };
  shared[BOUND] = kernel32;
  return kernel32;
}

/** A Windows error, with the code GetLastError gave for it. */
export class WindowsError extends Error {
  readonly code: number;
  constructor(what: string, code: number) {
    super(`${what} (Windows error ${code})`);
    this.code = code;
  }
}

/** The mutex Matter's main holds while it runs, which the installer waits on
 * (`scripts/installer.nsh`): held for the life of the process, and gone as it
 * ends, however it ends. */
let runningMark: Handle | undefined;

/** Holds the named mutex `name` until this process ends. */
export function holdNamedMutex(name: string): void {
  if (runningMark) return;
  const k = bound();
  const handle = k.CreateMutexW(null, 0, name);
  if (!handle) throw new WindowsError(`Windows made no mutex ${name}`, k.GetLastError());
  runningMark = handle;
}

/** A job Matter holds: unnamed, its handle not inherited, and every process
 * in it ended when that handle closes, however Matter ends. Matter lets go of
 * it once, one way or the other; again is nothing. */
export interface Job {
  /** Ends every process in it, and lets go of it. */
  end(): Promise<void>;
  /** Lets go of it, leaving what runs in it running, as a process group
   * outlives its leader on Unix; a job it is nested in may still end it. */
  release(): void;
}

/** Each job's handle, while Matter holds it. */
const handles = new WeakMap<Job, Handle>();

export function createJob(): Job {
  const k = bound();
  const handle = k.CreateJobObjectW(null, null);
  if (!handle) throw new WindowsError("Windows made no job", k.GetLastError());
  const limit = (flags: number) =>
    k.SetInformationJobObject(
      handle,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      { BasicLimitInformation: { LimitFlags: flags }, IoInfo: {} },
      k.extendedSize,
    );
  if (!limit(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)) {
    const code = k.GetLastError();
    k.CloseHandle(handle);
    throw new WindowsError("Windows set no limits on a job", code);
  }
  const letGo = (then: () => void) => {
    if (!handles.delete(job)) return;
    then();
    k.CloseHandle(handle);
  };
  let ending: Promise<void> | undefined;
  const job: Job = {
    end() {
      if (ending) return ending;
      if (!handles.delete(job)) return Promise.resolve();
      let terminated = false;
      const accounting = Buffer.alloc(48);
      ending = waitForExit("Windows job", () => {
        if (!terminated) {
          if (!k.TerminateJobObject(handle, 1))
            throw new WindowsError("Windows didn't end a job", k.GetLastError());
          terminated = true;
        }
        // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION: four int64s, then four DWORDs.
        if (!k.QueryInformationJobObject(handle, 1, accounting, accounting.length, null))
          throw new WindowsError("Windows didn't report a job's processes", k.GetLastError());
        return accounting.readUInt32LE(40) === 0;
      }).finally(() => {
        k.CloseHandle(handle);
      });
      void ending.catch(() => {});
      return ending;
    },
    // Should Windows keep the limit, closing ends what is left, as before.
    release: () => letGo(() => limit(0)),
  };
  handles.set(job, handle);
  return job;
}

/** A process held by one handle, so what is learnt of it and done to it is
 * the same process, whatever happens to its ID meanwhile. */
export interface HeldProcess {
  /** When it was created, as a FILETIME. */
  readonly created: bigint;
  /** Whether it has ended. Windows keeps an ended process while a handle to
   * it is open: its handle is then signalled. */
  ended(): boolean;
  /** Puts it in `job`: now, or it was inside already, or it has ended and
   * needs none. Throws when Windows refuses. */
  assign(job: Job): "assigned" | "inside" | "ended";
  close(): void;
}

/** Process `pid`, held. "gone" when no process has that ID; Windows' refusal
 * when one runs that Matter may not put in a job or end, such as a process
 * with rights above Matter's. */
export function holdProcess(pid: number): HeldProcess | "gone" | WindowsError {
  const k = bound();
  const control = PROCESS_SET_QUOTA | PROCESS_TERMINATE;
  const handle = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | control, 0, pid);
  if (!handle) {
    const code = k.GetLastError();
    if (code === ERROR_INVALID_PARAMETER) return "gone";
    return new WindowsError(`Windows won't let Matter end process ${pid}`, code);
  }
  const created = [0n];
  const unused = () => [0n];
  if (!k.GetProcessTimes(handle, created, unused(), unused(), unused())) {
    const code = k.GetLastError();
    k.CloseHandle(handle);
    throw new WindowsError(`Windows didn't say when process ${pid} started`, code);
  }
  const ended = () => k.WaitForSingleObject(handle, 0) === WAIT_OBJECT_0;
  return {
    created: BigInt(created[0] ?? 0),
    ended,
    assign(job) {
      const jobHandle = handles.get(job);
      if (!jobHandle) throw new Error("Matter has let go of that job");
      const inside = [0];
      if (k.IsProcessInJob(handle, jobHandle, inside) && inside[0]) return "inside";
      if (k.AssignProcessToJobObject(jobHandle, handle)) return "assigned";
      const code = k.GetLastError();
      if (ended()) return "ended";
      throw new WindowsError(`Windows kept process ${pid} out of its job`, code);
    },
    close: () => k.CloseHandle(handle),
  };
}

/** When process `pid` was created, as a FILETIME, while it runs; undefined
 * when none runs with that ID. Windows keeps an ended process, and its ID,
 * while any handle to it is open, and programs on a person's machine
 * (security tools, monitors) can hold one for as long as they like, so an
 * ended one reads as gone: its ID names no other process until it is let go,
 * and a process given it after starts at another time. One Matter may query
 * but not wait on can't say it ended, and reads as running. */
export function creationTime(pid: number): bigint | undefined {
  const k = bound();
  const waitable = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
  const handle = waitable || k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return undefined;
  try {
    if (waitable && k.WaitForSingleObject(handle, 0) === WAIT_OBJECT_0) return undefined;
    const created = [0n];
    const unused = () => [0n];
    return k.GetProcessTimes(handle, created, unused(), unused(), unused())
      ? BigInt(created[0] ?? 0)
      : undefined;
  } finally {
    k.CloseHandle(handle);
  }
}

/** What one look at process `pid` found on Windows: running since
 * `created` (a FILETIME, as `creationTime` gives it), no process with the ID,
 * or Windows wouldn't say. A look Windows refused (a process with rights
 * above Matter's, a security tool's) is never taken for one that has gone. */
export type WindowsIdentity =
  | { kind: "running"; created: string }
  | { kind: "absent" }
  | { kind: "unknown" };

/** What a look found, from what Windows answered: whether it opened the
 * process and, if not, why (`error`); whether it has ended, which only a
 * handle Matter may wait on says; and its creation time, when Windows gave
 * it. Only "no such process" (`ERROR_INVALID_PARAMETER`) or an ended process
 * is absent: Windows keeps an ended process, and its ID, while any handle to
 * it is open, so its ID names no other process until it is let go, and a
 * process given it after starts at another time. */
export function identityOf(answer: {
  opened: boolean;
  error?: number;
  ended?: boolean;
  created?: bigint;
}): WindowsIdentity {
  if (!answer.opened)
    return answer.error === ERROR_INVALID_PARAMETER ? { kind: "absent" } : { kind: "unknown" };
  if (answer.ended) return { kind: "absent" };
  return answer.created === undefined
    ? { kind: "unknown" }
    : { kind: "running", created: answer.created.toString() };
}

/** What has ID `pid` now (`identityOf`): one handle Matter may wait on if
 * Windows grants it, else one it may only query, whose process can't say it
 * has ended and reads as running. */
export function processIdentity(pid: number): WindowsIdentity {
  const k = bound();
  const waitable = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
  const handle = waitable || k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return identityOf({ opened: false, error: k.GetLastError() });
  try {
    if (waitable && k.WaitForSingleObject(handle, 0) === WAIT_OBJECT_0)
      return identityOf({ opened: true, ended: true });
    const created = [0n];
    const unused = () => [0n];
    return identityOf({
      opened: true,
      ...(k.GetProcessTimes(handle, created, unused(), unused(), unused())
        ? { created: BigInt(created[0] ?? 0) }
        : {}),
    });
  } finally {
    k.CloseHandle(handle);
  }
}

/** Ends process `pid` if it is still the one created at `created` (a
 * FILETIME, as `creationTime` gives it): it is checked and ended through one
 * handle, so an ID Windows has given another process since is never ended.
 * Answers what it did: `ended` it, found it `gone` (no process has the ID, or
 * another does), or Windows wouldn't say (`unknown`: a handle it refused, a
 * creation time it didn't give, or a terminate it refused), which is never
 * taken for gone. */
export function endProcess(pid: number, created: string): "ended" | "gone" | "unknown" {
  const k = bound();
  const handle = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, 0, pid);
  if (!handle) return k.GetLastError() === ERROR_INVALID_PARAMETER ? "gone" : "unknown";
  try {
    const now = [0n];
    const unused = () => [0n];
    if (!k.GetProcessTimes(handle, now, unused(), unused(), unused())) return "unknown";
    if (BigInt(now[0] ?? 0).toString() !== created) return "gone";
    return k.TerminateProcess(handle, 1) ? "ended" : "unknown";
  } finally {
    k.CloseHandle(handle);
  }
}
