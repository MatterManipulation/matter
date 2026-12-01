// Windows starts a command through this launcher; it runs on any system, so
// what it says of a failed start is tested here on a stand-in.
import { type ChildProcess, fork } from "node:child_process";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { LauncherGo, LauncherMessage } from "../src/quark-host/command-protocol.ts";
import { tempFolder } from "./temp-folder.ts";

const started: ChildProcess[] = [];
afterEach(() => {
  for (const launcher of started.splice(0)) launcher.kill("SIGKILL");
});

/** What the launcher says of `go`, after it is ready. */
function launch(go: Omit<LauncherGo, "type">): Promise<LauncherMessage> {
  const launcher = fork(resolve("artifacts/test/command-launcher.mjs"), [], { stdio: "ignore" });
  started.push(launcher);
  return new Promise((answered) =>
    launcher.on("message", (message: LauncherMessage) => {
      if (message.type === "ready") launcher.send({ type: "go", ...go } satisfies LauncherGo);
      else answered(message);
    }),
  );
}

test("a folder that isn't there is said apart from a program that isn't", async () => {
  const folder = await tempFolder("launcher");
  const inMissingFolder = await launch({
    file: process.execPath,
    args: ["-e", ""],
    options: { cwd: join(folder, "gone") },
  });
  expect(inMissingFolder).toMatchObject({ type: "failed" });
  expect(inMissingFolder).not.toHaveProperty("missing");
  expect(
    await launch({ file: join(folder, "no-such-program"), args: [], options: { cwd: folder } }),
  ).toMatchObject({ type: "failed", missing: true });
});
