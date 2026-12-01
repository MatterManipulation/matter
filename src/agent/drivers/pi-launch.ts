import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { compareVersions, tooOldLine, updateAdvice } from "../engines.ts";
import type { EngineLauncher } from "./engine.ts";
import { EngineStartFailed, EngineTooOld } from "./engine.ts";
import { PI_OLDEST } from "./pi-engine.ts";
import { ENDPOINT_TOKEN, ENDPOINT_URL, PI_GATE_COMMAND, PI_GATE_SOURCE } from "./pi-gate.ts";
import { connect, type PiCommandFailed, type PiRecord } from "./pi-rpc.ts";

/** How Matter starts Pi: the program, and the environment Matter itself was
 * started with. */
export interface PiDriverDeps {
  readonly binary: string;
  /** The version of the program it runs, as that program said it. */
  readonly version: string;
  readonly env: Readonly<Record<string, string>>;
  /** Where the sessions of a Pi that starts without its folder's setup are
   * kept: a folder of Matter's own (`piSessions`). */
  readonly sessions: string;
}

/** Where Matter keeps the sessions of a Pi that starts without its folder's
 * setup (`SessionStart.untrustedFolder`). */
export const piSessions = (home: string) => join(home, "agent", "pi", "sessions");

/** Pi reads a folder's `sessionDir` setting before it decides whether to
 * trust the folder, so `--no-approve` leaves it to choose where a session is
 * written; its own `--session-dir` comes first (Pi's `docs/cli.md` and
 * `docs/security.md`, 1.6.0; the flag since 0.30.0). */
export const sessionFolderArgs = (
  deps: Pick<PiDriverDeps, "sessions">,
  start: { readonly untrustedFolder?: true },
): string[] => (start.untrustedFolder ? ["--session-dir", deps.sessions] : []);

const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null ? (record as PiRecord)[key] : undefined;
const text = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" ? value : undefined;
};

/** The gate's file, in a folder of its own for the scope. */
const gateFile = Effect.gen(function* () {
  const prepare = <A>(step: () => Promise<A>) =>
    Effect.tryPromise({
      try: step,
      catch: (cause) =>
        new EngineStartFailed({ message: "Matter couldn't prepare Pi's gate", cause }),
    });
  const folder = yield* Effect.acquireRelease(
    prepare(() => mkdtemp(join(tmpdir(), "matter-pi-"))),
    (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
  );
  const file = join(folder, "matter-gate.js");
  yield* prepare(() => writeFile(file, PI_GATE_SOURCE, { mode: 0o600 }));
  return { file };
});

export const unreadable = (what: string) => (failure: PiCommandFailed) =>
  new EngineStartFailed({
    message: "Pi didn't start",
    detail: { report: `${what}: ${failure.error}` },
  });

/** A project folder's own code inside Pi (its `.pi` extensions, settings,
 * MCP servers and packages) would run outside Matter's gate: Pi trusts no
 * folder Matter starts it in. */
const NO_FOLDER_CODE = ["--no-approve"];

/** Every Pi Matter runs, for the scope, with its gate loaded, which it checks
 * from Pi's list of commands before anything can run. Nothing secret but
 * Matter's endpoint token, which the gate takes out of Pi's environment as it
 * loads, is in Pi's environment. */
export const launchPi = Effect.fn("Pi.launch")(function* (
  deps: Omit<PiDriverDeps, "sessions"> & { readonly launcher: EngineLauncher["Service"] },
  start: {
    readonly args: readonly string[];
    readonly folder: string;
    readonly endpoint?: { readonly url: string; readonly token: string };
  },
) {
  if (compareVersions(deps.version, PI_OLDEST) < 0)
    return yield* new EngineTooOld({
      message: tooOldLine("pi", deps.version),
      guidance: updateAdvice(false),
    });
  const gate = yield* gateFile;
  const connection = yield* connect(
    yield* deps.launcher.launch({
      command: deps.binary,
      args: [...start.args, ...NO_FOLDER_CODE, "--extension", gate.file],
      cwd: start.folder,
      env: {
        ...deps.env,
        ...(start.endpoint
          ? { [ENDPOINT_URL]: start.endpoint.url, [ENDPOINT_TOKEN]: start.endpoint.token }
          : {}),
      },
    }),
  );
  const commands = yield* connection
    .request({ type: "get_commands" })
    .pipe(
      Effect.catchTag("PiCommandFailed", (failure) =>
        Effect.fail(unreadable("get_commands")(failure)),
      ),
    );
  const loaded = (field(commands, "commands") as unknown[] | undefined)?.some(
    (command) =>
      text(command, "name") === PI_GATE_COMMAND &&
      text(field(command, "sourceInfo"), "path") === gate.file,
  );
  if (!loaded)
    return yield* new EngineStartFailed({
      message: "Pi started without Matter's gate, so nothing can run",
    });
  return connection;
});
