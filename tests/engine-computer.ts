import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import { EngineLauncher, EngineStartFailed, type Launch } from "../src/agent/drivers/engine.ts";
import { makeEngineRuntime } from "../src/agent/engine-runtime.ts";
import { ENGINES, type EngineId } from "../src/agent/engines.ts";
import type { ProcessIdentity } from "../src/agent/process-tree.ts";
import { ledgerOf } from "../src/owned-process.ts";
import { type Platform, platformOf } from "../src/platforms.ts";
import { fakeHost, unusedClaudeSdk } from "./fake-engine.ts";

/** A ledger for `--version`'s short processes, which end by themselves. */
const unrecorded = ledgerOf(() => () => {});

/** The system's own folders, for `bash`, `sh` and what a script runs: none
 * of them holds an engine. */
const SYSTEM = ["/usr/bin", "/bin"];

/** Matter's four on a computer of the test's own: Matter's home, whose `bin`
 * comes first on the PATH, then a folder of the person's tools, each holding
 * `programs` (a command and the shell its `--version` runs), then the
 * system's; and the person's home folder, where an installer puts what it
 * installs. `fetch` answers what Matter asks of the network. `platform`
 * is the one Matter takes it for, this machine's by default, and `pathName`
 * how its environment spells PATH (Windows' is usually `Path`). Every engine
 * start fails as one that didn't start, and is kept. */
export const computer = Effect.fn("EngineComputer.make")(function* (
  options: {
    programs?: Record<string, string>;
    fetch?: typeof fetch;
    pathUnread?: boolean;
    platform?: Platform;
    pathName?: string;
  } = {},
) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "engine-own-"))),
    (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
  );
  const home = join(root, "matter");
  const tools = join(root, "tools");
  const userHome = join(root, "home");
  yield* Effect.promise(async () => {
    await mkdir(userHome);
    for (const folder of [join(home, "bin"), tools]) {
      await mkdir(folder, { recursive: true });
      for (const [command, body] of Object.entries(options.programs ?? {})) {
        await writeFile(join(folder, command), `#!/bin/sh\n${body}\n`);
        await chmod(join(folder, command), 0o755);
      }
    }
  });
  const started: Launch[] = [];
  const owned: ProcessIdentity[] = [];
  const released: ProcessIdentity[] = [];
  const asked: string[] = [];
  const env = {
    [options.pathName ?? "PATH"]: [join(home, "bin"), tools, ...SYSTEM].join(delimiter),
    HOME: userHome,
  };
  const platform = options.platform ?? platformOf(process.platform, process.arch);
  if (!platform) throw new Error("Matter doesn't run here");
  const runtime = yield* makeEngineRuntime({
    home,
    userHome,
    platform,
    env,
    pathUnread: options.pathUnread ?? false,
    fetch: async (url, init) => {
      asked.push(String(url));
      if (!options.fetch) throw new Error("No network in a test");
      return options.fetch(url, init);
    },
    claudeSdk: unusedClaudeSdk,
    launch: {
      env,
      owned: (identity) => owned.push(identity),
      released: (identities) => released.push(...identities),
    },
    ledger: unrecorded,
    log: () => {},
  });
  const launcher = EngineLauncher.of({
    launch: (spec) =>
      Effect.sync(() => started.push(spec)).pipe(
        Effect.andThen(Effect.fail(new EngineStartFailed({ message: "The agent didn't start" }))),
      ),
  });
  /** Opens a conversation on `engine`, as it starts: how it failed. */
  const open = (engine: EngineId) =>
    runtime.driver(engine).pipe(
      Effect.provideService(EngineLauncher, launcher),
      Effect.flatMap((driver) =>
        driver.open({ folder: root, mode: ENGINES[engine].modes.asks, choices: {} }, fakeHost()),
      ),
      Effect.flip,
    );
  /** Builds `engine`'s driver, as a conversation does. */
  const made = (engine: EngineId) =>
    runtime.driver(engine).pipe(Effect.provideService(EngineLauncher, launcher));
  /** The same: how that ended. */
  const build = (engine: EngineId) => Effect.exit(made(engine));
  return {
    root,
    home,
    tools,
    userHome,
    platform,
    runtime,
    started,
    owned,
    released,
    asked,
    open,
    made,
    build,
  };
});
