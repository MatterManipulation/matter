import { once } from "node:events";
import { chmod, cp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { buildQuark } from "../src/installer/build.ts";
import { runGit } from "../src/installer/git.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import type { ProcessGroup } from "../src/process-group.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A group whose processes die at once and whose exit is verified only when
 * the test says, as a slow process table or a stuck member makes it. */
const stopping = vi.hoisted(() => ({
  child: undefined as import("node:child_process").ChildProcess | undefined,
  verified: undefined as ((failure?: Error) => void) | undefined,
}));
vi.mock("../src/process-group.ts", async (actual) => ({
  ...(await actual<typeof import("../src/process-group.ts")>()),
  groupOf(child: import("node:child_process").ChildProcess): ProcessGroup {
    stopping.child = child;
    return {
      kill: () => {
        child.kill("SIGKILL");
        return new Promise((resolve, reject) => {
          stopping.verified = (failure) => (failure ? reject(failure) : resolve());
        });
      },
      release() {},
    };
  },
}));

beforeEach(() => {
  stopping.child = undefined;
  stopping.verified = undefined;
});

/** A shell script standing in for a tool, hung until it is ended. */
async function hungTool(name: string) {
  const bin = await tempFolder("tool-group");
  await writeFile(join(bin, name), "#!/bin/sh\nexec sleep 30\n");
  await chmod(join(bin, name), 0o755);
  return bin;
}

/** Ends the running tool, and answers its ID once its leader's `close` has
 * run, so whatever is still pending is waiting on the group alone. */
async function endedWith(cancel: AbortController): Promise<number> {
  await vi.waitFor(() => expect(stopping.child?.pid).toBeDefined());
  const child = stopping.child;
  if (!child?.pid) throw new Error("No tool started");
  const closed = once(child, "close");
  cancel.abort();
  await closed;
  await turn();
  return child.pid;
}

/** A home's process records, as Matter keeps them, and the IDs its
 * processes.json holds. */
async function recordsHome() {
  const home = await tempFolder("tool-group-home");
  const records = processRecords(home);
  return {
    home,
    track: (pid: number) => records.track(pid),
    recorded: async () =>
      (JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[]).map(
        ({ pid }) => pid,
      ),
  };
}

/** The next Matter on `home` ends what its record names, and keeps none. */
async function reapedByNextStart(home: string, recorded: () => Promise<number[]>) {
  expect(await processRecords(home).reap()).toEqual([]);
  expect(await recorded()).toEqual([]);
}

function watched(run: Promise<unknown>) {
  const seen = { settled: false, failure: undefined as unknown };
  const settled = run
    .catch((error: unknown) => {
      seen.failure = error;
    })
    .then(() => {
      seen.settled = true;
    });
  return { seen, settled };
}

// Windows can't run a shell script as git or as Node.
describe.skipIf(process.platform === "win32")("a tool an install ends", () => {
  /** git fetch, hung until its caller is interrupted. */
  async function hungGit(track: (pid: number) => () => void, cancel: AbortController) {
    const bin = await hungTool("git");
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    return watched(
      Effect.runPromise(
        runGit(["fetch"], { cwd: bin }).pipe(Effect.provideService(ProcessLedger, ledgerOf(track))),
        { signal: cancel.signal },
      ),
    );
  }

  /** A build whose Node hangs until cancelled. */
  async function hungBuild(track: (pid: number) => () => void, cancel: AbortController) {
    const bin = await hungTool("node");
    const folder = join(await tempFolder("tool-group-quark"), "greeter");
    await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
    return watched(
      Effect.runPromise(
        Effect.scoped(
          buildQuark(
            {
              packages: buildEnvironment.packages,
              node: join(bin, "node"),
              contracts: (use) => use([]),
            },
            folder,
            { moved: () => Effect.void },
          ),
        ).pipe(Effect.provideService(ProcessLedger, ledgerOf(track))),
        { signal: cancel.signal },
      ),
    );
  }

  test("git answers, and its record goes, only once its group is verified gone", async () => {
    const { track, recorded } = await recordsHome();
    const cancel = new AbortController();
    const { seen, settled } = await hungGit(track, cancel);
    const pid = await endedWith(cancel);
    expect(seen.settled).toBe(false);
    expect(await recorded()).toEqual([pid]);
    stopping.verified?.();
    await settled;
    // Interrupted, which is no failure of git's.
    expect(seen.failure).toBeDefined();
    expect(seen.failure).not.toMatchObject({ code: expect.any(String) });
    expect(await recorded()).toEqual([]);
  });

  test("git that can't be verified gone keeps its record for the next start", async () => {
    const { home, track, recorded } = await recordsHome();
    const cancel = new AbortController();
    const { seen, settled } = await hungGit(track, cancel);
    const pid = await endedWith(cancel);
    stopping.verified?.(matterFailureOf({ code: "PROCESS_STOP_FAILED", message: "still running" }));
    await settled;
    // Its caller was interrupted, and hears that; Matter's log says the rest.
    expect(seen.failure).not.toMatchObject({ code: expect.any(String) });
    expect(await recorded()).toEqual([pid]);
    await reapedByNextStart(home, recorded);
  });

  test("a build answers, and its record goes, only once its group is verified gone", async () => {
    const { track, recorded } = await recordsHome();
    const cancel = new AbortController();
    const { seen, settled } = await hungBuild(track, cancel);
    const pid = await endedWith(cancel);
    expect(seen.settled).toBe(false);
    expect(await recorded()).toEqual([pid]);
    stopping.verified?.();
    await settled;
    // Interrupted, which is no failure of the build's.
    expect(seen.failure).toBeDefined();
    expect(seen.failure).not.toMatchObject({ code: expect.any(String) });
    expect(await recorded()).toEqual([]);
  });

  test("a build that can't be verified gone keeps its record for the next start", async () => {
    const { home, track, recorded } = await recordsHome();
    const cancel = new AbortController();
    const { seen, settled } = await hungBuild(track, cancel);
    const pid = await endedWith(cancel);
    stopping.verified?.(matterFailureOf({ code: "PROCESS_STOP_FAILED", message: "still running" }));
    await settled;
    // Its caller was interrupted, and hears that; Matter's log says the rest.
    expect(seen.failure).not.toMatchObject({ code: expect.any(String) });
    expect(await recorded()).toEqual([pid]);
    await reapedByNextStart(home, recorded);
  });
});
