import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

/** How long a quit asked of Matter may take here: Electron's own, unhurried. */
const QUIT_BOUND_MS = 10_000;

// A close Matter is asked while its "couldn't start" box waits for the person
// ends it, as a person's quit does: the box doesn't hold Matter open.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a failed start's box doesn't hold Matter: asked to close while nobody answers it, Matter quits",
  async () => {
    const folder = await tempFolder("failed-start");
    await build({
      entryPoints: ["tests/fixtures/failed-start/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(electron, [...sandbox, join(folder, "main.cjs")], {
      stdio: ["ignore", "pipe", "ignore"],
      env: programEnv(process.env, {}),
    });
    const ended = once(child, "exit");
    // Only this test's own child, by its handle, if it outlived the test.
    onTestFinished(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
    await new Promise<void>((said) => {
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += String(chunk);
        if (output.includes("FAILING")) said();
      });
    });
    // The close a person's system asks of this child: on Windows its windows
    // asked to close (no /F, which would end it outright and prove nothing);
    // elsewhere SIGTERM, which Electron takes as a quit.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid)]);
    else child.kill("SIGTERM");
    const outcome = await Promise.race([
      ended.then(([code, signal]) => ({ code, signal })),
      new Promise((held) => setTimeout(() => held("held open"), QUIT_BOUND_MS)),
    ]);
    // A clean quit, never a process ended from outside.
    expect(outcome).toEqual({ code: 0, signal: null });
  },
);
