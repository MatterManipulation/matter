import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, expect, test } from "vitest";
import { Home } from "../src/home/home.ts";
import { processRecords, RecordedProcesses, startTime } from "../src/home/processes.ts";
import { homeServices } from "../src/home/services.ts";
import { buildQuark, matterPackages } from "../src/installer/build.ts";
import { gitText } from "../src/installer/git.ts";
import { holdProcess } from "../src/job-objects.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { procStatFields } from "../src/proc-stat.ts";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { fixture } from "./fixture.ts";
import { buildEnvironment, launch, testSupervisor } from "./host-fixture.ts";
import { callNowOn } from "./page-call.ts";
import { pidIn, pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function root() {
  const folder = await tempFolder("records");
  return folder;
}
/** Signal 0 only asks whether the process exists. */
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
/** A process group of two, as Matter starts one: its leader and a process
 * the leader started. */
async function group() {
  const leader = spawn(
    process.execPath,
    [
      "-e",
      `const member = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
       process.stdout.write(String(member.pid));
       setInterval(() => {}, 1000);`,
    ],
    { ...groupLeader, stdio: ["ignore", "pipe", "ignore"] },
  );
  const kept = groupOf(leader);
  const member = await new Promise<number>((resolve) =>
    leader.stdout.once("data", (data: Buffer) => resolve(pidIn(data.toString()))),
  );
  cleanups.push(async () => kept.kill());
  return { leader: pidOf(leader), member };
}
const recorded = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[];

test("Linux's /proc says a process's parent, group, session and start, whatever its command's name holds", () => {
  // As /proc/<pid>/stat has it, with a name that holds spaces and parentheses.
  const stat =
    "4242 (node (worker) a) S 4100 4242 4200 0 -1 4194560 912 0 0 0 3 1 0 0 20 0 11 0 81234567 1081344000 12345 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0\n";
  expect(procStatFields(stat)).toEqual({
    parent: 4100,
    tick: "81234567",
    group: 4242,
    session: 4200,
    state: "S",
  });
});

test("the next Matter ends a recorded group that still runs, and only what this one started survives", async () => {
  const home = await root();
  const dead = processRecords(home);
  const left = await group();
  dead.add({ pid: left.leader, ends: "group" });
  // Matter died; the next one records its own processes before reaping.
  const next = processRecords(home);
  const own = await group();
  next.add({ pid: own.leader, ends: "group" });
  await next.reap();
  await expect.poll(() => alive(left.leader)).toBe(false);
  await expect.poll(() => alive(left.member)).toBe(false);
  expect(alive(own.leader)).toBe(true);
  expect(await recorded(home)).toEqual([
    { pid: own.leader, ends: "group", started: await startTime(own.leader) },
  ]);
});

test("a process recorded alone is ended alone; its group runs on", async () => {
  const home = await root();
  const left = await group();
  processRecords(home).add({ pid: left.member, ends: "process" });
  await processRecords(home).reap();
  await expect.poll(() => alive(left.member)).toBe(false);
  expect(alive(left.leader)).toBe(true);
});

test("a recorded ID that another process has by now is left alone", async () => {
  const home = await root();
  const other = await group();
  // A record of a process that started long ago, whose ID this one has now.
  await writeFile(
    join(home, "processes.json"),
    JSON.stringify([{ pid: other.leader, started: "Thu Jan  1 00:00:00 1970", ends: "group" }]),
  );
  await processRecords(home).reap();
  expect(alive(other.leader)).toBe(true);
  expect(alive(other.member)).toBe(true);
  expect(await recorded(home)).toEqual([]);
});

test("a process Matter can't record is refused, and the record stays as it was", async () => {
  const home = await root();
  const records = processRecords(home);
  const kept = await group();
  records.add({ pid: kept.leader, ends: "group" });
  // Not running: there is no start time to record, once the system has let
  // go of it (Windows keeps an ended process's ID while Node holds it).
  const ended = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolve) => ended.once("exit", resolve));
  await expect.poll(() => startTime(pidOf(ended))).toBeUndefined();
  expect(() => records.add({ pid: pidOf(ended), ends: "process" })).toThrow();
  expect((await recorded(home)).map((entry) => entry.pid)).toEqual([kept.leader]);
  // Nowhere to write it.
  const blocked = await root();
  await mkdir(join(blocked, "processes.json", "taken"), { recursive: true });
  const other = await group();
  expect(() => processRecords(blocked).add({ pid: other.leader, ends: "group" })).toThrow();
});

test.runIf(process.platform === "win32")(
  "a process that ended has no start time, though another program still holds it",
  async () => {
    // Windows keeps an ended process while any handle to it is open, and
    // programs on a person's machine (security tools, monitors) hold them.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
    const pid = pidOf(child);
    const held = holdProcess(pid);
    if (held === "gone" || held instanceof Error) throw new Error(`Couldn't hold ${pid}`);
    try {
      expect(await startTime(pid)).toBe(held.created.toString());
      await new Promise((resolve) => child.once("exit", resolve));
      expect(held.ended()).toBe(true);
      expect(await startTime(pid)).toBeUndefined();
    } finally {
      held.close();
    }
  },
);

test("Matter's parts share one record, which a quark host restart leaves whole", async () => {
  const { home, installed } = await fixture(await root());
  const records = processRecords(home);
  const supervisor = testSupervisor(installed, { launch, home, processes: records });
  cleanups.push(() => supervisor.close());
  supervisor.start();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  // Another part of Matter, as the agent's process will be.
  const agent = await group();
  records.add({ pid: agent.leader, ends: "group" });
  const quark = async (id: string) =>
    (
      (await callNowOn(supervisor, "fixture", id, {
        service: "fixture.workspace",
        member: "getState",
        input: {},
      })) as { pid: number }
    ).pid;
  const pids = async () => (await recorded(home)).map((entry) => entry.pid).sort();
  expect(await pids()).toEqual([await quark("before"), agent.leader].sort());
  await supervisor.restart();
  await expect.poll(() => supervisor.state.hostStatus).toBe("ready");
  expect(await pids()).toEqual([await quark("after"), agent.leader].sort());
  expect(alive(agent.leader)).toBe(true);
});

test("a build and a Git command are recorded while they run, and their records go once they end", async () => {
  const home = await root();
  const records = processRecords(home);
  const file = join(home, "processes.json");
  // Each tool copies the record as it stands while it runs. Git waits for it:
  // Matter writes it once the process exists, and Linux can run git's alias
  // before then.
  const peek = `!until [ -s '${file}' ]; do sleep 0.01; done; cat '${file}'`;
  const stdout = await Effect.runPromise(
    gitText(["-c", `alias.peek=${peek}`, "peek"], { cwd: home }).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf((pid) => records.track(pid)),
      ),
    ),
  );
  expect(JSON.parse(stdout)).toEqual([expect.objectContaining({ ends: "group" })]);
  expect(await recorded(home)).toEqual([]);
  const folder = await root();
  const packages = await root();
  await Effect.runPromise(matterPackages(buildEnvironment.packages, packages, []));
  await rm(join(packages, "@matter/sdk"));
  await mkdir(join(packages, "@matter/sdk"));
  await writeFile(
    join(packages, "@matter/sdk/package.json"),
    JSON.stringify({ bin: { "matter-quark": "matter-quark.mjs" } }),
  );
  const kit = join(packages, "@matter/sdk/matter-quark.mjs");
  await writeFile(
    kit,
    `import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
     const file = ${JSON.stringify(file)};
     // As git does above, it waits for the record Matter writes once it exists.
     const held = () => { try { return JSON.parse(readFileSync(file, "utf8")).length > 0; } catch { return false; } };
     while (!held()) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
     const out = process.argv[process.argv.indexOf("--out") + 1];
     mkdirSync(out, { recursive: true });
     copyFileSync(file, out + "/records.json");
     // A build always writes the package's manifest, which Matter stamps with its runtime.
     writeFileSync(out + "/quark.json", "{}");`,
  );
  const during = await Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        buildQuark({ packages, node: buildEnvironment.node, contracts: (use) => use([]) }, folder, {
          moved: () => Effect.void,
        }),
        (directory) =>
          Effect.promise(async () =>
            JSON.parse(await readFile(join(directory, "records.json"), "utf8")),
          ),
      ),
    ).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf((pid) => records.track(pid)),
      ),
    ),
  );
  expect(during).toEqual([expect.objectContaining({ ends: "group" })]);
  expect(await recorded(home)).toEqual([]);
});

test.skipIf(process.platform !== "darwin")(
  "on macOS a process's start time reads as ps prints it, so records made either way match",
  async () => {
    const { execFileSync } = await import("node:child_process");
    const child = spawn("sleep", ["5"], { stdio: "ignore" });
    cleanups.push(async () => child.kill("SIGKILL"));
    for (const pid of [process.pid, pidOf(child), 1]) {
      const printed = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        env: { TZ: "UTC", LC_ALL: "C" },
      }).trim();
      expect(await startTime(pid)).toBe(printed);
    }
  },
);

it.live("main's ledger and the records its other owners hold are one writer of the file", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => root());
    const sleeper = () => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      cleanups.push(async () => child.kill("SIGKILL"));
      return pidOf(child);
    };
    const [tracked, added] = [sleeper(), sleeper()];
    const recorded = Effect.promise(async () =>
      (JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[]).map(
        (record) => record.pid,
      ),
    );
    yield* Effect.gen(function* () {
      const forget = yield* (yield* ProcessLedger).track(tracked);
      // Asked for apart, as an owner that isn't a service yet is handed them.
      const { unmovedRecords } = yield* RecordedProcesses;
      unmovedRecords.add({ pid: added, ends: "process" });
      expect(yield* recorded).toEqual([tracked, added]);
      yield* forget;
      expect(yield* recorded).toEqual([added]);
    }).pipe(
      Effect.provide(
        ProcessLedger.layer.pipe(
          Layer.provideMerge(RecordedProcesses.layer),
          Layer.provide(Home.layerTest(home)),
        ),
      ),
    );
  }),
);

it.live(
  "what a crash left running is ended as the home opens, and a store's file Matter can't read doesn't stop that",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => root());
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      cleanups.push(async () => child.kill("SIGKILL"));
      const pid = pidOf(child);
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      yield* Effect.promise(async () => {
        // The ledger of a Matter that died, and a store's file it can't read.
        processRecords(home).add({ pid, ends: "process" });
        await writeFile(join(home, "permissions.json"), "{not json");
      });
      yield* Layer.build(homeServices.pipe(Layer.provideMerge(Home.layerTest(home)))).pipe(
        Effect.scoped,
      );
      yield* Effect.promise(() => exited);
      expect(
        JSON.parse(yield* Effect.promise(() => readFile(join(home, "processes.json"), "utf8"))),
      ).toEqual([]);
    }),
);
