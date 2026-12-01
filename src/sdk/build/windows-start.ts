// Starts a program on Windows holding none of this process's handles, through
// koffi. Node's spawn creates every child with handle inheritance on, so a
// child gets each inheritable handle its parent holds: the pipes of whoever
// reads the shell that ran this command among them, and that reader waits
// until the child ends. Only Windows loads the native half, at first use.
import { createRequire } from "node:module";
import type * as Koffi from "koffi";

const DETACHED_PROCESS = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP = 0x0000_0200;
const CREATE_UNICODE_ENVIRONMENT = 0x0000_0400;
const STARTF_USESTDHANDLES = 0x0000_0100;

/** No console, a process group of its own, and the environment as UTF-16. No
 * CREATE_BREAKAWAY_FROM_JOB: as `start` and Node's spawn, the program stays in
 * a job this process is in, and ends with it where that job ends its own. */
export const START_FLAGS = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT;

/** `value` as one argument of a Windows command line, read back whole by
 * CommandLineToArgvW and the C runtime: quoted, a quote escaped, and the
 * backslashes before a quote, or before the closing one, doubled. */
export function windowsArgument(value: string): string {
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    quoted += "\\".repeat(char === '"' ? backslashes * 2 + 1 : backslashes) + char;
    backslashes = 0;
  }
  return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}

/** Windows sorts an environment block by name, ignoring case, in code unit
 * order without regard to locale (CreateProcessW's documentation). */
const byName = ([one]: readonly [string, string], [other]: readonly [string, string]) => {
  const a = one.toUpperCase();
  const b = other.toUpperCase();
  return a < b ? -1 : a > b ? 1 : 0;
};

/** `env` as CreateProcessW's Unicode environment block: each `name=value`
 * ended by a NUL, in Windows' order, and the block by one more. */
export function environmentBlock(env: NodeJS.ProcessEnv): Buffer {
  const entries = Object.entries(env)
    .flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]))
    .toSorted(byName);
  const text = entries.map(([name, value]) => `${name}=${value}\0`).join("");
  // An empty block is still ended twice.
  return Buffer.from(entries.length === 0 ? "\0\0" : `${text}\0`, "utf16le");
}

/** A NUL-ended UTF-16 string CreateProcessW may write into, as it may its
 * command line. */
const writable = (text: string) => Buffer.from(`${text}\0`, "utf16le");

type Pointer = unknown;
interface Kernel32 {
  CreateProcessW(
    application: string,
    commandLine: Buffer,
    processAttributes: null,
    threadAttributes: null,
    inheritHandles: number,
    flags: number,
    environment: Buffer,
    directory: null,
    startup: object,
    information: { hProcess?: Pointer; hThread?: Pointer },
  ): number;
  CloseHandle(handle: Pointer): number;
  GetLastError(): number;
  /** STARTUPINFOW's size, which its `cb` says. */
  startupSize: number;
}

/** Where the bound functions are kept for every copy of this module a process
 * loads, as `src/job-objects.ts` keeps its own: its types are unnamed, so no
 * name of koffi's is taken twice. */
const BOUND: unique symbol = Symbol.for("matter.windows-start.kernel32") as never;
const shared = globalThis as { [BOUND]?: Kernel32 };

/** The functions, bound once a process, at first use. */
function bound(): Kernel32 {
  const known = shared[BOUND];
  if (known) return known;
  // By name, so no bundle's import list shows it: the kit's CLI is built with
  // its packages external, and koffi is one of the kit's packages.
  const koffi = createRequire(import.meta.url)("koffi") as typeof Koffi;
  const lib = koffi.load("kernel32.dll");
  const startup = koffi.struct({
    cb: "uint32_t",
    lpReserved: "void *",
    lpDesktop: "void *",
    lpTitle: "void *",
    dwX: "uint32_t",
    dwY: "uint32_t",
    dwXSize: "uint32_t",
    dwYSize: "uint32_t",
    dwXCountChars: "uint32_t",
    dwYCountChars: "uint32_t",
    dwFillAttribute: "uint32_t",
    dwFlags: "uint32_t",
    wShowWindow: "uint16_t",
    cbReserved2: "uint16_t",
    lpReserved2: "void *",
    hStdInput: "void *",
    hStdOutput: "void *",
    hStdError: "void *",
  });
  const information = koffi.struct({
    hProcess: "void *",
    hThread: "void *",
    dwProcessId: "uint32_t",
    dwThreadId: "uint32_t",
  });
  // Win32's BOOL is an int.
  const kernel32: Kernel32 = {
    CreateProcessW: lib.func("__stdcall", "CreateProcessW", "int", [
      "const char16_t *",
      "void *",
      "void *",
      "void *",
      "int",
      "uint32_t",
      "void *",
      "const char16_t *",
      koffi.pointer(startup),
      koffi.out(koffi.pointer(information)),
    ]) as never,
    CloseHandle: lib.func("__stdcall", "CloseHandle", "int", ["void *"]) as never,
    GetLastError: lib.func("__stdcall", "GetLastError", "uint32_t", []) as never,
    startupSize: koffi.sizeof(startup),
  };
  shared[BOUND] = kernel32;
  return kernel32;
}

/**
 * Starts `program` with no arguments and `env`, inheriting no handle of this
 * process (`bInheritHandles` false) and given no standard handles, so it
 * reads and writes nothing of its starter's: Node, the app's, opens the null
 * device for each as it starts. It returns once Windows made the process.
 */
export function startDetachedOnWindows(program: string, env: NodeJS.ProcessEnv): void {
  const k = bound();
  const startup = {
    cb: k.startupSize,
    dwFlags: STARTF_USESTDHANDLES,
    hStdInput: null,
    hStdOutput: null,
    hStdError: null,
  };
  const information: { hProcess?: Pointer; hThread?: Pointer } = {};
  const made = k.CreateProcessW(
    program,
    // A path holds no quote and ends in no backslash, so the first argument's
    // own simpler rule reads it the same.
    writable(windowsArgument(program)),
    null,
    null,
    0,
    START_FLAGS,
    environmentBlock(env),
    null,
    startup,
    information,
  );
  if (!made) throw new Error(`Windows didn't start ${program} (Windows error ${k.GetLastError()})`);
  k.CloseHandle(information.hThread);
  k.CloseHandle(information.hProcess);
}
