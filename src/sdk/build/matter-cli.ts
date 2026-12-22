// matter: Matter's command, in `<home>/bin/matter`.
//   (no args)   opens Matter on this home, detached from the terminal, and returns
//   mcp         Matter's endpoint over stdio, for an outside agent to start

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { checked, errorOf, recover } from "./effects.ts";
import { commandPackages } from "./links.ts";
import { bridge } from "./mcp-bridge.ts";
import { NeedsHome, ownHome, writeCliFailure } from "./own-home.ts";
import { homeOf } from "./snapshot-path.ts";
import { startDetachedOnWindows } from "./windows-start.ts";

const USAGE = "Usage: matter | matter mcp";
const argv = process.argv.slice(2);
const [command, ...args] = argv;
const helping =
  ((command === "--help" || command === "-h") && args.length === 0) ||
  (command === "mcp" && args.length === 1 && (args[0] === "--help" || args[0] === "-h"));

/** Windows names environment variables in any case. */
const sameName = (key: string, target: string) =>
  process.platform === "win32" ? key.toLowerCase() === target.toLowerCase() : key === target;

/** Whether two paths name one folder, through links and case. */
const sameFolder = (one: string, other: string) => {
  try {
    return realpathSync.native(one) === realpathSync.native(other);
  } catch {
    // A PATH entry that doesn't resolve isn't the kit's tools folder.
    return false;
  }
};

/** The caller's PATH: the launcher put the kit's private tools first, for the
 * command's descendants, never Matter. */
const callerPath = (path: string, tools: string) => {
  const [first, ...rest] = path.split(delimiter);
  return first !== undefined && sameFolder(first, tools) ? rest.join(delimiter) : path;
};

/** The installed home and kit packages this command belongs to, never guessed. */
const commandHome = Effect.gen(function* () {
  const packages = yield* checked(() => commandPackages(fileURLToPath(import.meta.url)));
  const home = yield* homeOf(packages);
  if (!home)
    return yield* new NeedsHome({
      next: "Use the matter command in Matter's home, as Settings → Providers shows it.",
    });
  return { home, packages };
});

/**
 * Opens `home`'s Matter on the runtime running this command, as the app, and
 * returns once it started, holding none of this command's input or output,
 * so a caller reading that output to its end returns now rather than when
 * Matter quits. A second Matter on the home hands over to the first, by the
 * app's own rule.
 *
 * On macOS and Linux, Node marks every descriptor it was given close-on-exec
 * as it starts (`uv_disable_stdio_inheritance`, in `PlatformInit`,
 * `src/node.cc`), and `stdio: "ignore"` gives the app the null device. On
 * Windows, Node does that for its three standard handles alone and starts
 * every child inheriting the rest, which a shell read over pipes hands down:
 * there the app is started inheriting none (`startDetachedOnWindows`).
 */
const openMatter = (home: string, packages: string) => {
  const tools = join(dirname(packages), "bin");
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env)
        .filter(([key]) => !sameName(key, "ELECTRON_RUN_AS_NODE") && !sameName(key, "MATTER_HOME"))
        .map(([key, value]) => [
          key,
          sameName(key, "PATH") && value ? callerPath(value, tools) : value,
        ]),
    ),
    MATTER_HOME: home,
  };
  // A start that fails is unexpected: its own words, as any defect's.
  if (process.platform === "win32")
    return Effect.sync(() => startDetachedOnWindows(process.execPath, env));
  return Effect.callback<void>((resume) => {
    const app = spawn(process.execPath, [], { detached: true, stdio: "ignore", env });
    app.once("error", (error) => resume(Effect.die(error)));
    app.once("spawn", () => {
      app.unref();
      resume(Effect.void);
    });
  });
};

const main = Effect.gen(function* () {
  if (argv.length === 0) {
    const { home, packages } = yield* commandHome;
    return yield* openMatter(home, packages);
  }
  if (helping) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (command === "mcp" && args.length === 0) {
    const { home } = yield* commandHome;
    yield* ownHome(home, "matter");
    return yield* bridge(home);
  }
  process.stderr.write(`${USAGE}\n`);
  process.exitCode = 1;
}).pipe(recover((cause) => Effect.sync(() => writeCliFailure(errorOf(cause)))));

await Effect.runPromise(main);
