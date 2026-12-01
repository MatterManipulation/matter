import { execFile, spawnSync } from "node:child_process";
import { mkdir, readFile, readlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { Home } from "../src/home/home.ts";
import { launcherScripts } from "../src/installer/launchers.ts";
import { launcherLine } from "../src/sdk/build/launcher-line.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { ChooserDesk } from "../src/server/choosers.ts";
import { OpenDesk } from "../src/server/desks.ts";
import { connectCommands } from "../src/server/outside-agents.ts";
import { registerShellIpc } from "../src/server/shell-handlers.ts";
import { installHomeLaunchers } from "./home-launchers.ts";
import { tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);

const byClient = (home: string, platform: NodeJS.Platform) =>
  Object.fromEntries(connectCommands(home, platform).map(({ client, text }) => [client, text]));

const cleanEnv = (extra: NodeJS.ProcessEnv = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "MATTER_HOME")),
  ...extra,
});

/** Runs `command` with `args`, returning its exit code, stdout and stderr
 * without rejecting on a non-zero exit. */
async function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = cleanEnv(),
): Promise<{ code: number; stdout: string; stderr: string }> {
  const [file, line, options] = commandLine(command, args);
  try {
    const { stdout, stderr } = await execute(file, line, { ...options, env, encoding: "utf8" });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

test("each outside agent starts the home's bridge, its path quoted for the shell it is pasted in", () => {
  const unix = byClient("/Users/me/Matter Home", "darwin");
  expect(unix["Claude Code"]).toBe(
    "claude mcp add --scope user matter -- '/Users/me/Matter Home/bin/matter' mcp",
  );
  expect(unix.Codex).toBe("codex mcp add matter -- '/Users/me/Matter Home/bin/matter' mcp");
  // A client's own configuration starts the same command, unquoted.
  expect(JSON.parse(unix["Any MCP client"] ?? "")).toEqual({
    mcpServers: {
      matter: { command: "/Users/me/Matter Home/bin/matter", args: ["mcp"] },
    },
  });
});

test("on Windows the bridge is the launcher's batch file, started through cmd", () => {
  const windows = byClient("C:\\Users\\Me Too\\.matter", "win32");
  expect(windows["Claude Code"]).toBe(
    'claude mcp add --scope user matter -- cmd /c "C:\\Users\\Me Too\\.matter\\bin\\matter.cmd" mcp',
  );
  expect(JSON.parse(windows["Any MCP client"] ?? "")).toEqual({
    mcpServers: {
      matter: {
        command: "cmd",
        args: ["/c", "C:\\Users\\Me Too\\.matter\\bin\\matter.cmd", "mcp"],
      },
    },
  });
});

test("Settings reads the home's matter mcp commands through matter.connectCommands", async () => {
  const handlers = new Map<
    string,
    () => Effect.Effect<unknown, unknown, ChooserDesk | OpenDesk | Home>
  >();
  registerShellIpc(((path: string, handler: never) => handlers.set(path, handler)) as never);
  const home = await tempFolder("connect-commands");
  const answer = await Effect.runPromise(
    (
      handlers.get("matter.connectCommands")?.() ?? Effect.die("connectCommands isn't answered")
    ).pipe(
      Effect.provideService(ChooserDesk, {} as ChooserDesk["Service"]),
      Effect.provideService(OpenDesk, {} as OpenDesk["Service"]),
      Effect.provide(Home.layerTest(home)),
    ),
  );
  expect(answer).toEqual(connectCommands(home, process.platform));
});

test("the matter launcher runs the CLI on its runtime in one uniform form on each platform", () => {
  const mac = launcherScripts({
    node: "/Applications/Matter.app/Contents/MacOS/Matter",
    entry: "/Users/me/O'Brien's Matter/kit/abc/node_modules/@matter/sdk/dist/matter.mjs",
    args: [],
    tools: "/Users/me/O'Brien's Matter/kit/abc/bin",
  });
  expect(mac.sh).toBe(
    [
      "#!/bin/sh",
      `PATH='/Users/me/O'\\''Brien'\\''s Matter/kit/abc/bin':"$PATH" ELECTRON_RUN_AS_NODE=1 exec '/Applications/Matter.app/Contents/MacOS/Matter' '/Users/me/O'\\''Brien'\\''s Matter/kit/abc/node_modules/@matter/sdk/dist/matter.mjs' "$@"`,
      "",
    ].join("\n"),
  );

  const linux = launcherScripts({
    node: "/opt/Matter/matter",
    entry: "/home/me/.matter/kit/abc/node_modules/@matter/sdk/dist/matter.mjs",
    args: [],
    tools: "/home/me/.matter/kit/abc/bin",
  });
  expect(linux.sh).toBe(
    [
      "#!/bin/sh",
      `PATH='/home/me/.matter/kit/abc/bin':"$PATH" ELECTRON_RUN_AS_NODE=1 exec '/opt/Matter/matter' '/home/me/.matter/kit/abc/node_modules/@matter/sdk/dist/matter.mjs' "$@"`,
      "",
    ].join("\n"),
  );

  const windows = launcherScripts({
    node: "C:\\Program Files\\Matter\\Matter.exe",
    entry: "C:\\Users\\Me 100%\\.matter\\kit\\abc\\node_modules\\@matter\\sdk\\dist\\matter.mjs",
    args: [],
    tools: "C:\\Users\\Me 100%\\.matter\\kit\\abc\\bin",
  });
  expect(windows.cmd).toBe(
    [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      'set "PATH=C:\\Users\\Me 100%%\\.matter\\kit\\abc\\bin;%PATH%"',
      "set ELECTRON_RUN_AS_NODE=1",
      '"C:\\Program Files\\Matter\\Matter.exe" "C:\\Users\\Me 100%%\\.matter\\kit\\abc\\node_modules\\@matter\\sdk\\dist\\matter.mjs" %*',
      "",
    ].join("\r\n"),
  );
});

/** The parent PID of live POSIX process `pid`. */
async function parentPidOf(pid: number): Promise<number> {
  if (process.platform === "linux") {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const afterComm = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return Number(afterComm[1]);
  }
  const { stdout } = await execute("/bin/ps", ["-o", "ppid=", "-p", String(pid)], {
    encoding: "utf8",
  });
  return Number(stdout.trim());
}

test.skipIf(process.platform === "win32")(
  "plain matter detaches the runtime on its own home without holding caller pipes",
  async () => {
    const root = await tempFolder("matter-open");
    const home = join(root, "Matter Home");
    await mkdir(home);
    const ready = join(root, "probe-ready.json");
    const probe = join(root, "probe.mjs");
    // Preloaded into the runtime: no-op in the CLI (ELECTRON_RUN_AS_NODE=1),
    // records the spawned child's state and stays alive so spawnSync with pipes
    // proves the parent returns while the child is still running.
    await writeFile(
      probe,
      [
        'import { fstatSync, renameSync, writeFileSync } from "node:fs";',
        "if (!process.env.ELECTRON_RUN_AS_NODE) {",
        `  const ready = ${JSON.stringify(ready)};`,
        "  const info = {",
        "    pid: process.pid,",
        "    argv: process.argv.slice(1),",
        "    matterHome: process.env.MATTER_HOME ?? null,",
        '    hasAsNode: Object.hasOwn(process.env, "ELECTRON_RUN_AS_NODE"),',
        '    path: process.env.PATH ?? "",',
        "    fifo: [0, 1, 2].map((fd) => fstatSync(fd).isFIFO()),",
        "  };",
        '  writeFileSync(ready + ".tmp", JSON.stringify(info));',
        '  renameSync(ready + ".tmp", ready);',
        '  process.stdout.write("noisy-stdout\\n");',
        '  process.stderr.write("noisy-stderr\\n");',
        "  setTimeout(() => {}, 30_000);",
        "}",
        "",
      ].join("\n"),
    );
    const { matter } = await installHomeLaunchers(home);
    let probePid: number | undefined;
    onTestFinished(() => {
      if (probePid === undefined) return;
      try {
        process.kill(probePid, "SIGKILL");
      } catch {
        // Already exited.
      }
    });

    const result = spawnSync(matter, [], {
      env: cleanEnv({
        ELECTRON_RUN_AS_NODE: "1",
        MATTER_HOME: join(root, "other"),
        NODE_OPTIONS: `--import=${pathToFileURL(probe).href}`,
      }),
      stdio: ["pipe", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 10_000,
    });
    expect({
      error: result.error,
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    }).toEqual({
      error: undefined,
      status: 0,
      signal: null,
      stdout: "",
      stderr: "",
    });

    // Wait for the detached runtime to finish writing its marker file.
    const recorded = await expect
      .poll(() => readFile(ready, "utf8").catch(() => ""))
      .not.toBe("")
      .then(() => readFile(ready, "utf8"));
    const info = JSON.parse(recorded) as {
      pid: number;
      argv: string[];
      matterHome: string | null;
      hasAsNode: boolean;
      path: string;
      fifo: boolean[];
    };
    probePid = info.pid;
    expect(Number.isInteger(probePid) && probePid > 0).toBe(true);
    expect({
      argv: info.argv,
      matterHome: info.matterHome,
      hasAsNode: info.hasAsNode,
      fifo: info.fifo,
    }).toEqual({
      argv: [],
      matterHome: home,
      hasAsNode: false,
      fifo: [false, false, false],
    });
    // The caller's PATH, without the kit's private tools the launcher put first.
    expect(info.path).toBe(process.env.PATH);
    // Still alive after spawnSync returned, reparented away from the launcher,
    // and its standard descriptors point to /dev/null rather than the parent's pipes.
    expect(() => process.kill(probePid as number, 0)).not.toThrow();
    expect(await parentPidOf(probePid)).not.toBe(result.pid);
    if (process.platform === "linux") {
      const targets = await Promise.all(
        [0, 1, 2].map((fd) => readlink(`/proc/${probePid}/fd/${fd}`)),
      );
      expect(targets).toEqual(["/dev/null", "/dev/null", "/dev/null"]);
    }
  },
);

test("plain matter outside an installed home snapshot fails NeedsHome and never guesses", async () => {
  const other = await tempFolder("no-home-matter");
  const result = await runCommand(
    process.execPath,
    [resolve("src/sdk/dist/matter.mjs")],
    cleanEnv({ MATTER_HOME: other }),
  );
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("KIT_UNAVAILABLE");
  expect(result.stderr).toContain("This command needs an installed Matter.");
  expect(result.stderr).toContain("This command has no installed Matter home");
});

test("matter-quark mcp refuses with this home's full matter mcp command, never guesses a home without one, and help omits mcp", async () => {
  const root = await tempFolder("quark-refusal");
  const home = join(root, "Matter Home");
  await mkdir(home);
  const { matterQuark } = await installHomeLaunchers(home);

  const refused = await runCommand(matterQuark, ["mcp"]);
  expect(refused).toEqual({
    code: 1,
    stdout: "",
    stderr: `Use ${launcherLine(home, process.platform)} instead of matter-quark mcp.\n`,
  });

  // Outside any installed home snapshot, it never guesses a home path.
  const withoutHome = await runCommand(process.execPath, [
    resolve("src/sdk/dist/matter-quark.mjs"),
    "mcp",
  ]);
  expect(withoutHome).toEqual({
    code: 1,
    stdout: "",
    stderr: "Use <home>/bin/matter mcp instead of matter-quark mcp.\n",
  });

  const help = await runCommand(matterQuark, ["--help"]);
  expect(help.code).toBe(0);
  expect(help.stdout).not.toContain("mcp");
});

test("matter --help exits 0, unknown subcommands and extra arguments print usage to stderr and exit 1, and wrong MATTER_HOME fails", async () => {
  const home = await tempFolder("matter-cli");
  const other = await tempFolder("other-home");
  const { matter } = await installHomeLaunchers(home);

  expect(await runCommand(matter, ["--help"])).toEqual({
    code: 0,
    stdout: "Usage: matter | matter mcp\n",
    stderr: "",
  });
  expect(await runCommand(matter, ["-h"])).toEqual({
    code: 0,
    stdout: "Usage: matter | matter mcp\n",
    stderr: "",
  });
  expect(await runCommand(matter, ["mcp", "--help"])).toEqual({
    code: 0,
    stdout: "Usage: matter | matter mcp\n",
    stderr: "",
  });
  expect(await runCommand(matter, ["unknown"])).toEqual({
    code: 1,
    stdout: "",
    stderr: "Usage: matter | matter mcp\n",
  });
  expect(await runCommand(matter, ["mcp", "extra"])).toEqual({
    code: 1,
    stdout: "",
    stderr: "Usage: matter | matter mcp\n",
  });
  expect(await runCommand(matter, [""])).toEqual({
    code: 1,
    stdout: "",
    stderr: "Usage: matter | matter mcp\n",
  });

  const mismatch = await runCommand(matter, ["mcp"], cleanEnv({ MATTER_HOME: other }));
  expect(mismatch.code).toBe(1);
  expect(mismatch.stderr).toContain("KIT_HOME_MISMATCH");
  expect(mismatch.stderr).toContain("use that home's bin/matter, or unset MATTER_HOME");
  expect(mismatch.stderr).not.toContain("matter-quark");
});
