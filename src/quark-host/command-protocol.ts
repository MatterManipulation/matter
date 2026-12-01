import * as Schema from "effect/Schema";
import { matterFailures } from "../sdk/coded-error.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { COMMAND_CHUNK_BYTES } from "./command-chunk.ts";

export type CommandExit =
  | { kind: "exited"; code: number }
  | { kind: "signalled"; signal: string }
  | { kind: "ended" };

export const COMMAND_LIMIT = QUARK_LIMITS.commands;
export const COMMAND_START_MS = 10_000;
const COMMAND_REQUEST_BYTES = 131_072;
/** Sixteen is past the shells a person watches at once, and holds a quark's
 * helpers under 1 GB. */
export const PTY_LIMIT = QUARK_LIMITS.ptys;
/** Output a PTY's helper sends ahead of what its quark has read; past it, the
 * helper pauses the PTY and its program waits, as in any terminal. */
export const PTY_OUTPUT_WINDOW = QUARK_LIMITS.ptyOutputAheadBytes;
const { min: cellsMin, max: cellsMax } = QUARK_LIMITS.ptyCells;
/** After a hangup, how long a PTY's program has to exit before Matter ends it. */
export const PTY_HANGUP_MS = 1_000;
/** A PTY's size, in character cells. */
const cells = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: cellsMin, maximum: cellsMax }),
);
const ptySize = Schema.Struct({ cols: cells, rows: cells });
const text = Schema.String.check(
  Schema.isMaxCodePoints(32_768),
  Schema.makeFilter((value) => !value.includes("\0")),
);
const nonemptyText = text.check(Schema.isMinCodePoints(1));
const id = Schema.String.check(Schema.isUUID());
const commandOptions = Schema.Struct({
  cwd: Schema.optional(nonemptyText),
  env: Schema.optional(
    Schema.Record(
      Schema.String.check(
        Schema.isMinCodePoints(1),
        Schema.isMaxCodePoints(256),
        Schema.makeFilter((key) => !/[=\0]/.test(key)),
      ),
      Schema.NullOr(text),
    ),
  ),
});
const args = Schema.mutable(Schema.Array(text).check(Schema.isMaxLength(4096)));
export const commandRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("start"),
    command: id,
    file: nonemptyText,
    args,
    options: commandOptions,
  }),
  Schema.Struct({
    action: Schema.Literal("read"),
    command: id,
    pipe: Schema.Literals(["stdout", "stderr"]),
  }),
  Schema.Struct({
    action: Schema.Literal("discard"),
    command: id,
    pipe: Schema.Literals(["stdout", "stderr"]),
  }),
  // Bytes for the program's input, in base64 (`Command.write`).
  Schema.Struct({
    action: Schema.Literal("write"),
    command: id,
    data: Schema.String.check(
      Schema.isMaxCodePoints(Math.ceil(COMMAND_CHUNK_BYTES / 3) * 4),
      Schema.isPattern(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
      Schema.makeFilter((data) => Buffer.byteLength(data, "base64") <= COMMAND_CHUNK_BYTES),
    ),
  }),
  // Closes the program's input after the writes before it (`Command.end`).
  Schema.Struct({ action: Schema.Literal("close-input"), command: id }),
  Schema.Struct({ action: Schema.Literal("end"), command: id }),
  Schema.Struct({
    action: Schema.Literal("start-pty"),
    command: id,
    file: nonemptyText,
    args,
    options: Schema.Struct({ ...commandOptions.fields, cwd: nonemptyText }),
    size: ptySize,
  }),
  Schema.Struct({ action: Schema.Literal("pty-read"), command: id }),
  Schema.Struct({ action: Schema.Literal("pty-discard"), command: id }),
  Schema.Struct({
    action: Schema.Literal("pty-write"),
    command: id,
    data: Schema.String.check(
      Schema.isMinCodePoints(1),
      Schema.isMaxCodePoints(COMMAND_CHUNK_BYTES),
      Schema.makeFilter((data) => Buffer.byteLength(data) <= COMMAND_CHUNK_BYTES),
    ),
  }),
  Schema.Struct({ action: Schema.Literal("pty-resize"), command: id, size: ptySize }),
]).check(
  Schema.makeFilter(
    (request) => Buffer.byteLength(JSON.stringify(request)) <= COMMAND_REQUEST_BYTES,
  ),
);
export type CommandRequest = typeof commandRequest.Type;
export type CommandStart = Extract<CommandRequest, { action: "start" }>;
export type PtyStart = Extract<CommandRequest, { action: "start-pty" }>;

const recovery = {
  COMMAND_BUSY: "Wait for a command to end, and consume or destroy both of its output streams.",
  COMMAND_CANCELLED: "Start it again only if the work is still needed.",
  COMMAND_CLOSED: "Use a running command's open streams, or start a new command explicitly.",
  COMMAND_DIED:
    "Read the quark's Log in Settings and check what the command changed before starting it again.",
  COMMAND_ENDED: "Start it again only if the work is still needed.",
  COMMAND_EXITED: "Check the command's exit result and the quark's Log before starting it again.",
  COMMAND_INVALID_REQUEST:
    "Check file, args, cwd and env in @matter/sdk/process; command requests must fit in 128 KB.",
  COMMAND_IO_FAILED:
    "Check the command's exit result and the quark's Log before writing or reading again.",
  COMMAND_NOT_CONTAINED:
    "Check the quark's Log and restart Matter. On Windows, keep the command at Matter's privilege level.",
  COMMAND_START_FAILED:
    "Check the executable, cwd and permissions, then start the command again explicitly.",
  COMMAND_NOT_FOUND:
    "The program isn't installed, or isn't on the PATH Matter gives its programs: tell the person what to install.",
  COMMAND_NOT_ENDED:
    "It may still be running: check what it holds (its port, its files) before starting it again. The quark's Log has why.",
  COMMAND_END_TIMEOUT: "Read the quark's Log and restart Matter before starting it again.",
  COMMAND_START_TIMEOUT: "Read the quark's Log and restart Matter before starting it again.",
  COMMAND_UNAVAILABLE:
    "Restart Matter; check whether earlier work took effect before starting it again.",
  PTY_BUSY:
    "Let earlier input reach the PTY, or the output read waiting finish, before asking again.",
  PTY_CLOSED: "Start a new PTY explicitly.",
  PTY_DIED: "Read the quark's Log in Settings before starting the PTY again.",
  PTY_INVALID_REQUEST: `Check file, args, cwd, env, cols and rows in @matter/sdk/process: a size is ${cellsMin} to ${cellsMax} cells each way.`,
  PTY_LIMIT: "End a PTY the quark no longer needs before starting another.",
  PTY_START_FAILED:
    "Check the program, its arguments and cwd, then start the PTY again explicitly.",
  PTY_UNAVAILABLE:
    "Matter's PTY support didn't load on this system; the quark's Log has why. Restart Matter.",
} as const;
/** A class a code, its guidance the code's recovery. What a command or a PTY
 * did is said where it is seen, one sentence a site, from what its process,
 * its launcher or the system answered: each class takes that sentence
 * (`description`) as its message, and an agent reads it there alone. A
 * launcher or helper that died says how (`exitCode`, `signal`), and a
 * PTY's helper what it printed (`diagnostics`). */
const commandFailures = matterFailures(
  Object.keys(recovery) as (keyof typeof recovery)[],
  {
    description: Schema.String,
    exitCode: Schema.optionalKey(Schema.Number),
    signal: Schema.optionalKey(Schema.String),
    diagnostics: Schema.optionalKey(Schema.String),
  },
  (code) => ({
    unsent: ["description"],
    message: ({ description }) => description,
    guidance: recovery[code],
  }),
);
export const commandFailure = <Code extends keyof typeof recovery>(
  code: Code,
  message: string,
  detail?: { exitCode: number; signal: string; diagnostics?: string },
) => new commandFailures[code]({ description: message, ...detail });

/** What main tells a PTY's helper. Input is whole characters; output is bytes,
 * in base64, as a program's UTF-8 may split anywhere. */
export type PtyHostInput =
  | ({ type: "go"; file: string; args: string[] } & Pick<PtyStart, "options" | "size">)
  | { type: "input"; data: string }
  | ({ type: "resize" } & PtyStart["size"])
  /** Bytes of output the quark has read: the helper may send that much more. */
  | { type: "ack"; bytes: number }
  /** The terminal closes, as when a person closes a terminal's window. */
  | { type: "hangup" }
  /** Its session is recorded: the program may run. */
  | { type: "release" };
export type PtyHostMessage =
  | { type: "ready" }
  /** The program is in place; on macOS and Linux, `pid` leads its session,
   * and the program waits for `release`. */
  | { type: "started"; pid: number }
  | { type: "output"; data: string }
  /** The PTY took the last input, or couldn't. */
  | { type: "written"; ok: boolean }
  | { type: "exited"; exit: Exclude<CommandExit, { kind: "ended" }> }
  | { type: "failed"; code: "PTY_START_FAILED" | "PTY_UNAVAILABLE"; message: string };

export interface LauncherGo {
  type: "go";
  file: string;
  args: string[];
  options: typeof commandOptions.Type;
}
export type LauncherInput = LauncherGo | { type: "end" };
export type LauncherMessage =
  | { type: "ready" }
  /** The command runs, as the process `pid`. */
  | { type: "started"; pid: number }
  | { type: "exited"; exit: Exclude<CommandExit, { kind: "ended" }> }
  /** `missing`: the system said the program isn't there (ENOENT). */
  | { type: "failed"; message: string; missing?: true };
