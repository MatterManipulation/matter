import { execFile } from "node:child_process";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { hasExited } from "../src/proc-stat.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { joinedPath, type LoginPath, loginPath } from "../src/server/login-path.ts";
import { pidIn } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const path = (...folders: string[]) => folders.join(delimiter);

test("the login shell's folders come first, then the session's it lacks, each once", () => {
  expect(
    joinedPath(
      path("/home/a/.nvm/bin", "/usr/bin", "/bin"),
      path("/usr/bin", "/home/a/.local/bin", ""),
    ),
  ).toBe(path("/home/a/.nvm/bin", "/usr/bin", "/bin", "/home/a/.local/bin"));
});

const shell = process.env.SHELL;
afterEach(() => {
  if (shell === undefined) delete process.env.SHELL;
  else process.env.SHELL = shell;
});
/** A login shell that runs `script`, as `SHELL`; it gets the command after `-l -i -c`. */
async function fakeShell(home: string, script: string) {
  const file = join(home, "shell");
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  process.env.SHELL = file;
}
/** Asks as Matter does, in a scope of the test's whose end is Matter
 * quitting: `dropped` settles once the ledger has let go of the shell's
 * record, which it does once none of its group runs. Once the test ends,
 * passed or failed, the scope ends as quitting ends it, before its folder goes. */
function ask(
  home: string,
  deadlineMs: number,
  track: (pid: number) => () => void = processRecords(home).track,
) {
  const scope = Effect.runSync(Scope.make());
  const dropped = Effect.runSync(Deferred.make<void>());
  const ledger = ledgerOf((pid) => {
    const forget = track(pid);
    return () => {
      try {
        forget();
      } finally {
        Deferred.doneUnsafe(dropped, Effect.void);
      }
    };
  });
  const asking = Effect.runFork(
    loginPath(deadlineMs).pipe(Scope.provide(scope), Effect.provideService(ProcessLedger, ledger)),
  );
  // Quitting interrupts what is still asked, then ends what it started.
  const quit = () =>
    Effect.runPromise(Effect.andThen(Fiber.interrupt(asking), Scope.close(scope, Exit.void)));
  onTestFinished(quit);
  const answer: Promise<LoginPath> = Effect.runPromise(Fiber.join(asking));
  return { answer, quit, dropped: Effect.runPromise(Deferred.await(dropped)) };
}
/** What `promise` gives within `ms`, or "no answer"; its timer goes either
 * way, so none outlives the test. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | "no answer"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"no answer">((resolve) => {
        timer = setTimeout(resolve, ms, "no answer");
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const run = promisify(execFile);
/** Whether `pid` has exited, as Matter counts a group ended: a zombie not yet
 * reaped has. A probe that fails, or doesn't answer within seconds, fails the
 * test rather than reading as either. */
async function exited(pid: number): Promise<boolean> {
  try {
    const { stdout } = await run("ps", ["-o", "stat=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C" },
      timeout: 5_000,
    });
    const state = stdout.trim();
    if (!state) throw new Error(`ps listed nothing for ${pid}`);
    // Linux's `ps` writes `/proc`'s letter first, as `/proc` does.
    return hasExited(state, process.platform === "darwin" ? "darwin" : "linux");
  } catch (error) {
    // Only `ps` finding no such process, which it says by listing nothing and
    // exiting 1: it has exited and been reaped.
    const { code, stdout } = error as { code?: unknown; stdout?: unknown };
    if (code === 1 && stdout === "") return true;
    throw error;
  }
}

// Windows has no login shell to ask.
test.skipIf(process.platform === "win32")(
  "at its deadline a login shell is ended with what its profile started, its record dropped, whether it never said its PATH, which leaves the PATH as it was, or said it and lingers",
  async () => {
    const unsaid = await tempFolder("login-shell");
    const started = join(unsaid, "started.pid");
    // Interactive, it ignores SIGTERM, and its profile waits on what it started.
    await fakeShell(unsaid, `trap '' TERM\nsleep 60 &\necho $! > "${started}"\nwait`);
    // Long enough for a loaded machine to run each profile as far as its wait.
    const never = ask(unsaid, 3_000);
    const said = await tempFolder("login-shell");
    const lingering = join(said, "shell.pid");
    // Its exit trap holds the shell a minute after it has said its PATH.
    await fakeShell(
      said,
      `echo $$ > "${lingering}"\ntrap 'sleep 60' EXIT\nPATH="/from/profile:$PATH" /bin/sh -c "$4"`,
    );
    const lingers = ask(said, 3_000);
    expect(await within(never.answer, 8_000)).toEqual({
      path: process.env.PATH,
      unread: "no answer in 3 s",
    });
    expect((await lingers.answer).path.split(delimiter)[0]).toBe("/from/profile");
    await Promise.all([never.dropped, lingers.dropped]);
    expect(await exited(pidIn(await readFile(started, "utf8")))).toBe(true);
    expect(await exited(pidIn(await readFile(lingering, "utf8")))).toBe(true);
    for (const home of [unsaid, said])
      expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell that prints without end is ended once it has printed more than Matter keeps, well before the deadline",
  async () => {
    const home = await tempFolder("login-shell");
    const started = join(home, "started.pid");
    await fakeShell(home, `echo $$ > "${started}"\nexec yes`);
    const asked = ask(home, 10_000);
    expect(await within(asked.answer, 5_000)).toEqual({
      path: process.env.PATH,
      unread: "it printed too much",
    });
    await asked.dropped;
    expect(await exited(pidIn(await readFile(started, "utf8")))).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell's PATH counts as soon as it is said, whatever the profile leaves holding its output",
  async () => {
    const home = await tempFolder("login-shell");
    const started = join(home, "job.pid");
    // A job the profile starts in the background keeps the shell's output open for a minute.
    await fakeShell(
      home,
      `sleep 60 &\necho $! > "${started}"\nPATH="/from/profile:$PATH" exec /bin/sh -c "$4"`,
    );
    let job: number | undefined;
    // However the test ends, the job goes with it: this runs after the
    // shell's end and before the folder goes. A shell that ended by itself had
    // written the job's PID first.
    onTestFinished(async () => {
      const written = await readFile(started, "utf8").catch(() => "");
      job ??= written.trim() ? pidIn(written) : undefined;
      if (job === undefined) return;
      process.kill(job);
      const gone = job;
      await vi.waitFor(async () => expect(await exited(gone)).toBe(true), { timeout: 5_000 });
    });
    // Long for a loaded machine, and before the deadline, which answers with what was said too.
    const asked = ask(home, 30_000);
    const found = await within(asked.answer, 12_000);
    expect(found).not.toBe("no answer");
    const { path, unread } = found as LoginPath;
    expect(path.split(delimiter)[0]).toBe("/from/profile");
    expect(unread).toBeUndefined();
    // The shell ended by itself: its job is the person's, left running.
    await asked.dropped;
    job = pidIn(await readFile(started, "utf8"));
    expect(await exited(job)).toBe(false);
  },
);

test.skipIf(process.platform === "win32")(
  "what a login shell prints counts in bytes: past a megabyte of them its PATH isn't taken",
  async () => {
    const home = await tempFolder("login-shell");
    // 1.5 MiB in three-byte characters: fewer characters than a megabyte.
    await fakeShell(
      home,
      `yes '€€€€€€€€' | head -c 1572864\nPATH="/from/profile:$PATH" exec /bin/sh -c "$4"`,
    );
    const asked = ask(home, 5_000);
    expect(await asked.answer).toEqual({ path: process.env.PATH, unread: "it printed too much" });
    await asked.dropped;
  },
);

test.skipIf(process.platform === "win32")(
  "a profile that asks for input gets none, and the shell's PATH still comes back",
  async () => {
    const home = await tempFolder("login-shell");
    await fakeShell(home, `read answer\nPATH="/from/profile:$PATH" exec /bin/sh -c "$4"`);
    // Long for a loaded machine: at the deadline it would answer with the PATH it had.
    const asked = ask(home, 12_000);
    const { path } = await asked.answer;
    expect(path.split(delimiter)[0]).toBe("/from/profile");
    // Ended, the shell's record is gone: nothing of it writes after.
    await asked.dropped;
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell that says its PATH and then lingers is answered at once, and still ended as Matter quits, its record dropped",
  async () => {
    const home = await tempFolder("login-shell");
    const started = join(home, "shell.pid");
    // Its exit trap holds the shell a minute after it has said its PATH.
    await fakeShell(
      home,
      `echo $$ > "${started}"\ntrap 'sleep 60' EXIT\nPATH="/from/profile:$PATH" /bin/sh -c "$4"`,
    );
    // Its deadline doesn't come into it.
    const asked = ask(home, 60_000);
    // Long for a loaded machine, and answered while the shell still runs.
    const found = await within(asked.answer, 12_000);
    expect(found).not.toBe("no answer");
    expect((found as LoginPath).path.split(delimiter)[0]).toBe("/from/profile");
    const shell = pidIn(await readFile(started, "utf8"));
    expect(await exited(shell)).toBe(false);
    // What quitting waits for: nothing of the shell runs, and its record is gone.
    await asked.quit();
    expect(await exited(shell)).toBe(true);
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "Matter quitting ends a login shell that hasn't answered, and what its profile started",
  async () => {
    const home = await tempFolder("login-shell");
    const started = join(home, "started.pid");
    await fakeShell(home, `sleep 60 &\necho $! > "${started}"\nwait`);
    const asked = ask(home, 30_000);
    await vi.waitFor(
      async () => expect(Number(await readFile(started, "utf8"))).toBeGreaterThan(0),
      { timeout: 10_000 },
    );
    const outcome = asked.answer.then(
      () => "answered",
      () => "interrupted",
    );
    await asked.quit();
    // Quitting interrupts the question: nothing answers it.
    expect(await outcome).toBe("interrupted");
    expect(await exited(pidIn(await readFile(started, "utf8")))).toBe(true);
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell whose record can't be written is ended at once, and its PATH stays the app's own",
  async () => {
    const home = await tempFolder("login-shell");
    const full = matterFailureOf({ code: "HOME_FILE_WRITE_FAILED", message: "The disk is full." });
    await fakeShell(home, "sleep 60");
    const asked = ask(home, 30_000, () => {
      throw full;
    });
    expect(await asked.answer).toEqual({
      path: process.env.PATH,
      unread: "it couldn't be recorded: The disk is full.",
    });
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell that ends without saying its PATH is told apart from one that said it",
  async () => {
    const home = await tempFolder("login-shell");
    await fakeShell(home, "exit 1");
    const asked = ask(home, 12_000);
    expect(await asked.answer).toEqual({
      path: process.env.PATH,
      unread: "it ended without saying",
    });
    await asked.dropped;
  },
);

test.skipIf(process.platform === "win32")(
  "a login shell that can't start is told apart from one that said its PATH",
  async () => {
    const home = await tempFolder("login-shell");
    process.env.SHELL = join(home, "no-such-shell");
    const asked = ask(home, 12_000);
    const { path, unread } = await asked.answer;
    expect(path).toBe(process.env.PATH);
    expect(unread).toMatch(/^it couldn't start: /);
  },
);
