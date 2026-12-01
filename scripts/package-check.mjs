// Checks a packaged Matter the way someone without a checkout uses it: a
// copy outside the checkout, a fresh home, the starter copied from the
// workshop the app made, tested there and built and installed through Matter's
// endpoint against the app's own packages, then a clean quit.
//   node scripts/package-check.mjs [the app's folder in release/]
import assert from "node:assert/strict";
import { execFileSync, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { startHome } from "../src/home/home-format.ts";
import { processRecords } from "../src/home/processes.ts";
import { isGenerated } from "../src/sdk/build/generated.ts";
import { QUARK_TEST_TIMEOUT_MS } from "../src/sdk/build/test-target.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { fileCause, portable, removeTree } from "../src/sdk/files.ts";
import { builtApp, thisMachine } from "./app-layout.mjs";
import { checkMatterNotices } from "./build-steps.mjs";
import { claudeSdkIn } from "./claude-sdk-absent.mjs";
import { namespacesRestricted } from "./linux-sandbox.mjs";
import {
  endpointCaller,
  installFolder,
  installRefusedWithoutKit,
  kitReady,
  shippedQuarks,
  starterAnswers,
} from "./package-check-reads.ts";
import { askMatterToQuit } from "./quit-matter.ts";
import { serverAloneStart } from "./server-alone.ts";

const root = resolve(import.meta.dirname, "..");
const machine = thisMachine();
const built = resolve(process.argv[2] ?? builtApp(join(root, "release"), machine));
// Real, so the links followed inside it compare to it: /var is itself a link.
const scratch = await realpath(await mkdtemp(join(tmpdir(), "matter-package-check-")));
const mac = machine.platform === "darwin";
const windows = machine.platform === "win32";
const app = join(scratch, machine.layout.folder);
const files = join(app, machine.layout.files);
const home = join(scratch, "home");

/** Every file under a folder, relative to it. */
async function filesIn(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort();
}

/** Each home's caller of its Matter's tools, as the check calls them
 * (`scripts/package-check-reads.ts`): one session at its endpoint each. */
const callers = new Map();
async function callerOf(selectedHome = home) {
  if (!callers.has(selectedHome)) {
    const { url } = JSON.parse(await readFile(join(selectedHome, "mcp.json"), "utf8"));
    const token = (await readFile(join(selectedHome, "mcp-token"), "utf8")).trim();
    callers.set(selectedHome, endpointCaller({ url, token }));
  }
  return callers.get(selectedHome);
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

let child;
/** The server's program, started alone from the app. */
let server;
let output = "";
/** Whether the check failed already: then that failure is the one it ends with. */
let failed = false;

/** Ends what a Matter that was killed left running, as its home's records
 * list them, such as the kit it was still unpacking, which would write on
 * into the folder removed next: each one still running since its recorded
 * start, as Matter's own next start ends it, never another process that has
 * its ID since. Says each it couldn't end or identify, or why the records
 * couldn't be read. */
async function endRecorded(selectedHome) {
  const said = (failure) =>
    `${selectedHome}: ${failure instanceof Error ? failure.message : String(failure)}`;
  try {
    return (await processRecords(selectedHome).reap()).map(said);
  } catch (error) {
    return [said(error)];
  }
}

/** How long the check's Matter may take to quit once asked: its server's own
 * stop is bounded at 30 s (`STOP_BOUND`, `src/server/server-start.ts`), and the
 * shell ends after it. */
const QUIT_BOUND_MS = 45_000;

/** Asks the check's own Matter, started with DevTools on `port`, to quit as
 * a person's quit does (`askMatterToQuit`), with or without a desktop: never
 * by force, as a Matter that only ends by force fails the check. Only while
 * it is still the script's live child: the ID of one that exited may be
 * another program's by now. */
async function askToQuit(child, port) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const how = await askMatterToQuit({ pid: child.pid, port });
  console.log(
    how === "devtools"
      ? "Asked Matter to quit over its DevTools connection."
      : "Matter's DevTools connection didn't answer: asked it to quit the system's way.",
  );
}
try {
  // Outside the checkout, as it is on anyone else's machine.
  if (mac) execFileSync("ditto", [built, app]);
  else await cp(built, app, { recursive: true, verbatimSymlinks: true });
  // Sealed whole on a Mac.
  if (mac) execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
  // No link leads out of it.
  for (const entry of await readdir(app, { recursive: true, withFileTypes: true }))
    if (entry.isSymbolicLink()) {
      const target = await realpath(join(entry.parentPath, entry.name));
      assert.ok(target.startsWith(`${app}${sep}`), `${entry.name} leads out of the app`);
    }
  // Nothing of Claude's SDK, by path, bundle, code or declaration, in the
  // app or its kit: a Matter downloads it as Claude is first used.
  const sdkFound = await claudeSdkIn(app);
  assert.deepEqual(sdkFound, [], `the app holds Claude's SDK:\n${sdkFound.join("\n")}`);
  // Nothing in it names the checkout, as it is, as JSON writes it, or with
  // `/`, as bundlers and file URLs write a Windows path.
  const names = [...new Set([root, JSON.stringify(root).slice(1, -1), portable(root)])].map(
    (name) => Buffer.from(name),
  );
  const naming = [];
  for (const file of await filesIn(files)) {
    const bytes = await readFile(join(files, file));
    if (names.some((name) => bytes.includes(name))) naming.push(file);
  }
  assert.deepEqual(naming, [], `files name the checkout:\n${naming.join("\n")}`);

  // What a quark build needs is there whole.
  const manifest = JSON.parse(await readFile(join(files, "package.json"), "utf8"));
  for (const name of Object.keys(manifest.dependencies))
    assert.ok(existsSync(join(files, "node_modules", name, "package.json")), `${name} is missing`);
  assert.deepEqual(
    await filesIn(join(files, "templates")),
    (await filesIn(join(root, "templates"))).filter((file) => !file.split(sep).some(isGenerated)),
    "the templates aren't whole",
  );
  assert.deepEqual(
    await filesIn(join(files, "quarks")),
    (await filesIn(join(root, "quarks"))).filter(
      (file) => !relative(root, file).split(sep).some(isGenerated),
    ),
    "the preinstalled quarks' source isn't whole",
  );
  // TypeScript's compiler and the declarations it checks with are in the lib
  // folder of this machine's package, found from TypeScript's own as it finds it.
  const compiler = async (packages) =>
    join(
      dirname(
        createRequire(await realpath(join(packages, "typescript/package.json"))).resolve(
          `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
        ),
      ),
      "lib",
    );
  assert.deepEqual(
    await filesIn(await compiler(join(files, "node_modules"))),
    await filesIn(await compiler(join(root, "node_modules"))),
    "TypeScript's compiler isn't whole",
  );
  assert.ok(existsSync(join(files, "artifacts/kit/kit.json")), "the kit isn't there");
  await checkMatterNotices(files);
  assert.ok(existsSync(join(files, "LICENSE")), "LICENSE is missing from the packaged app");
  // What THIRD-PARTY-NOTICES.md points to for the packages that ship no licence text.
  assert.ok(
    existsSync(join(files, "third-party-licences")),
    "the supplied licence texts aren't there",
  );
  // A separate file mapping keeps the preinstalled packages' native dependencies
  // and contracts whole, rather than applying the app's node_modules and
  // declaration filters.
  const preinstalled = join("dist", "preinstalled");
  assert.deepEqual(
    await filesIn(join(files, preinstalled)),
    await filesIn(join(root, preinstalled)),
    "the preinstalled quarks aren't whole",
  );
  for (const file of await filesIn(join(root, preinstalled)))
    assert.deepEqual(
      await readFile(join(files, preinstalled, file)),
      await readFile(join(root, preinstalled, file)),
      `the preinstalled file changed: ${file}`,
    );
  const target = `${machine.platform}-${machine.arch}`;
  const esbuild = windows ? "esbuild.exe" : "bin/esbuild";
  assert.ok((await lstat(join(files, `node_modules/@esbuild/${target}/${esbuild}`))).isFile());
  // Dictation's engine carries the speech library this machine installed,
  // where one exists for it (none does for Windows on Arm). pnpm keeps it
  // beside the binding rather than at the top, so it is found from there.
  const binding = fileURLToPath(import.meta.resolve("transcribe-cpp"));
  const { optionalDependencies = {} } = JSON.parse(
    await readFile(join(dirname(binding), "..", "package.json"), "utf8"),
  );
  for (const library of Object.keys(optionalDependencies)) {
    try {
      createRequire(binding).resolve(`${library}/package.json`);
    } catch {
      continue;
    }
    assert.ok(
      (await lstat(join(files, `node_modules/${library}/package.json`))).isFile(),
      `the app lacks dictation's speech library ${library}`,
    );
  }

  // The server's program runs from the app on the app's binary as Node, as
  // the shell forks it, its packages the app's own: on a fresh home it
  // answers that it listens, and stops in order once its channel closes.
  const serverHome = join(scratch, "server-home");
  await mkdir(serverHome);
  server = fork(
    join(files, "dist", "desktop", "server-process.mjs"),
    [
      JSON.stringify(
        serverAloneStart({
          home: serverHome,
          root: files,
          node: join(app, machine.layout.executable),
          version: manifest.version,
        }),
      ),
    ],
    {
      execPath: join(app, machine.layout.executable),
      execArgv: [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const serverExit = once(server, "exit");
  const kept = (chunk) => {
    output = (output + chunk.toString()).slice(-32_768);
  };
  server.stdout.on("data", kept);
  server.stderr.on("data", kept);
  const [said] = await Promise.race([
    once(server, "message"),
    serverExit.then(() => {
      throw new Error("The server's program exited before it listened");
    }),
    delay(60_000).then(() => {
      throw new Error("The server's program didn't listen");
    }),
  ]);
  assert.equal(said.type, "listening", `The server's program said ${JSON.stringify(said)}`);
  server.disconnect();
  assert.deepEqual(await serverExit, [0, null], "The server's program didn't stop in order");
  assert.deepEqual(JSON.parse(await readFile(join(serverHome, "processes.json"), "utf8")), []);
  output = "";

  // It starts, on a fresh home, its window loaded. Where the system keeps apps
  // from user namespaces, no AppArmor profile names this scratch copy, so it
  // runs without Chromium's sandbox; it runs nothing but Matter's starter.
  const port = await freePort();
  const args = [`--remote-debugging-port=${port}`];
  if (!mac && namespacesRestricted()) args.push("--no-sandbox");
  const started = Date.now();
  child = spawn(join(app, machine.layout.executable), args, {
    cwd: scratch,
    // The build machine's shell startup files stay out of it; Windows reads none.
    env: {
      ...process.env,
      MATTER_HOME: home,
      ...(mac
        ? { SHELL: "/bin/zsh", ZDOTDIR: scratch }
        : windows
          ? {}
          : { SHELL: "/bin/sh", HOME: scratch }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const collect = (chunk) => {
    output = (output + chunk.toString()).slice(-32_768);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const deadline = Date.now() + 60_000;
  for (;;) {
    assert.equal(child.exitCode, null, "Matter exited while starting");
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((response) => response.json())
      .catch(() => []);
    const window = pages.some((page) => page.url === "app://matter/index.html");
    if (window && existsSync(join(home, "mcp.json"))) break;
    assert.ok(Date.now() < deadline, "Matter's window or endpoint didn't come up");
    await delay(250);
  }

  // The quarks it comes with run, installed from Matter itself.
  const shipped = JSON.parse(await readFile(join(files, "dist/preinstalled/index.json"), "utf8"));
  for (const deadline = Date.now() + 30_000; ; ) {
    const said = await shippedQuarks(await callerOf(), shipped, Date.now() < deadline);
    if (said === "ready") break;
    await delay(250);
  }

  // The starter, as an agent copies it from the workshop the app made, type-checks
  // and passes its test there on the app's own Node, then builds against the
  // app's packages and runs.
  const workshop = join(home, "workshop");
  const quark = join(workshop, "check");
  // The workshop is made from the kit, which a first start prepares behind
  // the window, as long as the disk takes: Matter says how its tools for
  // building stand (its `kit`, preparing until the workshop is made too, gone
  // once ready) and why the workshop isn't ready, as an agent reads them, and
  // the check waits on that. A slow disk is the time it prints.
  for (;;) {
    if (await kitReady(await callerOf())) break;
    // A backstop for a start that hangs, never a measure of the machine's speed.
    assert.ok(
      Date.now() - started < 15 * 60_000,
      "Matter's tools for building weren't ready in 15 minutes",
    );
    await delay(1_000);
  }
  console.log(
    `The workshop was ready ${Math.round((Date.now() - started) / 1000)} s after Matter started.`,
  );
  assert.ok(
    existsSync(join(workshop, "node_modules", ".bin")),
    "Matter says its tools are ready, but the workshop has no node_modules/.bin",
  );
  assert.deepEqual(
    (await readdir(join(home, "bin"))).sort(),
    windows
      ? ["matter", "matter-quark", "matter-quark.cmd", "matter.cmd"]
      : ["matter", "matter-quark"],
  );
  const nodeIdentity = [
    "-p",
    "JSON.stringify([process.execPath, process.versions.electron ?? null])",
  ];
  const inheritedNode = execFileSync("node", nodeIdentity, { encoding: "utf8" });
  const publicNode = execFileSync("node", nodeIdentity, {
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(home, "bin")}${windows ? ";" : ":"}${process.env.PATH}` },
  });
  assert.equal(
    publicNode,
    inheritedNode,
    "adding matter-quark to PATH changed another project's Node",
  );
  await cp(join(workshop, "examples", "starter"), quark, { recursive: true });
  for (const file of await filesIn(quark)) {
    const path = join(quark, file);
    const text = await readFile(path, "utf8");
    if (text.includes("starter")) await writeFile(path, text.replaceAll("starter", "check"));
  }
  const tool = (name, args, env = process.env) => {
    const launcher = join(workshop, "node_modules", ".bin", windows ? `${name}.cmd` : name);
    const [file, line, options] = commandLine(launcher, args);
    execFileSync(file, line, {
      ...options,
      cwd: workshop,
      env: { ...env, MATTER_HOME: home },
      stdio: "pipe",
    });
  };
  tool("tsc", ["-p", "check"]);
  // As `matter-quark test` runs a quark's tests: runQuark builds and starts it.
  tool("vitest", [
    "run",
    "check",
    `--testTimeout=${QUARK_TEST_TIMEOUT_MS}`,
    `--hookTimeout=${QUARK_TEST_TIMEOUT_MS}`,
  ]);
  // A package of its own, as a native module is: added with the workshop's
  // npm with no Node or npm of the person's on PATH, its install script
  // approved and run as a native's build runs, on the app's own Node, found
  // as `node`. Installing the quark then runs the app's own npm, and the
  // quark's package carries what that script built.
  const greeting = join(quark, "vendor", "greeting");
  await mkdir(greeting, { recursive: true });
  await writeFile(
    join(greeting, "package.json"),
    JSON.stringify({
      name: "greeting",
      version: "1.0.0",
      main: "index.js",
      scripts: { install: "node build.js" },
    }),
  );
  await writeFile(
    join(greeting, "build.js"),
    // As a native's build leaves its compiled addon, which keeps it out of the bundle.
    'const fs = require("node:fs");\nfs.writeFileSync("built.json", JSON.stringify(process.versions.electron ?? null));\nfs.writeFileSync("greeting.node", "");\n',
  );
  await writeFile(join(greeting, "index.js"), 'exports.word = "Hello";\n');
  await writeFile(join(greeting, "index.d.ts"), "export declare const word: string;\n");
  const bare = {
    ...process.env,
    PATH: windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/usr/bin:/bin",
  };
  tool("npm", ["install", "--prefix", "check", "--no-audit", "--no-fund", greeting], bare);
  tool("npm", ["approve-scripts", "--prefix", "check", "greeting"], bare);
  // Exercise Matter's npm ci instead of reusing this completed install.
  await Effect.runPromise(
    removeTree(join(quark, "node_modules")).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  await Effect.runPromise(
    removeTree(join(greeting, "built.json")).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  // Kept out of its bundle by its compiled addon: its package carries it.
  const backend = join(quark, "src", "index.ts");
  await writeFile(
    backend,
    `import { word } from "greeting";\nvoid word;\n${await readFile(backend, "utf8")}`,
  );
  await installFolder(await callerOf(), quark);
  const carried = JSON.parse(await readFile(join(home, "installed.json"), "utf8")).check.hash;
  const buildOutput = join(home, "packages", carried, "node_modules", "greeting", "built.json");
  // What only the app's Node, Electron's, writes: its Electron version.
  assert.match(
    String(JSON.parse(await readFile(buildOutput, "utf8"))),
    /^\d+\.\d+\.\d+/,
    "the install script didn't run on the app's Node",
  );
  await starterAnswers(await callerOf());

  // And it quits cleanly, leaving nothing running: asked as a person's quit
  // does, over its DevTools connection, which a session with no desktop keeps.
  await askToQuit(child, port);
  const [code] = await Promise.race([
    exited,
    delay(QUIT_BOUND_MS).then(() => {
      throw new Error("Matter didn't quit");
    }),
  ]);
  assert.equal(code, 0, "Matter's quit failed");
  assert.deepEqual(JSON.parse(await readFile(join(home, "processes.json"), "utf8")), []);

  // The packaged home's `matter` launcher prints usage on --help and starts the
  // MCP bridge when no Matter is running on that home.
  const matterBin = join(home, "bin", windows ? "matter.cmd" : "matter");
  const [helpFile, helpLine, helpOptions] = commandLine(matterBin, ["--help"]);
  const helpOut = execFileSync(helpFile, helpLine, {
    ...helpOptions,
    encoding: "utf8",
    env: { ...process.env, MATTER_HOME: home },
  });
  assert.equal(helpOut.trim(), "Usage: matter | matter mcp");
  const [mcpFile, mcpLine, mcpOptions] = commandLine(matterBin, ["mcp"]);
  const bridge = spawn(mcpFile, mcpLine, {
    ...mcpOptions,
    env: { ...process.env, MATTER_HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const bridgeExit = once(bridge, "exit");
    const bridgeErr = [];
    bridge.stderr.on("data", (chunk) => bridgeErr.push(chunk.toString("utf8")));
    const line = new Promise((resolve, reject) => {
      let text = "";
      bridge.stdout.on("data", (chunk) => {
        text += chunk.toString("utf8");
        const end = text.indexOf("\n");
        if (end >= 0) resolve(text.slice(0, end));
      });
      bridgeExit.then(([exitCode]) =>
        reject(
          new Error(`matter mcp exited (${exitCode}) before answering: ${bridgeErr.join("")}`),
        ),
      );
    });
    bridge.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    const answer = JSON.parse(
      await Promise.race([
        line,
        delay(20_000).then(() => {
          throw new Error(`matter mcp didn't answer: ${bridgeErr.join("")}`);
        }),
      ]),
    );
    assert.equal(answer.id, 1);
    assert.equal(answer.error?.code, -32000);
    assert.match(answer.error?.message ?? "", /Matter isn't running/);
    bridge.stdin.end();
    const [bridgeCode] = await Promise.race([
      bridgeExit,
      delay(20_000).then(() => {
        throw new Error("matter mcp didn't exit after stdin ended");
      }),
    ]);
    assert.equal(bridgeCode, 0, `matter mcp exited with ${bridgeCode}: ${bridgeErr.join("")}`);
  } finally {
    if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill("SIGKILL");
  }

  // A kit that cannot be prepared fails builds, never the window or endpoint.
  // The selected link is deliberately refused, and its target stays untouched.
  const failedHome = join(scratch, "failed-home");
  const untouched = join(scratch, "not-a-kit");
  startHome(failedHome);
  await mkdir(untouched);
  await writeFile(join(untouched, "mine"), "untouched");
  await symlink(untouched, join(failedHome, "kit"), windows ? "junction" : "dir");
  const failedPort = await freePort();
  const failedArgs = [`--remote-debugging-port=${failedPort}`];
  if (!mac && namespacesRestricted()) failedArgs.push("--no-sandbox");
  child = spawn(join(app, machine.layout.executable), failedArgs, {
    cwd: scratch,
    env: { ...process.env, MATTER_HOME: failedHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const failedExit = once(child, "exit");
  output = "";
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  for (const deadline = Date.now() + 60_000; ; ) {
    assert.equal(child.exitCode, null, "a bad kit stopped Matter");
    const pages = await fetch(`http://127.0.0.1:${failedPort}/json/list`)
      .then((response) => response.json())
      .catch(() => []);
    if (
      pages.some((page) => page.url === "app://matter/index.html") &&
      existsSync(join(failedHome, "mcp.json"))
    )
      break;
    assert.ok(Date.now() < deadline, "a bad kit prevented Matter's window or endpoint");
    await delay(250);
  }
  await installRefusedWithoutKit(await callerOf(failedHome), quark);
  assert.equal(child.exitCode, null, "a failed install stopped Matter");
  assert.equal(await readFile(join(untouched, "mine"), "utf8"), "untouched");
  await askToQuit(child, failedPort);
  await Promise.race([
    failedExit,
    delay(QUIT_BOUND_MS).then(() => {
      throw new Error("Matter with a bad kit didn't quit");
    }),
  ]);
  console.log(
    `Matter for ${machine.platform}-${machine.arch}: relocated, preserves the shell's Node, tests and installs with its kit, quits; an unavailable kit leaves Matter running and fails installs with KIT_UNAVAILABLE.`,
  );
} catch (error) {
  failed = true;
  if (output) console.error(output);
  // Each Matter's own log, the shell's lines among them (a start that failed,
  // with its stack), says what it did behind its window, and goes with the folder.
  for (const [which, selected] of [
    ["Matter's", home],
    ["The bad kit's Matter's", join(scratch, "failed-home")],
  ]) {
    const log = await readFile(join(selected, "logs", "_matter.log"), "utf8").catch(() => "");
    if (log) console.error(`${which} log ends:\n${log.slice(-16_384)}`);
  }
  throw error;
} finally {
  // Its files stay open until it has ended.
  const running = child?.exitCode === null && child.signalCode === null;
  if (running) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
  if (server?.exitCode === null && server.signalCode === null) {
    server.kill("SIGKILL");
    await once(server, "exit");
  }
  const left = [];
  for (const selected of [home, join(scratch, "failed-home"), join(scratch, "server-home")])
    left.push(...(await endRecorded(selected)));
  if (left.length) {
    // Its folder stays, records and all, for whoever looks next.
    const said = `The check's Matters left what it couldn't end or identify; ${scratch} stays:\n${left.join("\n")}`;
    console.error(said);
    // Failed, whether or not the check itself had: package.mjs reads the exit.
    process.exitCode = 1;
  } else
    await Effect.runPromise(
      removeTree(scratch).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ).catch((removal) => {
      // A failed check says why it failed, not that its folder stayed.
      if (!failed) throw removal;
      console.error(`The check's folder couldn't be removed: ${removal.message}`);
    });
}
