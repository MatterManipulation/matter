import { createRequire } from "node:module";
import { constants } from "node:os";
import type * as NodePty from "node-pty";
import { endSession } from "../process-group.ts";
import { folderProblem, programAt, programEnv } from "../program-path.ts";
import { COMMAND_CHUNK_BYTES } from "./command-chunk.ts";
import {
  COMMAND_START_MS,
  PTY_OUTPUT_WINDOW,
  type PtyHostInput,
  type PtyHostMessage,
} from "./command-protocol.ts";

const windows = process.platform === "win32";
/**
 * Holds the program until main says its session is recorded: it turns the
 * terminal's echo off, so the line that releases it shows nowhere, says so
 * with `READY`, waits for that line, turns echo back on and says `GO` as it
 * becomes the program. The system's own stty, whatever PATH the program
 * gets; one that fails stops it there (`STTY_FAILED`), the program never run.
 */
const STTY_FAILED = 97;
const GATE = `/bin/stty -echo || exit ${STTY_FAILED}; printf "\\033]matter-pty-ready\\007"; IFS= read -r _ || exit 1; /bin/stty echo || exit ${STTY_FAILED}; printf "\\033]matter-pty-go\\007"; exec "$@"`;
const READY = Buffer.from("\x1b]matter-pty-ready\x07");
const GO = Buffer.from("\x1b]matter-pty-go\x07");
/** What the gate printed so far, until it says GO: never the program's. */
let gate: Buffer | undefined = windows ? undefined : Buffer.alloc(0);
let ready = false;
let released = false;
/** Input that came before the program ran, which the gate mustn't read: one
 * write at most, as main sends the next once this one is taken. */
let held: string | undefined;
/** Releases the gate once main has released the program and the gate is ready. */
const release = () => {
  if (ready && released) program?.write("\n", () => {});
};
/** The program runs: what was written meanwhile goes to it. */
const opened = () => {
  if (held !== undefined) give(held);
  held = undefined;
};
const give = (data: string) =>
  program?.write(data, (error?: Error | null) => send({ type: "written", ok: !error }));
const send = (message: PtyHostMessage) => {
  if (process.connected) process.send?.(message);
};

/** node-pty as patched (`patches/`): a write says when the PTY has it. */
type Pty = NodePty.IPty & {
  write(data: string, callback: (error?: Error | null) => void): void;
};
let program: Pty | undefined;
/** The session the program leads, on macOS and Linux. */
let session: number | undefined;
/** Output sent that the quark hasn't read yet. */
let unread = 0;
let paused = false;

// Main gone, its channel closes: on Windows its Job ends everything here; on
// macOS and Linux the session is this process's to end before it goes.
const leave = () => {
  if (session === undefined) process.exit(1);
  void endSession(session).finally(() => process.exit(1));
};
const timer = setTimeout(leave, COMMAND_START_MS);
process.once("disconnect", leave);

process.on("message", (input: PtyHostInput) => {
  switch (input.type) {
    case "go":
      clearTimeout(timer);
      if (!program) start(input);
      return;
    case "input":
      // Answered once the PTY has it: main sends the next write only then.
      if (!program) return send({ type: "written", ok: false });
      if (gate === undefined) give(input.data);
      else held = input.data;
      return;
    case "resize":
      program?.resize(input.cols, input.rows);
      return;
    case "ack":
      unread -= input.bytes;
      if (paused && unread < PTY_OUTPUT_WINDOW / 2) {
        paused = false;
        program?.resume();
      }
      return;
    case "release":
      released = true;
      release();
      return;
    case "hangup":
      // POSIX closes the terminal as a person closing its window does; on
      // Windows main ends the Job, which is all a console's close comes to.
      if (!windows) program?.kill("SIGHUP");
      return;
    default:
      input satisfies never;
  }
});
send({ type: "ready" });

function start({ file, args, options, size }: Extract<PtyHostInput, { type: "go" }>) {
  let pty: typeof NodePty;
  try {
    pty = createRequire(import.meta.url)("node-pty") as typeof NodePty;
  } catch (error) {
    return send({ type: "failed", code: "PTY_UNAVAILABLE", message: messageOf(error) });
  }
  const env = programEnv(process.env, options.env);
  const problem = folderProblem(options.cwd);
  const found = problem ? undefined : programAt(file, options.cwd, env);
  if (problem || !found)
    return send({
      type: "failed",
      code: "PTY_START_FAILED",
      message:
        problem ??
        `${file} isn't a program Matter can run: no executable file has that name in PATH.`,
    });
  try {
    // On macOS and Linux the program leads a session main must record before
    // it runs: a shell holds its place, its echo off, until main's release,
    // then becomes it. One the release never reaches exits at its terminal's
    // hangup, having run nothing.
    const [command, argv] = windows
      ? [found, args]
      : ["/bin/sh", ["-c", GATE, "matter-pty", found, ...args]];
    program = <Pty>pty.spawn(command, argv, {
      cwd: options.cwd,
      env: env as Record<string, string>,
      cols: size.cols,
      rows: size.rows,
      // Bytes as the program writes them: main and the quark decode UTF-8.
      ...(windows ? {} : { encoding: null }),
    });
  } catch (error) {
    return send({
      type: "failed",
      code: "PTY_START_FAILED",
      message: `${file} couldn't start: ${messageOf(error)}`,
    });
  }
  if (!windows) session = program.pid;
  send({ type: "started", pid: program.pid });
  program.onData((data: string | Buffer) => {
    let bytes = typeof data === "string" ? Buffer.from(data) : data;
    if (gate !== undefined) {
      gate = Buffer.concat([gate, bytes]);
      if (!ready) {
        const at = gate.indexOf(READY);
        if (at < 0) return;
        gate = gate.subarray(at + READY.length);
        ready = true;
        release();
      }
      const at = gate.indexOf(GO);
      if (at < 0) return;
      bytes = gate.subarray(at + GO.length);
      gate = undefined;
      opened();
      if (!bytes.length) return;
    }
    for (let at = 0; at < bytes.length; at += COMMAND_CHUNK_BYTES)
      send({
        type: "output",
        data: bytes.subarray(at, at + COMMAND_CHUNK_BYTES).toString("base64"),
      });
    unread += bytes.length;
    if (!paused && unread >= PTY_OUTPUT_WINDOW) {
      paused = true;
      program?.pause();
    }
  });
  program.onExit(({ exitCode, signal }) => {
    // The gate ended before the program ran: it didn't start.
    if (gate !== undefined)
      return send({
        type: "failed",
        code: "PTY_START_FAILED",
        message:
          exitCode === STTY_FAILED
            ? "Matter couldn't set up the terminal for the program: /bin/stty failed."
            : `${file} didn't start: the terminal ended first.`,
      });
    const name = signal
      ? (Object.entries(constants.signals).find(([, number]) => number === signal)?.[0] ??
        String(signal))
      : undefined;
    send({
      type: "exited",
      exit: name ? { kind: "signalled", signal: name } : { kind: "exited", code: exitCode },
    });
  });
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
