// Matter as it starts: the built app's own entry (`pnpm build`) on a home of
// the test's own, its real main and its real page. The shell reaches the
// server as its desk over the door's socket. The page is let in at the door
// by its ticket, draws from the snapshot, does again after a reload and a
// fast double reload, hears a push and answers it with a request; a look
// changed after start paints the window; a quit hides the window before
// Matter ends, ends everything and logs nothing. The server runs in a
// process of its own: with the shell killed, it stops in order, and the next
// start opens the home. A window resized, then quit, opens again at that
// size. It waits on events alone: a line, a target, a mutation, a resize, an
// output's close.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readlink, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Duration from "effect/Duration";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { APP_SERVED } from "../src/contract/start.ts";
import { isRecorded, procProcess, seen, startTime } from "../src/home/processes.ts";
import { hasExited } from "../src/proc-stat.ts";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { fileUrl } from "../src/sdk/disk.ts";
import { STOP_BOUND } from "../src/server/server-start.ts";
import { DRAWN, devtools } from "./devtools.ts";
import { outsideSession } from "./outside-session.ts";
import { tempFolder } from "./temp-folder.ts";

const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
/** The app's own entry, `main` in package.json, as `pnpm build` leaves it. */
const entry = resolve("dist/desktop/boot.cjs");
const run = promisify(execFile);
/** A macOS runner GitHub hosts: what a window does there differs from one
 * runner to the next (docs/not-done.md). */
const hostedMac = process.platform === "darwin" && process.env.CI === "true";

/** The built app started on `home`, its own HOME `scratch`, and Matter's
 * page as DevTools reach it once its window shows it: `said` is what it wrote
 * to stderr, `exited` its exit, `closed` its output's close, which waits for
 * every process that holds it, the server's among them. */
async function launch(home: string, scratch: string) {
  const child = spawn(electron, [...sandbox, "--remote-debugging-port=0", resolve(".")], {
    ...groupLeader,
    stdio: ["ignore", "pipe", "pipe"],
    // The machine's shell startup files and the person's own setup stay out of it.
    env: programEnv(process.env, { MATTER_HOME: home, HOME: scratch, SHELL: "/bin/sh" }),
  });
  child.stdout?.resume();
  const group = groupOf(child);
  const exited = new Promise((ended) => child.once("exit", ended));
  const closed = new Promise((ended) => child.once("close", ended));
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) await group.kill();
  });
  const output = { said: "" };
  const browser = await new Promise<string>((found, failed) => {
    child.stderr?.on("data", (chunk) => {
      output.said += chunk;
      const url = /DevTools listening on (ws:\/\/\S+)/.exec(output.said)?.[1];
      if (url) found(url);
    });
    child.once("exit", (code) => failed(new Error(`Matter ended (${code}): ${output.said}`)));
  });
  const cdp = await devtools(browser);
  onTestFinished(() => cdp.close());
  // Chromium's ProcessSingleton puts a `scoped_dir*` socket folder in TMPDIR
  // and points `<userData>/SingletonSocket` at it; SIGKILL skips its cleanup,
  // and a later start on the same home replaces the symlink, so record it now.
  const singleton = await readlink(join(home, "electron", "SingletonSocket")).catch(
    () => undefined,
  );
  if (singleton && basename(dirname(singleton)).startsWith("scoped_dir")) {
    const folder = dirname(singleton);
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
  }

  // Matter's page, once its window shows it.
  const shown = cdp.until<{ targetInfo: { targetId: string; type: string; url: string } }>(
    "Target.targetInfoChanged",
    ({ targetInfo }) => targetInfo.type === "page" && targetInfo.url === "app://matter/index.html",
  );
  const created = cdp.until<{ targetInfo: { targetId: string; type: string; url: string } }>(
    "Target.targetCreated",
    ({ targetInfo }) => targetInfo.type === "page" && targetInfo.url === "app://matter/index.html",
  );
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { targetInfo } = await Promise.race([shown, created]);
  const { sessionId } = (await cdp.send("Target.attachToTarget", {
    targetId: targetInfo.targetId,
    flatten: true,
  })) as { sessionId: string };
  // The target takes Matter's address as its navigation starts, while it
  // still holds the empty document it opened with, which has no root: wait
  // for Matter's document to commit, unless it already has.
  const committed = cdp.until<{ frame: { parentId?: string; url: string } }>(
    "Page.frameNavigated",
    ({ frame }) => frame.parentId === undefined && frame.url === targetInfo.url,
  );
  await cdp.send("Page.enable", {}, sessionId);
  const { frameTree } = (await cdp.send("Page.getFrameTree", {}, sessionId)) as {
    frameTree: { frame: { url: string } };
  };
  if (frameTree.frame.url !== targetInfo.url) await committed;
  const evaluate = async (expression: string) => {
    const { result, exceptionDetails } = (await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )) as { result: { value: unknown }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
    return result.value;
  };
  // Drawn: Matter, or the failure its first chunk draws, whichever comes.
  const drawn = () => evaluate(DRAWN);
  return {
    child,
    exited,
    closed,
    output,
    cdp,
    target: targetInfo.targetId,
    sessionId,
    evaluate,
    drawn,
  };
}

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "Matter's window starts on the door: its ticket opens one connection, its page draws from the snapshot, and it answers what main pushes it",
  async () => {
    expect(existsSync(entry), "Matter is built: pnpm build").toBe(true);
    const home = await tempFolder("matter-start");
    const scratch = await tempFolder("matter-start-scratch");
    const { child, exited, output, cdp, target, sessionId, evaluate, drawn } = await launch(
      home,
      scratch,
    );
    expect(await drawn()).toEqual({ failed: null, bridged: true, reads: true });

    // What the server holds reaches the page through the shell's forward: a
    // package's file, and a file from the disk by its range.
    const notes = join(scratch, "notes.txt");
    await writeFile(notes, "0123456789");
    expect(
      await evaluate(`(async () => {
        const { quarks } = await window.matter.state();
        const icon = await fetch(quarks.find((quark) => quark.iconUrl).iconUrl);
        const part = await fetch(${JSON.stringify(fileUrl(APP_SERVED.files, notes))}, { headers: { range: "bytes=2-4" } });
        return {
          icon: [icon.status, icon.headers.get("content-type")],
          part: [part.status, part.headers.get("content-range"), await part.text()],
        };
      })()`),
    ).toEqual({
      icon: [200, "image/svg+xml"],
      part: [206, "bytes 2-4/10", "234"],
    });

    // Its ticket was spent by the socket it opened: a second opens nothing.
    expect(
      await evaluate(`window.matterStart.then(({ door, ticket, preload }) => new Promise((done) => {
        const url = new URL(door);
        url.search = new URLSearchParams({ ticket, renderer: preload, preload }).toString();
        const again = new WebSocket(url.href);
        again.onopen = () => done("opened");
        again.onclose = () => done("refused");
      }))`),
    ).toBe("refused");

    // A reload, then a fast double reload: each new document asks for a
    // ticket of its own and ends connected.
    await cdp.send("Page.enable", {}, sessionId);
    // A reload is done when its document committed in the page
    // (`frameNavigated`) and the browser took that commit (`targetInfoChanged`,
    // in either order): until it has, the browser refuses the next reload,
    // "Not attached to an active page".
    const reload = async () => {
      const committed = cdp.until<{ frame: { parentId?: string } }>(
        "Page.frameNavigated",
        ({ frame }) => frame.parentId === undefined,
      );
      const taken = cdp.until<{ targetInfo: { targetId: string } }>(
        "Target.targetInfoChanged",
        (changed) => changed.targetInfo.targetId === target,
      );
      await cdp.send("Page.reload", {}, sessionId);
      await Promise.all([committed, taken]);
    };
    await reload();
    expect(await drawn()).toEqual({ failed: null, bridged: true, reads: true });
    await reload();
    // That document has committed: the next reload replaces it while it starts.
    await reload();
    expect(await drawn()).toEqual({ failed: null, bridged: true, reads: true });

    // An agent asks for Matter's windows: main pushes the request to the
    // page, which answers it with a request of its own.
    const config = JSON.parse(await readFile(join(home, "mcp.json"), "utf8"));
    const token = (await readFile(join(home, "mcp-token"), "utf8")).trim();
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(await outsideSession(config.url, token)),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "matter_windows", arguments: {} },
      }),
    });
    const { result } = (await response.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(result.content[0]?.text ?? "null")).toMatchObject({
      windows: [],
      layout: expect.any(Object),
    });

    // A look changed after start reaches the window: compact zooms its page.
    expect(
      await evaluate(`(async () => {
        const before = window.devicePixelRatio;
        const zoomed = new Promise((done) =>
          matchMedia("(resolution: " + before + "dppx)").addEventListener("change", done, { once: true }),
        );
        const { appearance } = window.matter.appearance.snapshot;
        await window.matter.appearance.save({ ...appearance, density: "compact" });
        await zoomed;
        return Math.round((window.devicePixelRatio / before) * 100) / 100;
      })()`),
    ).toBe(0.9);

    // A signal on Windows ends a process unasked, and the test's own end
    // ends its group: there is no asking Matter to end by one there.
    if (process.platform === "win32") return;
    // Asked to end, Matter quits as it does when the person quits it: its
    // window goes at once, before anything ends, then it ends everything it
    // started, and logs nothing on the way.
    await cdp.send("Runtime.enable", {}, sessionId);
    const hidden = cdp.until<{ args: { value?: unknown }[] }>(
      "Runtime.consoleAPICalled",
      ({ args }) => args[0]?.value === "matter-window-hidden",
    );
    expect(
      await evaluate(`(() => {
        // A page that unloads goes hidden too, after pagehide: that isn't the window going.
        let unloading = false;
        addEventListener("pagehide", () => { unloading = true; });
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden" && !unloading) console.log("matter-window-hidden");
        });
        return document.visibilityState;
      })()`),
    ).toBe("visible");
    const log = join(home, "logs", "_matter.log");
    const logged = () => readFile(log, "utf8").catch(() => "");
    const before = await logged();
    const saidBefore = output.said.length;
    child.kill("SIGTERM");
    // On a hosted macOS runner the page can hear that its window went only
    // after Matter has ended (docs/not-done.md): the order is checked on
    // Linux, and on a Mac outside CI.
    if (!hostedMac)
      expect(await Promise.race([hidden.then(() => "hidden"), exited.then(() => "ended")])).toBe(
        "hidden",
      );
    await exited;
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
    expect(await logged()).toBe(before);
    expect(output.said.slice(saidBefore)).not.toContain("[matter]");
  },
);

/** The process `parent` started on the server's program, by the system's
 * process list. */
async function serverOf(parent: number): Promise<number | undefined> {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,args="], { env: { LC_ALL: "C" } });
  for (const line of stdout.split("\n")) {
    const [pid, ppid, ...args] = line.trim().split(/\s+/);
    if (Number(ppid) === parent && args.some((arg) => arg.endsWith("server-process.mjs")))
      return Number(pid);
  }
  return undefined;
}

/** PF_EXITING in the flags of /proc/<pid>/stat (proc(5), the kernel's
 * `sched.h`): set as a process begins its exit, before it closes its files. */
const PF_EXITING = 0x4;

/** Whether the process that has had `pid` since `started` has ended: none has
 * the ID now, another has, or that one is in its exit, where it runs nothing
 * of its own again and has closed every file it held. A process in its exit
 * stays on the system's list until its parent reaps it, and the server's
 * parent is the system's reaper once its shell is killed: when it does is
 * the system's, on no event a test can wait for. */
async function ended(pid: number, started: string): Promise<boolean> {
  if (process.platform !== "linux") {
    if (!isRecorded({ started }, await seen(pid))) return true;
    // `ps` exits 1 when no process has the ID.
    const { stdout } = await run("ps", ["-o", "stat=", "-p", String(pid)], {
      env: { LC_ALL: "C" },
    }).catch((error: { code?: unknown }) => {
      if (error.code === 1) return { stdout: "" };
      throw error;
    });
    return hasExited(stdout.trim() || undefined, "darwin");
  }
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ESRCH") return undefined;
    throw error;
  });
  if (stat === undefined || procProcess(stat).started !== started) return true;
  const flags = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[6]);
  return (flags & PF_EXITING) !== 0;
}

// A signal on Windows ends a process unasked: there is no asking Matter to
// end by one there.
// Hosted macOS runners give screens of differing sizes, and on some this case
// never finishes (docs/not-done.md): there it runs on Linux, and on a Mac
// outside CI.
test.skipIf(
  (process.platform === "linux" && !process.env.DISPLAY) ||
    process.platform === "win32" ||
    hostedMac,
)("Matter's window opens again at the size it was quit at", async () => {
  expect(existsSync(entry), "Matter is built: pnpm build").toBe(true);
  const home = await tempFolder("matter-place");
  const scratch = await tempFolder("matter-place-scratch");
  const size = "[outerWidth, outerHeight]";
  const first = await launch(home, scratch);
  expect(await first.drawn()).toEqual({ failed: null, bridged: true, reads: true });
  const opened = await first.evaluate(size);
  // The page asks for the window's least size (src/shell/main.ts), and
  // Electron resizes the window itself, as a person's drag does, held to
  // the screen's room. What the window keeps is read once its size has
  // stopped changing: a resize on the way reports sizes it doesn't keep,
  // and a screen may give no other size than the one it opened at.
  const least = [980, 680];
  const kept = await first.evaluate(`new Promise((settled) => {
        let last = "";
        let same = 0;
        const look = () => {
          const now = ${size}.join();
          same = now === last ? same + 1 : 0;
          last = now;
          if (same < 5) setTimeout(look, 100);
          else settled(${size});
        };
        let looking = false;
        const begin = () => {
          if (looking) return;
          looking = true;
          look();
        };
        addEventListener("resize", begin, { once: true });
        setTimeout(begin, 3000);
        resizeTo(${least[0]}, ${least[1]});
      })`);
  // Where the screen had room for another size, the window took the least.
  if (String(opened) !== String(least)) expect(kept, `opened at ${opened}`).toEqual(least);
  first.child.kill("SIGTERM");
  await first.exited;

  const second = await launch(home, scratch);
  expect(await second.drawn()).toEqual({ failed: null, bridged: true, reads: true });
  expect(await second.evaluate(size)).toEqual(kept);
  second.child.kill("SIGTERM");
  await second.exited;
});

// On Windows the shell's job ends the server with it, and the next start
// ends what it left (tests/server-process.test.ts).
test.skipIf((process.platform === "linux" && !process.env.DISPLAY) || process.platform === "win32")(
  "the page draws from a server in a process of its own, which stops in order with everything it started when its shell is killed, and the next start opens the home",
  async () => {
    expect(existsSync(entry), "Matter is built: pnpm build").toBe(true);
    const home = await tempFolder("matter-killed");
    const scratch = await tempFolder("matter-killed-scratch");
    const first = await launch(home, scratch);
    expect(await first.drawn()).toEqual({ failed: null, bridged: true, reads: true });
    const pid = first.child.pid ?? 0;
    const server = await serverOf(pid);
    if (server === undefined) throw new Error("The shell started no server's process");
    expect(server).not.toBe(pid);
    const serverStarted = await startTime(server);
    if (serverStarted === undefined) throw new Error("The server's process isn't running");
    expect(await ended(server, serverStarted)).toBe(false);
    const running: { pid: number; started: string }[] = JSON.parse(
      await readFile(join(home, "processes.json"), "utf8"),
    );
    expect(running.length).toBeGreaterThan(0);

    first.cdp.close();
    const killed = Date.now();
    first.child.kill("SIGKILL");
    await first.closed;
    // The server's own bound on its stop, which its exit kept.
    expect(Date.now() - killed).toBeLessThan(Duration.toMillis(STOP_BOUND));
    // The server held the shell's stdout to its end, so the output's close
    // was its exit.
    expect(await ended(server, serverStarted)).toBe(true);
    for (const record of running) expect(isRecorded(record, await seen(record.pid))).toBe(false);
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);

    const second = await launch(home, scratch);
    expect(await second.drawn()).toEqual({ failed: null, bridged: true, reads: true });
    second.child.kill("SIGTERM");
    await second.exited;
  },
);
