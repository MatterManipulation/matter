// No command runs until main owns and has recorded this launcher's group.
import { spawn } from "node:child_process";
import { folderProblem, programEnv } from "../program-path.ts";
import {
  COMMAND_START_MS,
  type LauncherGo,
  type LauncherInput,
  type LauncherMessage,
} from "./command-protocol.ts";

const send = (message: LauncherMessage) => {
  if (process.connected) process.send?.(message);
};
// Only Windows starts a command through it, in a Job main ends with it.
const end = () => process.exit(1);
const timer = setTimeout(end, COMMAND_START_MS);
process.once("disconnect", end);
process.once("message", (message: LauncherGo) => {
  clearTimeout(timer);
  if (message.type !== "go") return end();
  // A folder that isn't one fails the spawn as ENOENT too: said apart first,
  // so only a program the system can't find reads as missing.
  const folder = message.options.cwd === undefined ? undefined : folderProblem(message.options.cwd);
  if (folder) return send({ type: "failed", message: folder });
  try {
    const child = spawn(message.file, message.args, {
      cwd: message.options.cwd,
      env: programEnv(process.env, message.options.env),
      stdio: "inherit",
      windowsHide: true,
    });
    // Main ends a command through its launcher, which reaps it, so an end
    // answers once even synchronous native work is over.
    process.on("message", (input: LauncherInput) => {
      if (input.type === "end") child.kill("SIGKILL");
    });
    child.once("spawn", () => send({ type: "started", pid: child.pid ?? 0 }));
    child.once("error", (error: NodeJS.ErrnoException) =>
      send({
        type: "failed",
        message: error.message,
        ...(error.code === "ENOENT" ? { missing: true as const } : {}),
      }),
    );
    child.once("exit", (code, signal) =>
      send({
        type: "exited",
        exit: signal ? { kind: "signalled", signal } : { kind: "exited", code: code ?? 1 },
      }),
    );
    // Stay alive after its exit: main ends the rest of the group before
    // dropping this leader's durable identity, even if a descendant holds stdio.
  } catch (error) {
    send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
  }
});
send({ type: "ready" });
