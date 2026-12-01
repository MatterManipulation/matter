import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

/** How long a refusal's output or quit may take here: Electron's own, unhurried. */
const QUIT_BOUND_MS = 10_000;

/**
 * Matter's own loader, as the app runs it, on a refused home: waits (within
 * `QUIT_BOUND_MS`) for the refusal line on stderr, sends `signal` (or closes
 * the window on Windows), and returns the exit outcome and Electron's temporary
 * folder path so each test can assert clean exit, untouched home and cleanup.
 */
async function startRefusedLoader(
  home: string,
  signal: "SIGTERM" | "SIGINT",
  code: string,
): Promise<{ outcome: unknown; temporary: string }> {
  const folder = await tempFolder("refused-home");
  await build({
    entryPoints: ["src/shell/boot.ts"],
    outfile: join(folder, "boot.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  // The system's temporary folder, this test's own: Electron's files for a
  // refused home go there, and are removed as Matter quits.
  const temporary = join(folder, "tmp");
  await mkdir(temporary);
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(electron, [...sandbox, join(folder, "boot.cjs")], {
    stdio: ["ignore", "ignore", "pipe"],
    env: programEnv(process.env, {
      MATTER_HOME: home,
      TMPDIR: temporary,
      TEMP: temporary,
      TMP: temporary,
    }),
  });
  const ended = once(child, "exit");
  // Only this test's own child, by its handle, if it outlived the test.
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  // Said on stderr in the turn the box is asked for: a close asked after
  // that finds the box up or about to be.
  let said = "";
  const printed = await Promise.race([
    new Promise<"printed">((shown) => {
      child.stderr.on("data", (chunk) => {
        said += String(chunk);
        if (said.includes(`[matter] Matter couldn't start: ${code}`)) shown("printed");
      });
    }),
    new Promise<"timed out">((timeout) => setTimeout(() => timeout("timed out"), QUIT_BOUND_MS)),
  ]);
  expect(printed, `loader stderr: ${said}`).toBe("printed");
  // The close a person's system asks of this child: on Windows its windows
  // asked to close (no /F, which would end it outright and prove nothing);
  // elsewhere the requested signal, which Electron takes as a quit.
  if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid)]);
  else child.kill(signal);
  const outcome = await Promise.race([
    ended.then(([code, sig]) => ({ code, signal: sig })),
    new Promise((held) => setTimeout(() => held("held open"), QUIT_BOUND_MS)),
  ]);
  return { outcome, temporary };
}

// Matter's own loader, as the app runs it, on a home another Matter wrote:
// refused, it says so on stderr and in the box a failed start uses, and a
// close asked while nobody answers that box ends Matter, the home as it was.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a refused home's box doesn't hold Matter: asked to close while nobody answers it, Matter quits and leaves the home as it was",
  async () => {
    // A home from before the public release, which this Matter refuses unchanged.
    const home = await tempFolder("refused-home-format");
    await writeFile(join(home, "home.json"), '{"format":5}\n');
    const { outcome, temporary } = await startRefusedLoader(home, "SIGTERM", "HOME_BEFORE_RELEASE");
    // A clean quit, never a process ended from outside.
    expect(outcome).toEqual({ code: 0, signal: null });
    // Nothing was written to the refused home.
    expect(await readdir(home)).toEqual(["home.json"]);
    expect(await readFile(join(home, "home.json"), "utf8")).toBe('{"format":5}\n');
    // Electron's folder went with it as Matter quit. Chromium's own shutdown
    // may write its "Local State" there again after the last of Matter's code
    // ran, which nothing in Matter can follow; nothing of the run is left.
    // Windows may still hold Electron's files as it ends.
    if (process.platform !== "win32")
      expect(
        (await readdir(temporary, { recursive: true })).filter(
          (path) => !/^matter-refused-[^/]+(\/Local State)?$/.test(path),
        ),
      ).toEqual([]);
  },
);

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a home holding only bin/ is refused unchanged and exits cleanly on SIGINT",
  async () => {
    const home = await tempFolder("refused-home-bin");
    await mkdir(join(home, "bin"));
    const { outcome, temporary } = await startRefusedLoader(home, "SIGINT", "HOME_NO_FORMAT");
    expect(outcome).toEqual({ code: 0, signal: null });
    expect(await readdir(home)).toEqual(["bin"]);
    if (process.platform !== "win32")
      expect(
        (await readdir(temporary, { recursive: true })).filter(
          (path) => !/^matter-refused-[^/]+(\/Local State)?$/.test(path),
        ),
      ).toEqual([]);
  },
);
