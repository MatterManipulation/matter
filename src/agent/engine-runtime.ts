import { join } from "node:path";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { ConnectorList, IntegrationRequest } from "../contract/integrations.ts";
import { makeFolder } from "../home/file.ts";
import { ProcessLedger } from "../owned-process.ts";
import type { Platform } from "../platforms.ts";
import { removeTree } from "../sdk/files.ts";
import { antigravityDriver } from "./drivers/antigravity.ts";
import { installGooglePlugin, pluginsOf, setPlugin } from "./drivers/antigravity-integrations.ts";
import { agyLoginEnv, agyTemps, readAgyVersion } from "./drivers/antigravity-launch.ts";
import { makeAgyLimits } from "./drivers/antigravity-limits.ts";
import { agyBrain } from "./drivers/antigravity-subagents.ts";
import { claudeDriver } from "./drivers/claude.ts";
import type { SdkSource } from "./drivers/claude-sdk.ts";
import { codexDriver } from "./drivers/codex.ts";
import { command } from "./drivers/connector-command.ts";
import {
  type EngineDriver,
  type EngineLauncher,
  EngineRefused,
  EngineStartFailed,
  EngineUnreadable,
} from "./drivers/engine.ts";
import {
  installMarketplacePlugin,
  marketplacePlugins,
  uninstallMarketplacePlugin,
} from "./drivers/marketplace-plugins.ts";
import { makeOpenCodeDriver } from "./drivers/opencode.ts";
import { piDriver } from "./drivers/pi.ts";
import { piSessions } from "./drivers/pi-launch.ts";
import type { InstallProgress } from "./engine.ts";
import type { EngineCommandLaunch } from "./engine-command.ts";
import {
  type EngineProgram,
  findProgram,
  makeVersions,
  olderNotice,
  ownUpdate,
  programView,
  readVersion,
} from "./engine-program.ts";
import {
  compareVersions,
  ENGINES,
  type EngineId,
  installerCommand,
  newerLine,
  olderLine,
  ownProgram,
  updateAdvice,
} from "./engines.ts";
import { bashShell, powershellShell, runInstaller } from "./installer.ts";
import { InstallFailed } from "./service-failures.ts";
import type { GetView } from "./view.ts";

/** A failed start or read names an untried version. An older program needs
 * an update; a newer one keeps its original recovery. */
function saidVersion(engine: EngineId, program: Extract<EngineProgram, { by: "person" }>) {
  const older = compareVersions(program.version, ENGINES[engine].program.triedWith) < 0;
  const line = older
    ? `${olderLine(engine, program.version)}.`
    : newerLine(engine, program.version);
  const told = <E>(error: E): E => {
    if (!(error instanceof EngineStartFailed || error instanceof EngineUnreadable)) return error;
    const fields = {
      message: `${error.message.replace(/\.$/, "")}. ${line}`,
      ...(older
        ? { guidance: updateAdvice(program.update !== undefined) }
        : error.guidance === undefined
          ? {}
          : { guidance: error.guidance }),
      ...(error.agentGuidance === undefined ? {} : { agentGuidance: error.agentGuidance }),
      ...(error.detail === undefined ? {} : { detail: error.detail }),
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    };
    return (
      error instanceof EngineStartFailed
        ? new EngineStartFailed(fields)
        : new EngineUnreadable(fields)
    ) as E;
  };
  const said = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.mapError(effect, told);
  return (driver: EngineDriver): EngineDriver => ({
    ...driver,
    identity: said(driver.identity),
    catalogue: (start) => said(driver.catalogue(start)),
    open: (start, host) => said(driver.open(start, host)),
    fork: (start, host) => said(driver.fork(start, host)),
    generate: (run) => said(driver.generate(run)),
  });
}

/** Each engine's program, how a person without it gets it, and its driver:
 * the person's own program where their terminal would find one that says its
 * version. `ledger` records each `--version` Matter runs. */
export const makeEngineRuntime = Effect.fn("EngineRuntime.make")(function* (options: {
  home: string;
  /** The person's home folder, where an engine's own installer puts it. */
  userHome: string;
  platform: Platform;
  env: Readonly<Record<string, string>>;
  /** Matter couldn't read the login shell's PATH, so `env.PATH` is the app's own. */
  pathUnread: boolean;
  fetch: typeof fetch;
  /** Claude's SDK, as its driver loads it (`makeClaudeSdk`). */
  claudeSdk: SdkSource;
  /** What every installer runs with: its environment and the process
   * records, as every command of an engine's has. */
  launch: Pick<EngineCommandLaunch, "env" | "owned" | "released">;
  ledger: ProcessLedger["Service"];
  /** A line for Matter's log. */
  log: (text: string) => void;
}) {
  // What `agy`s left in their temporary folders as Matter last ended, by a
  // crash: none runs yet, since the last agent process's programs have ended
  // before this one starts (`src/server/agent.ts`).
  yield* removeTree(agyTemps(options.home)).pipe(
    Effect.catchCause((cause) =>
      Effect.logError(
        "Antigravity's temporary folders left as Matter last ended couldn't be deleted",
        cause,
      ),
    ),
  );
  const windows = options.platform.startsWith("win32");
  // One reader of Antigravity's limits for every conversation on it here.
  const agyLimits = yield* makeAgyLimits({
    env: options.env,
    temps: agyTemps(options.home),
    ledger: options.ledger,
    log: options.log,
  });
  const versionOf = makeVersions((path) =>
    readVersion(path, options.env).pipe(Effect.provideService(ProcessLedger, options.ledger)),
  );
  // `agy --version` unpacks the whole program first: Antigravity's version is
  // its answer to the protocol's greeting.
  const greetingOf = makeVersions((path) =>
    readAgyVersion(path, options.env, agyTemps(options.home)).pipe(
      Effect.provideService(ProcessLedger, options.ledger),
    ),
  );
  // Windows' names have no case, and its PATH is usually spelled `Path`.
  const path =
    Object.entries(options.env).find(([name]) =>
      windows ? name.toUpperCase() === "PATH" : name === "PATH",
    )?.[1] ?? "";
  const find = (command: string, installed?: string) =>
    findProgram({
      command,
      path,
      matterHome: options.home,
      home: options.userHome,
      ...(installed ? { installed } : {}),
    });
  /** Looks again for the person's own `engine`: the first on their PATH, else
   * where its installer puts it, which runs when it says its version; else
   * none, with what the person's own said. `fresh`: the person's Check
   * again, which reads the version anew. */
  const lookFor = Effect.fn("EngineRuntime.lookFor")(function* (engine: EngineId, fresh = false) {
    const own = ownProgram(engine, windows);
    const found = own && find(own.command, own.installed);
    const read =
      found === undefined
        ? undefined
        : yield* (engine === "antigravity" ? greetingOf : versionOf)(found, fresh);
    const passed = found && read && "line" in read ? { path: found, line: read.line } : undefined;
    const update =
      found === undefined ? undefined : yield* ownUpdate(engine, found, options.userHome, windows);
    const program: EngineProgram =
      found && read && "version" in read
        ? { by: "person", path: found, version: read.version, ...(update ? { update } : {}) }
        : { by: "none", ...(passed ? { passed } : {}) };
    return program;
  });
  /** The vendor's installer for `engine` on this platform: its script's
   * address, run by bash, or by PowerShell on Windows. None where it has no
   * installer, or Matter runs it on macOS and Linux only. */
  const installerOf = (engine: EngineId) => {
    const program = ENGINES[engine].program;
    if (program.get.by !== "installer") return undefined;
    if (!windows) return { url: program.get.url, shell: "bash" as const };
    return "windows" in program
      ? { url: program.windows.installer, shell: "powershell" as const }
      : undefined;
  };
  /** How a person without `engine`'s program gets it on this platform. */
  const getOf = (engine: EngineId): GetView => {
    const { get } = ENGINES[engine].program;
    const installer = installerOf(engine);
    if (installer) return { by: "installer", command: installerCommand(installer.url, windows) };
    // On Windows an engine with no installer there isn't looked for (`ownProgram`).
    return get.by === "hand" && !windows ? { by: "hand", command: get.command } : { by: "none" };
  };
  /** What a finished install found: the version of the program it set up. */
  const foundAfter = Effect.fn("EngineRuntime.foundAfter")(function* (engine: EngineId) {
    const { title, program } = ENGINES[engine];
    const after = yield* lookFor(engine, true);
    if (after.by !== "none") return after.version;
    return yield* new InstallFailed({
      words: after.passed
        ? `${program.command} at ${after.passed.path} didn't start: ${after.passed.line}`
        : `${title}'s installer finished, but Matter didn't find ${program.command}`,
      cause: undefined,
    });
  });
  const install = (engine: EngineId) => {
    const { title } = ENGINES[engine];
    const installer = installerOf(engine);
    if (!installer) return undefined;
    return (progress: (update: InstallProgress) => void) =>
      Effect.gen(function* () {
        // The installers are scripts for bash, or PowerShell on Windows, as
        // their own commands run them.
        const powershell = installer.shell === "powershell";
        const shell = find(powershell ? "powershell.exe" : "bash");
        if (!shell)
          return yield* new InstallFailed({
            words: `${title}'s installer needs ${powershell ? "PowerShell" : "bash"}, which isn't on this computer`,
            cause: undefined,
          });
        yield* runInstaller({
          title,
          url: installer.url,
          fetch: options.fetch,
          shell: powershell ? powershellShell(shell) : bashShell(shell),
          launch: options.launch,
          line: (line) => progress({ state: "installing", line }),
        });
        return yield* foundAfter(engine);
      });
  };
  const installation = Effect.fn("EngineRuntime.installation")(function* (
    engine: EngineId,
    fresh = false,
  ) {
    const program = yield* lookFor(engine, fresh);
    const get = install(engine);
    return {
      program,
      shown: programView(engine, program, { unread: options.pathUnread }),
      notice: olderNotice(engine, program),
      get: getOf(engine),
      ...(program.by === "none" ? {} : { version: program.version }),
      ...(get ? { install: get } : {}),
    };
  });
  /** Claude's reads of who is signed in, one at a time: Settings, each
   * conversation, a choices read and a quick answer have drivers of their own. */
  const identifying = yield* Semaphore.make(1);
  /** `engine`'s driver for `program`, which runs at `path`. */
  const build = Effect.fn("EngineRuntime.build")(function* (
    engine: EngineId,
    program: Exclude<EngineProgram, { by: "none" }>,
  ) {
    const { path: binary, version } = program;
    const { env } = options;
    const made =
      engine === "claude"
        ? yield* claudeDriver({
            executable: binary,
            version,
            env,
            identifying,
            sdk: options.claudeSdk,
          })
        : engine === "codex"
          ? yield* codexDriver({ binary, version, env })
          : engine === "opencode"
            ? yield* makeOpenCodeDriver({ binary, version, env })
            : engine === "pi"
              ? yield* piDriver({ binary, version, env, sessions: piSessions(options.home) })
              : yield* antigravityDriver({
                  binary,
                  env,
                  temps: agyTemps(options.home),
                  brain: agyBrain(options.userHome),
                  limits: (when) => agyLimits(when, { binary, version }),
                });
    return program.by === "person" &&
      compareVersions(program.version, ENGINES[engine].program.triedWith) !== 0
      ? saidVersion(engine, program)(made)
      : made;
  });
  /** Each launch looks again (a few `stat`s, the version kept per file): a
   * quick answer, a helper, a fork and a side question start what a new
   * conversation would. */
  const driver = Effect.fn("EngineRuntime.driver")(function* (engine: EngineId) {
    const program = yield* lookFor(engine);
    if (program.by !== "none") return yield* build(engine, program);
    // With no program, it is built as for the one its installer would put
    // there, and each act of it looks again: a conversation made while it
    // was missing runs the program installed since, and fails meanwhile.
    const { triedWith, command } = ENGINES[engine].program;
    const made = yield* build(engine, { by: "person", path: command, version: triedWith });
    const context = yield* Effect.context<EngineLauncher>();
    const found = <A, E, R>(act: (driver: EngineDriver) => Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const now = yield* lookFor(engine);
        if (now.by === "none")
          return yield* new EngineStartFailed({
            message: `${ENGINES[engine].title} isn't on this computer`,
          });
        return yield* act(yield* build(engine, now).pipe(Effect.provide(context)));
      });
    return {
      ...made,
      identity: found((each) => each.identity),
      catalogue: (start) => found((each) => each.catalogue(start)),
      open: (start, host) => found((each) => each.open(start, host)),
      fork: (start, host) => found((each) => each.fork(start, host)),
      generate: (run) => found((each) => each.generate(run)),
    } satisfies EngineDriver;
  });
  /** The environment `engine`'s sign-in command runs with, for the scope it
   * runs in: Antigravity's has no display and a temporary folder of its own
   * (`agyLoginEnv`); every other's is what its installers get. */
  const signInEnv = (engine: EngineId) =>
    engine === "antigravity"
      ? agyLoginEnv(options.env, agyTemps(options.home))
      : Effect.succeed(options.launch.env);
  /** The selected engine alone, in a folder independent of any project.
   * Each read or change owns every program it starts until it returns. */
  const integrations = Effect.fn("EngineRuntime.integrations")(function* (
    request: IntegrationRequest,
  ): Effect.fn.Return<
    ConnectorList | Readonly<Record<string, string>> | undefined,
    EngineRefused | EngineUnreadable,
    EngineLauncher | Scope.Scope
  > {
    const { engine } = request;
    const title = ENGINES[engine].title;
    const program = yield* lookFor(engine);
    if (program.by === "none") {
      if (!program.passed && request.kind === "list") return { missing: true, items: [] };
      return yield* new EngineRefused({
        message: `${title} isn't available. Check it in Settings → Providers.`,
      });
    }
    const folder = join(options.home, "agent", engine, "catalogue");
    yield* makeFolder(folder).pipe(
      Effect.mapError(
        () => new EngineRefused({ message: `Matter couldn't prepare a folder for ${title}.` }),
      ),
    );
    if (request.engine === "antigravity") {
      const env = yield* agyLoginEnv(options.env, agyTemps(options.home)).pipe(
        Effect.mapError(
          () => new EngineRefused({ message: "Matter couldn't prepare Antigravity's folder." }),
        ),
      );
      const agy = { binary: program.path, folder, env };
      if (request.kind === "list") return yield* pluginsOf(agy, request.directory);
      if (request.kind === "install")
        yield* installGooglePlugin(agy, request.name, request.marketplace);
      else yield* setPlugin(agy, request.kind, request.name);
      return undefined;
    }
    if (request.engine === "claude") {
      const cli = { binary: program.path, folder, env: options.env };
      if (request.kind === "list" && request.plugins)
        return { items: yield* marketplacePlugins(cli, !!request.directory) };
      if (request.kind === "install") {
        yield* installMarketplacePlugin(cli, request.name, request.marketplace);
        return undefined;
      }
      if (request.kind === "uninstall") {
        yield* uninstallMarketplacePlugin(cli, request.name, request.marketplace);
        return undefined;
      }
      if ("marketplace" in request) {
        const matches = (yield* marketplacePlugins(cli, false)).filter(
          (item) => item.id === request.name && item.marketplace === request.marketplace,
        );
        if (
          matches.length !== 1 ||
          !matches[0]?.switchable ||
          matches[0].state !== (request.kind === "enable" ? "disabled" : "enabled")
        )
          return yield* new EngineRefused({
            message: "The plugin list changed. Refresh and try again.",
          });
        const result = yield* command(cli, [
          "plugin",
          request.kind,
          `${request.name}@${request.marketplace}`,
          "--scope",
          "user",
          "--json",
        ]);
        if (result.code !== 0)
          return yield* new EngineRefused({
            message: "Claude couldn’t change this plugin. Check its settings.",
          });
        return undefined;
      }
    }
    const driver = yield* build(engine, program);
    if (request.kind === "list") {
      if (!driver.integrations)
        return yield* new EngineRefused({ message: `${title} can't list connectors.` });
      return yield* driver.integrations(folder, request.directory, request.plugins);
    }
    if (request.kind === "logos")
      return yield* driver.integrationLogos?.(folder, request.ids) ?? Effect.succeed({});
    if (!driver.setIntegration)
      return yield* new EngineRefused({ message: `${title} can’t change this setting.` });
    yield* driver.setIntegration(folder, request);
    return undefined;
  });
  return {
    integrations,
    installation,
    driver,
    signInEnv,
  };
});
