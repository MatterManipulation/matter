import { stat } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { claudeGenerate } from "./claude-generate.ts";
import { MODES, type SdkSource } from "./claude-sdk.ts";
import { openClaudeSession } from "./claude-session.ts";
import {
  type DriverHost,
  type EngineDriver,
  EngineLauncher,
  EngineRefused,
  EngineSignedOut,
  EngineStartFailed,
  EngineUnreadable,
  EngineUntilUsed,
  type ForkStart,
  type SessionStart,
} from "./engine.ts";

export interface ClaudeDriverDeps {
  executable: string;
  /** The version of the program it runs, as that program said it. */
  version: string;
  env: Readonly<Record<string, string>>;
  /** Its one permit is held by each read of who is signed in, from its launch
   * until its process has exited or the wait for that is over. Every Claude
   * driver of one Matter is given the same: two renewing the same login at
   * once can sign it out. */
  identifying: Semaphore.Semaphore;
  /** The SDK, loaded as a session, a read of what Claude offers or a quick
   * answer starts, and readied before a conversation's start (`prepare`). */
  sdk: SdkSource;
  /** Where an organisation's MCP policy would be: Claude Code's own path
   * for this platform unless given. */
  managedMcp?: string;
}

const authStatus = Schema.Struct({
  loggedIn: Schema.Boolean,
  email: Schema.optional(Schema.NullOr(Schema.String)),
  apiKeySource: Schema.optional(Schema.NullOr(Schema.String)),
  apiProvider: Schema.optional(Schema.NullOr(Schema.String)),
});

/** The longest Matter waits, once a read of who is signed in is over, for
 * the Claude Code it started to exit by itself. */
const IDENTITY_EXIT_MS = 15_000;

const unreadable = (cause: unknown) =>
  new EngineUnreadable({ message: "Claude Code didn't answer this request", cause });
const noHost: DriverHost = {
  approve: () => Effect.succeed({ cancelled: true }),
  ask: () => Effect.succeed({ action: "cancel" }),
  askAsync: () => Effect.void,
};

/** Where Claude Code reads an organisation's MCP policy on `platform`, as
 * its documentation names the path (code.claude.com/docs/en/managed-mcp). */
function managedMcpFile(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-mcp.json";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-mcp.json";
  return "/etc/claude-code/managed-mcp.json";
}

/** Whether `file` is there: one that can't be read but exists still counts,
 * as Claude Code reads it as its organisation's policy. */
const isThere = (file: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    stat(file).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR",
    ),
  );

/** The SDK at hand, which a start, a read and a quick answer run on: one
 * not here yet is readied by the person's use, never here. */
export const atHand = (sdk: SdkSource) =>
  Effect.flatMap(sdk.here, (found) =>
    Option.isSome(found)
      ? Effect.succeed(found.value)
      : Effect.fail(
          new EngineStartFailed({ message: "Claude gets ready when you send it a message" }),
        ),
  );

export const claudeDriver = Effect.fn("claudeDriver.make")(function* (config: ClaudeDriverDeps) {
  const launcher = yield* EngineLauncher;
  /** Claude Code's own word on who is signed in, left to exit by itself. Its
   * scope's end takes longer than its exit (the launcher's grace), so the
   * permit goes first. */
  const authSaid = Effect.gen(function* () {
    const child = yield* launcher.launch({
      command: config.executable,
      args: ["auth", "status", "--json"],
      cwd: ".",
      env: config.env,
    });
    // A fiber of its own: a read that gives up leaves the pipe open, so
    // Claude Code never meets a closed one.
    const reading = yield* child.output.pipe(Stream.runCollect, Effect.forkScoped);
    const read = yield* Fiber.join(reading).pipe(
      Effect.timeoutOrElse({
        duration: 5000,
        orElse: () =>
          Effect.fail(new EngineUnreadable({ message: "Claude Code didn't say who is signed in" })),
      }),
      Effect.exit,
    );
    // It may be saving a login it renewed, and that renewal works once:
    // ended before the save, it leaves the person signed out.
    yield* child.exited.pipe(Effect.timeoutOption(IDENTITY_EXIT_MS));
    return read;
  }).pipe(config.identifying.withPermit);
  const identity = Effect.scoped(
    Effect.gen(function* () {
      const bytes = yield* yield* authSaid;
      const output = Buffer.concat(Array.from(bytes)).toString("utf8");
      const status = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(authStatus))(
        output,
      ).pipe(Effect.mapError(unreadable));
      if (status.loggedIn)
        return { signedIn: true, ...(status.email ? { label: status.email } : {}) };
      if (status.apiKeySource) return { signedIn: true, label: "API key" };
      if (status.apiProvider && status.apiProvider !== "firstParty")
        return { signedIn: true, label: status.apiProvider };
      return { signedIn: false };
    }),
  );
  const open = Effect.fn("Claude.open")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    const sdk = yield* atHand(config.sdk);
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* openClaudeSession(
      { executable: config.executable, env: config.env, sdk, launcher, identity },
      start,
      host,
    ).pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });
  const driver: EngineDriver = {
    engine: "claude",
    modes: MODES.map((mode) => mode.id),
    declineNotes: true,
    questionNotes: true,
    // Its `settingSources` leave the folder's own out (`claude-session.ts`).
    untrustedFolders: true,
    firstUse: {
      ready: Effect.map(config.sdk.here, Option.isSome),
      // The one way to the SDK's download: the person's use, and Claude's own
      // word, read just before, that someone is signed in.
      prepare: (still = Effect.succeed(true)) =>
        Effect.gen(function* () {
          if (Option.isSome(yield* config.sdk.here)) return true;
          const who = yield* identity;
          if (!who.signedIn)
            return yield* new EngineSignedOut({ message: "Nobody is signed in to Claude" });
          // The work may have gone while Claude answered: taken back, stopped.
          if (!(yield* still)) return false;
          yield* config.sdk.download();
          return true;
        }),
    },
    identity,
    generate: claudeGenerate(config, launcher),
    open,
    fork: open,
    // Claude's choices are read with the SDK at hand alone: readying it is
    // the person's use (`firstUse`).
    catalogue: (start) =>
      Effect.scoped(
        Effect.gen(function* () {
          const sdk = Option.getOrUndefined(yield* config.sdk.here);
          if (!sdk)
            return yield* new EngineUntilUsed({
              message: "Claude's choices appear once a conversation on it starts",
            });
          const managed = yield* isThere(config.managedMcp ?? managedMcpFile(process.platform));
          return yield* openClaudeSession(
            { executable: config.executable, env: config.env, sdk, launcher, identity },
            { ...start, choices: {} },
            noHost,
            { managed },
          );
        }).pipe(
          Effect.flatMap((session) => session.catalogue),
          Effect.catchTag("ENGINE_SESSION_GONE", (cause) =>
            Effect.fail(new EngineRefused({ message: cause.message })),
          ),
        ),
      ),
  };
  return driver;
});
