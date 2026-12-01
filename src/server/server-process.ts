// Matter's server as a program of its own, on Electron's binary as Node or
// on Node. Forked by the shell (Node's channel is there), its start values
// are its one argument and it answers on the channel; from a terminal it
// takes none, starts from defaults and prints one line and how devices reach
// it, then, when a person is at the terminal, a pairing link at each Enter.
// Nothing secret is in its arguments or its environment, and nothing it
// prints reaches a file.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { reachLine } from "../contract/devices-reach.ts";
import { type ServerSaid, type ServerStart, serverStartSchema } from "../contract/server.ts";
import { matterHome } from "../home/home-path.ts";
import { writeMatterLineSync } from "../home/matter-log-line.ts";
import { launcherLine } from "../sdk/build/launcher-line.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { isVersion } from "../sdk/date-version.ts";
import { failureAccount, issuesText, problemOf } from "../sdk/errors.ts";
import { ownVersion } from "../updates/choose.ts";
import { type RunningServer, startServer, withinBound } from "./server-start.ts";
import { pairAtTerminal } from "./terminal-links.ts";

// Electron needs ELECTRON_RUN_AS_NODE to run this file as Node; nothing the
// server starts should inherit it, or an Electron app it opens starts as Node.
delete process.env.ELECTRON_RUN_AS_NODE;
// Node's compile cache, which the shell points at the home's: Node writes
// it as this exits, which it does in order. What the server starts itself
// doesn't inherit it; a quark's process is given it by name
// (`quark-launch.ts`), and what the quark starts inherits it from there.
delete process.env.NODE_COMPILE_CACHE;
// A line written once the shell is gone or the terminal closed is dropped:
// a broken pipe never throws past the ordered stop.
const dropped = () => {};
process.stdout.on("error", dropped);
process.stderr.on("error", dropped);

/** The program was started with what its start values' schema refuses. */
class StartUnreadable extends matterFailure<StartUnreadable>()("SERVER_START_UNREADABLE", {
  fields: { report: Schema.String },
  message: "Matter's server was started with values it can't read.",
  guidance: "Start it from Matter, or from a terminal with no arguments.",
}) {}

const forked = process.send !== undefined;
const given = process.argv.slice(2);
const decodeStart = Schema.decodeUnknownResult(Schema.fromJsonString(serverStartSchema), {
  onExcessProperty: "error",
});

/** A terminal start's values: the home from `MATTER_HOME`, Matter's folder
 * this file is in, the program it runs on, not a development run, the locale
 * from Node, the version Settings → General shows (`ownVersion`): a release's
 * folder carries the version `pnpm package` stamped, which a checkout's never
 * is, and no updates. */
function defaults(): ServerStart {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { version } = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
  )(readFileSync(join(root, "package.json"), "utf8"));
  const released = isVersion(version);
  return {
    home: matterHome(released),
    root,
    node: process.execPath,
    development: false,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    shell: false,
    loader: {
      updates: false,
      version: ownVersion(root, released, new Date()),
      released,
    },
  };
}

/** Its start values: with a parent its one argument, decoded; without, none. */
function startValues(): ServerStart {
  if (!forked) {
    if (given.length > 0)
      throw new StartUnreadable({ report: "A start from a terminal takes no arguments." });
    return defaults();
  }
  if (given.length !== 1)
    throw new StartUnreadable({ report: `It was given ${given.length} arguments, not one.` });
  const decoded = decodeStart(given[0]);
  if (Result.isFailure(decoded)) throw new StartUnreadable({ report: issuesText(decoded.failure) });
  return decoded.success;
}

/** Said on the channel, once it has left. */
const say = (message: ServerSaid) =>
  new Promise<void>((done) => {
    if (!process.connected || !process.send) return done();
    process.send(message, () => done());
  });

let server: RunningServer | undefined;
let stopping = false;
/** Stops the terminal's links: none is printed once the stop began. */
let stopLinks = () => {};
/** The one stop, in order, as a quit's: within its bound the program exits
 * with `code` (1 when the stop didn't settle), and at the bound with 1,
 * whatever is left. */
function stop(code: 0 | 1) {
  if (stopping) return;
  stopping = true;
  stopLinks();
  const running = server;
  void Effect.runPromise(withinBound(Effect.promise(async () => running?.stop()))).then(
    (settled) => process.exit(settled ? code : 1),
    (error: unknown) => {
      console.error(`[matter] The server's stop failed: ${failureAccount(error)}`);
      process.exit(1);
    },
  );
}

/** Why the start failed: told on the channel or on stderr, then the stop. */
async function failed(error: unknown) {
  if (stopping) return;
  const problem = problemOf(error);
  if (forked) await say({ type: "failed", problem });
  else
    console.error(problem.guidance ? `${problem.message}\n${problem.guidance}` : problem.message);
  stop(1);
}

try {
  const values = startValues();
  // A stray rejection is logged, never the end of the server.
  process.on("unhandledRejection", (reason) => {
    const why = `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`;
    console.error(`[matter] ${why}`);
    try {
      writeMatterLineSync(values.home, why, reason instanceof Error ? reason.stack : undefined);
    } catch {
      // stderr has it.
    }
  });
  // With a parent, its channel closing is the one signal to stop; from a
  // terminal, Ctrl-C or SIGTERM.
  if (forked) process.on("disconnect", () => stop(0));
  else for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop(0));
  server = startServer(values, {
    onRestoring: () => (forked ? Effect.promise(() => say({ type: "restoring" })) : Effect.void),
  });
  server.listening.then(async (reach) => {
    if (stopping) return;
    if (forked)
      await say({
        type: "listening",
        port: reach.port,
        deskTicket: reach.deskTicket,
        secret: Redacted.value(reach.secret),
        loopback: Redacted.value(reach.loopback),
      });
    else {
      console.log(
        `Matter ${values.loader.version} runs on ${values.home}. Agents reach it with ${launcherLine(values.home, process.platform)}. Ctrl-C stops it.`,
      );
      const running = server;
      if (!running) return;
      // A terminal's start has no Settings to show it in.
      const reach = await running.reach();
      if (stopping) return;
      console.log(reachLine(reach));
      stopLinks = pairAtTerminal(process.stdin, process.stdout, reach, running.link);
    }
  }, failed);
} catch (error) {
  void failed(error);
}
