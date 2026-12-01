// The Greeter in a Git repository of its own, and an installer for it, for
// the shared-quarks tests.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync } from "node:fs";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, KIT_COMMAND } from "./host-fixture.ts";
import { installerOn, runInstaller, type TestInstaller } from "./installer-services.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

export const FIXTURE = resolve("tests/fixtures/greeter");
/** What each test leaves to close, in the order made; its file closes them after it. */
export const cleanups: (() => Promise<unknown>)[] = [];

/** Git collects no garbage and runs no maintenance in `repository`, as Matter's
 * own commands don't (`src/installer/git.ts`): a commit or a push otherwise
 * starts a detached `git maintenance` there, which repacks into it while the
 * test's folder is removed. Kept in the repository's own config, since the
 * receive-pack a push starts in the bare one reads no `-c` of the pusher's. */
function quiet(repository: string) {
  execFileSync("git", ["-C", repository, "config", "gc.auto", "0"]);
  execFileSync("git", ["-C", repository, "config", "maintenance.auto", "false"]);
}

/** A bare repository holding the Greeter quark at `greeter/`, and a clone to change it from. */
export async function world(name = "shared", { keptBuilds }: { keptBuilds?: true } = {}) {
  const root = await tempFolder(name);
  const work = join(root, "work");
  const url = join(root, "quarks.git");
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", url]);
  for (const repository of [work, url]) quiet(repository);
  await cp(FIXTURE, join(work, "greeter"), { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(join(work, "greeter")));
  const publish = (message: string) => {
    run("add", "-A");
    run("commit", "-q", "-m", message);
    run("push", "-q", url, "HEAD:refs/heads/main", "--tags");
    return run("rev-parse", "HEAD");
  };
  const first = publish("Greeter 1.0.0");
  const home = join(root, "home");
  const runQuarks = runInstaller(home);
  /** Greeter's update as the installer knew it each time it told the windows. */
  const announced: unknown[] = [];
  /** How many builds the windows have been told of as they started. */
  const builds = { started: 0, now: false };
  const installer: TestInstaller = installerOn({
    home,
    ...buildEnvironment,
    ...(keptBuilds ? { keptBuilds } : {}),
    installed: () => loadInstalledQuarks(home),
    changed: () => {
      announced.push(installer.updateFor("greeter"));
      const building = installer.progress.length > 0;
      if (building && !builds.now) builds.started += 1;
      builds.now = building;
    },
  });
  cleanups.push(() => installer.leave());
  const edit = async (file: string, change: (text: string) => string) => {
    const path = join(work, "greeter", file);
    await writeFile(path, change(await readFile(path, "utf8")));
  };
  const manifest = async (change: (value: Record<string, unknown>) => void) =>
    edit("quark.json", (text) => {
      const value = JSON.parse(text);
      change(value);
      return JSON.stringify(value, null, 2);
    });
  return {
    root,
    work,
    url,
    home,
    runQuarks,
    installer,
    announced,
    builds,
    first,
    publish,
    run,
    edit,
    manifest,
  };
}

export const registry = async (home: string) =>
  JSON.parse(await readFile(join(home, "installed.json"), "utf8").catch(() => "{}"));
export const packages = (home: string) =>
  readdir(join(home, "packages")).catch(() => [] as string[]);
export const failure = <T>(promise: Promise<T>) =>
  promise.then(
    () => {
      throw new Error("Expected a refusal");
    },
    (error: { code?: string; message: string }) => error,
  );

/** The Greeter built with the dev kit's command, as a quark's repository builds itself. */
export function buildLocally(root: string) {
  const output = join(root, "local");
  const source = join(root, `local-source-${randomUUID()}`);
  cpSync(FIXTURE, source, {
    recursive: true,
    filter: (path) => !["node_modules", ".matter-build"].includes(basename(path)),
  });
  execFileSync(process.execPath, [KIT_COMMAND, "build", source, "--out", output]);
  return output;
}

/** v2 declares a permission, which its greet tool then needs. */
export async function secondVersion(w: Awaited<ReturnType<typeof world>>) {
  await w.manifest((value) => {
    value.version = "1.1.0";
    value.permissions = [{ id: "greet", title: "Greet as you" }];
  });
  await w.edit("src/service.ts", (text) =>
    text.replace(
      '    output: Schema.String,\n    tool: {\n      title: "Greet someone",',
      '    output: Schema.String,\n    permission: "greet",\n    tool: {\n      title: "Greet someone",',
    ),
  );
  return w.publish("Greeter 1.1.0");
}

/** Writes `folder`'s package-lock.json, running none of its scripts. */
export function lockPackages(folder: string) {
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
}
