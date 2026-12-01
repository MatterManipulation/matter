// A packaged Matter as the A to B rehearsal (`scripts/rehearse-update.mjs`)
// drives it: started on a home of its own with Chromium's debugging port on
// 127.0.0.1, its pages read and pictured over that port, its tools called
// through its endpoint as an agent calls them, its server's process found,
// and asked to quit as a person's quit does, over that DevTools connection,
// which works with no desktop, as over ssh on Windows. It stops only a Matter
// running from the rehearsal's own copy of the app, which it started or which
// that Matter opened again by itself, each by its ID and only while it is
// still that program.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { beginSession } from "../src/sdk/build/mcp-bridge.ts";
import { LAYOUTS } from "./app-layout.mjs";
import { namespacesRestricted } from "./linux-sandbox.mjs";
import { askMatterToQuit } from "./quit-matter.ts";

const windows = process.platform === "win32";
const layout = LAYOUTS[process.platform];

/** Waits for `check` to answer something other than undefined or false. */
export async function waitFor(check, what, ms = 60_000, every = 100) {
  const deadline = Date.now() + ms;
  for (;;) {
    const answer = await check();
    if (answer !== undefined && answer !== false) return answer;
    if (Date.now() > deadline) throw new Error(`Timed out after ${ms / 1000} s: ${what}`);
    await delay(every);
  }
}

export async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

/** The app's executable inside its folder. */
export const executableOf = (app) => join(app, layout.executable);

/** The executable's own path as Windows names a running process's image:
 * long names, compared without case. */
const imageOf = (path) => realpathSync.native(path).toLowerCase();

/**
 * Running processes: each one's ID, its parent's, its command line and, on
 * Windows, the path of its image. On Windows only the processes of `name`,
 * the app's executable: a process Matter opened again by itself names its
 * path as Windows spells it, which may differ from how it was started (a
 * short 8.3 name, another case), so it is told by its image.
 */
function processes(name) {
  if (windows) {
    const filter = name ? ` -Filter "Name = '${name.replaceAll("'", "''")}'"` : "";
    const listed = execFileSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process${filter} | Select-Object ProcessId,ParentProcessId,CommandLine,ExecutablePath)`,
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(listed).map((each) => ({
      pid: each.ProcessId,
      ppid: each.ParentProcessId,
      command: each.CommandLine ?? "",
      image: (each.ExecutablePath ?? "").toLowerCase(),
    }));
  }
  return execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}

/** Whether a process runs `exe`, the rehearsal's own copy of the app. */
const runs = (each, exe) =>
  windows ? each.image === imageOf(exe) : each.command.replace(/^"/, "").startsWith(exe);

/** Matter's main processes running this app's executable: the rehearsal's own
 * copy, inside its work folder, which nothing else runs. Each with the
 * DevTools port it was started with, which one that opened again keeps. */
export function mainsOf(app) {
  const exe = executableOf(app);
  const all = processes(basename(exe));
  const mains = all.filter((each) => runs(each, exe));
  // Chromium's helpers run the same executable: a main's parent isn't one.
  const ids = new Set(mains.map((each) => each.pid));
  return mains
    .filter((each) => !ids.has(each.ppid) && !/--type=/.test(each.command))
    .map((each) => ({ ...each, port: portOf(each.command) }));
}

/** The server's process a main forked, if it runs: on Windows, as on
 * macOS, it runs on the app's own executable as Node. */
export const serverOf = (app, main) =>
  processes(basename(executableOf(app))).find(
    (each) => each.ppid === main && each.command.includes("server-process.mjs"),
  );

/**
 * Starts the app on `home`, Chromium's debugging port on `port`, with `env`
 * added: what it prints goes to `log`. Returns the child.
 */
export function launch(app, { home, port, env = {}, log, scratch }) {
  const args = [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1"];
  if (process.platform === "linux" && namespacesRestricted()) args.push("--no-sandbox");
  const child = spawn(executableOf(app), args, {
    cwd: scratch,
    // The machine's shell startup files and the person's own folder stay out of it.
    env: {
      ...process.env,
      MATTER_HOME: home,
      ...(windows ? {} : { SHELL: "/bin/sh", HOME: scratch }),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk) => void appendFile(log, chunk);
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  return child;
}

/** The DevTools port a Matter was started with, read from its own command
 * line, which a Matter that opened again by itself keeps. */
const portOf = (command) => {
  const port = command.match(/--remote-debugging-port=(\d+)/)?.[1];
  return port === undefined ? undefined : Number(port);
};

/** How long a Matter asked to quit may take: its server's own stop is
 * bounded at 30 s (`STOP_BOUND`), and a slow machine takes its time. */
const QUIT_MS = 90_000;

/** Asks Matter's main process `pid` to quit as a person's quit does, over the
 * DevTools port it was started with (`askMatterToQuit`), then waits for it to
 * be gone; throws if it isn't. Only while it is still this app's main: a
 * Matter that opens again takes the same port once `pid` is gone, and a quit
 * meant for `pid` never reaches it. */
export async function quit(app, pid, ms = QUIT_MS) {
  const main = mainsOf(app).find((each) => each.pid === pid);
  if (!main) return;
  const stillRunning = () => mainsOf(app).some((each) => each.pid === pid);
  let how;
  try {
    how = await askMatterToQuit({ pid, port: main.port, stillRunning });
  } catch (error) {
    if (stillRunning()) throw error;
    return;
  }
  if (how === "system" && main.port !== undefined)
    console.log(
      `  Matter (${pid}) didn't answer on its DevTools port: asked it to quit the system's way`,
    );
  await waitFor(() => !stillRunning(), `Matter (${pid}) to quit`, ms, 500);
}

/** Ends this app's main process `pid` by force, by its ID, with what it
 * started (`taskkill /F /T` on Windows, SIGKILL elsewhere), then waits for it
 * to be gone: only for a box the run needs closed where asking couldn't.
 * Answers whether it ended one: false when `pid` was gone already, as a
 * Matter that quit late leaves nothing to stop. */
export async function forceEnd(app, pid) {
  const running = () => mainsOf(app).some((each) => each.pid === pid);
  if (!running()) return false;
  try {
    if (windows) execFileSync("taskkill", ["/F", "/T", "/PID", String(pid)]);
    else process.kill(pid, "SIGKILL");
  } catch (error) {
    if (!running()) return false;
    throw error;
  }
  await waitFor(() => !running(), `Matter (${pid}) to end`, 30_000, 500);
  return true;
}

/** Ends a process outright, by its ID, only while it is `expected` (its command line holds it). */
export function kill(pid, expected) {
  const now = processes().find((each) => each.pid === pid);
  if (!now?.command.includes(expected)) return false;
  if (windows) execFileSync("taskkill", ["/F", "/PID", String(pid)]);
  else process.kill(pid, "SIGKILL");
  return true;
}

/** The pages Chromium shows, over its debugging port; none while it doesn't answer. */
export const pagesOf = (port) =>
  fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) })
    .then((response) => response.json())
    .catch(() => []);

/** One DevTools call to a page, over its WebSocket. */
async function devtools(page, method, params = {}) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((open, failed) => {
    socket.onopen = open;
    socket.onerror = () => failed(new Error(`DevTools of ${page.url} didn't open`));
  });
  try {
    const answer = new Promise((done, failed) => {
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        if (message.error) failed(new Error(`${method}: ${message.error.message}`));
        else done(message.result);
      };
    });
    socket.send(JSON.stringify({ id: 1, method, params }));
    return await Promise.race([
      answer,
      delay(15_000).then(() => {
        throw new Error(`${method} didn't answer`);
      }),
    ]);
  } finally {
    socket.close();
  }
}

/** What a page's script answers for `expression` (awaited, by value). */
export async function evaluate(page, expression) {
  const { result, exceptionDetails } = await devtools(page, "Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.text}`);
  return result.value;
}

/** A key pressed in a page as the person's keyboard presses it, with
 * `modifiers` as DevTools counts them (Ctrl 2, Meta 4). */
export async function press(page, { key, code, keyCode }, modifiers = 0) {
  for (const type of ["rawKeyDown", "keyUp"])
    await devtools(page, "Input.dispatchKeyEvent", {
      type,
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
}

/** A picture of a page as Chromium draws it, the means `capturePage` uses,
 * into `file`; none where Chromium draws nothing to picture, as for windows on
 * a desktop nobody sees (a Windows session reached over ssh). */
export async function picture(page, file) {
  try {
    const { data } = await devtools(page, "Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
    return file;
  } catch {
    return undefined;
  }
}

/** The X display of the rehearsal's own, once `ownDisplay` made it. */
let ownX;

/** On Linux, an X display of the rehearsal's own (Xvfb, no TCP) that every
 * Matter it starts draws on and that its pictures are taken from: never the
 * person's. Elsewhere Matter shows on the system's screen, and nothing is
 * pictured but its pages. Answers how to end it. */
export async function ownDisplay() {
  if (process.platform !== "linux") return async () => {};
  const server = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", "1280x1024x24", "-noreset", "-nolisten", "tcp"],
    { ...groupLeader, stdio: ["ignore", "ignore", "pipe", "pipe"] },
  );
  const group = groupOf(server);
  let said = "";
  server.stderr.on("data", (chunk) => {
    said += chunk;
  });
  ownX = await new Promise((named, failed) => {
    let number = "";
    server.stdio[3].on("data", (chunk) => {
      number += chunk;
      if (number.includes("\n")) named(`:${number.trim()}`);
    });
    server.once("error", failed);
    server.once("exit", (code) =>
      failed(new Error(`Xvfb ended (${code}) before it named its display: ${said}`)),
    );
  });
  process.env.DISPLAY = ownX;
  return () => group.kill();
}

/** A picture of the rehearsal's own X display, a system box among what it
 * shows, into `file`; none without that display or without ffmpeg. */
export function screen(file) {
  if (!ownX) return undefined;
  try {
    execFileSync(
      "ffmpeg",
      ["-loglevel", "error", "-y", "-f", "x11grab", "-i", ownX, "-frames:v", "1", file],
      {
        stdio: "ignore",
      },
    );
    return file;
  } catch {
    return undefined;
  }
}

/** One of Matter's tools, called through its endpoint as an agent calls it. */
export async function tool(home, name, args = {}) {
  const { url } = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
  const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const session = await Effect.runPromise(beginSession({ url, token }));
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-session-id": session,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  const body = text.startsWith("event:")
    ? (text.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5)
    : text;
  const { result } = JSON.parse(body);
  if (!result || result.isError) throw new Error(`${name} failed: ${body}`);
  return result.content;
}

/** Waits until Matter's window shows and its endpoint answers; then what its
 * update row says, in Settings → General's words. */
export async function opened(port, home, child, ms = 120_000) {
  return waitFor(
    async () => {
      if (child && child.exitCode !== null)
        throw new Error(`Matter exited (${child.exitCode}) while starting`);
      const pages = await pagesOf(port);
      if (!pages.some((page) => page.url === "app://matter/index.html")) return undefined;
      if (!existsSync(join(home, "mcp.json"))) return undefined;
      try {
        const [said] = await tool(home, "matter_computers");
        return JSON.parse(said.text).updates ?? said.text;
      } catch {
        return undefined;
      }
    },
    "Matter's window and endpoint",
    ms,
    250,
  );
}

/** Matter's own window's page. */
export const mainPage = async (port) =>
  (await pagesOf(port)).find((page) => page.url === "app://matter/index.html");
