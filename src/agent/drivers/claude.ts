import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { Connector, ConnectorList } from "../../contract/integrations.ts";
import { ENGINES } from "../engines.ts";
import type { SdkCallbacks, SdkStart } from "./claude-adapter.ts";
import { claudeGenerate } from "./claude-generate.ts";
import { isThere, managedMcpFile } from "./claude-managed.ts";
import { type RunCallback, sdkProcess } from "./claude-process.ts";
import { MODES, type Sdk, type SdkSource, type SignedIn } from "./claude-sdk.ts";
import { type AccountConnector, openClaudeSession, unreadable } from "./claude-session.ts";
import { connectorCalls } from "./connector-calls.ts";
import { type ClaudeEntry, claudeCatalog } from "./connector-catalog.ts";
import { command } from "./connector-command.ts";
import {
  type AppTool,
  type DriverHost,
  type DriverSession,
  type EngineDriver,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
  EngineSessionGone,
  EngineSignedOut,
  EngineStartFailed,
  EngineTooOld,
  EngineUnreadable,
  EngineUntilUsed,
  type ForkStart,
  ModeRefused,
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
  /** Links the person's skills into Claude's skills folder before each session. */
  linkSkills: Effect.Effect<void>;
}

const authStatus = Schema.Struct({
  loggedIn: Schema.Boolean,
  email: Schema.optional(Schema.NullOr(Schema.String)),
  apiKeySource: Schema.optional(Schema.NullOr(Schema.String)),
  apiProvider: Schema.optional(Schema.NullOr(Schema.String)),
});

/** One line of `claude mcp list --json` (2.1.353). */
const listedServer = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  state: Schema.String,
  displayUrl: Schema.optional(Schema.NullOr(Schema.String)),
});
const readListed = Schema.decodeUnknownEffect(Schema.Array(Schema.fromJsonString(listedServer)));

/** The SDK's states and the CLI's. One not here, such as the CLI's
 * `not-checked`, says only that the connector was added. */
const CONNECTOR_STATES: ReadonlyMap<string, Connector["state"]> = new Map([
  ["connected", "ready"],
  ["needs-auth", "needs-auth"],
  ["pending", "pending"],
  ["disabled", "disabled"],
  ["failed", "failed"],
  ["tools-failed", "failed"],
]);

/** How long the installed list waits for its directory details. */
const DETAILS_WITHIN = "3 seconds";

/** What Settings shows of a directory entry: all but its address. */
const shownEntry = ({ id, name, description, icon, url }: ClaudeEntry) => ({
  id,
  name,
  ...(description ? { description } : {}),
  ...(icon ? { icon } : {}),
  url,
});

/** The account's connectors, each with its directory entry where its exact
 * address has one: a name never picks one. */
function installedConnectors(
  connectors: readonly AccountConnector[],
  entries: readonly ClaudeEntry[],
): readonly Connector[] {
  const byAddress = new Map(entries.map((entry) => [entry.address, entry]));
  return connectors.map(({ name, state, address }) => {
    const href = address && URL.parse(address)?.href;
    const entry = href ? byAddress.get(href) : undefined;
    return {
      ...(entry ? shownEntry(entry) : { id: name, name: name.replace(/^claude\.ai /, "") }),
      state: CONNECTOR_STATES.get(state) ?? "enabled",
    };
  });
}

/** The longest Matter waits, once a read of who is signed in is over, for
 * the Claude Code it started to exit by itself. */
const IDENTITY_EXIT_MS = 15_000;

const noHost: DriverHost = {
  approve: () => Effect.succeed({ cancelled: true }),
  ask: () => Effect.succeed({ action: "cancel" }),
  askAsync: () => Effect.void,
};

/** The one `SignedIn` there is, made only here, from Claude's own answer
 * (`identity`). A provider other than Anthropic's own that the person
 * configured, or an API key, counts as able to use Claude though
 * `loggedIn` is false, as the identity read has always taken it: Matter
 * can't check those credentials itself, and a wrong one fails at the first
 * turn in Claude's own words. */
const SIGNED_IN = {} as unknown as SignedIn;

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
  const auth = Effect.scoped(
    Effect.gen(function* () {
      const bytes = yield* yield* authSaid;
      const output = Buffer.concat(Array.from(bytes)).toString("utf8");
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(authStatus))(output).pipe(
        Effect.mapError(unreadable),
      );
    }),
  );
  const identity = Effect.map(auth, (status) => {
    if (status.loggedIn)
      return { signedIn: true, ...(status.email ? { label: status.email } : {}) };
    if (status.apiKeySource) return { signedIn: true, label: "API key" };
    if (status.apiProvider && status.apiProvider !== "firstParty")
      return { signedIn: true, label: status.apiProvider };
    return { signedIn: false };
  });
  const acquire = Effect.fn("Claude.acquire")(function* (
    sdk: Sdk,
    start: SessionStart | ForkStart,
    host: DriverHost,
    catalogue?: SdkStart["catalogue"],
  ) {
    if ("from" in start && start.from.folder !== start.folder)
      return yield* new EngineRefused({
        message: "Claude can fork a conversation only in its original folder",
      });
    const scope = yield* Effect.scope;
    const events = yield* Effect.acquireRelease(
      Queue.bounded<EngineEvent, EngineEnded>(64),
      Queue.shutdown,
    );
    const tasks = yield* FiberMap.make<string>();
    const requests = yield* FiberMap.make<string>();
    const runTask = yield* FiberMap.runtimePromise(tasks)();
    const forkTask = yield* FiberMap.runtime(tasks)();
    let next = 0;
    const run: RunCallback = (effect, signal) => {
      const promise = runTask(`sdk-${++next}`, effect, { signal });
      promise.catch(() => {});
      return promise;
    };
    const processScope = yield* Scope.fork(scope);
    const processReady = yield* Deferred.make<void>();
    const processFailed = yield* Deferred.make<never, EngineStartFailed | EngineEnded>();
    let ended = false;
    let closing = false;
    let runningTurn: string | null = null;
    let pending: EngineEvent[] = [];
    const offering = yield* Semaphore.make(1);
    type Helper = { running: boolean };
    type Owner = { turn: string | null; parent?: string; helper?: Helper };
    const owners = new Map<string, Owner>();
    // A request and an in-flight Stop keep the exact structured run they saw.
    const helpers = new Map<string, Helper>();
    const waiting = new Map<string, Owner>();
    const alive = (owner: Owner) =>
      owner.helper !== undefined
        ? owner.helper.running
        : owner.turn === null || owner.turn === runningTurn;
    // A parser step is synchronous. Its finite batch is offered in order before
    // reading another SDK frame, so a slow event consumer backpressures the SDK.
    // Once taken, the batch must finish even if the SDK withdraws its callback.
    const flush = offering.withPermit(
      Effect.gen(function* () {
        const batch = pending;
        pending = [];
        for (const event of batch) {
          if (event.kind === "turn-ended") {
            for (const [id, owner] of waiting)
              if (owner.turn === event.turn && !alive(owner)) yield* FiberMap.remove(requests, id);
          }
          if (event.kind === "subagent" && event.state !== "running") {
            for (const [id, owner] of waiting)
              if (owner.parent === event.call) yield* FiberMap.remove(requests, id);
          }
          yield* Queue.offer(events, event);
        }
      }).pipe(Effect.uninterruptible),
    );
    const request = <A>(id: string, call: string | undefined, effect: Effect.Effect<A>) =>
      Effect.gen(function* () {
        const owner = (call === undefined ? undefined : owners.get(call)) ?? { turn: runningTurn };
        waiting.set(id, owner);
        yield* flush;
        if (!alive(owner)) return yield* Effect.interrupt;
        const fiber = yield* FiberMap.run(
          requests,
          id,
          effect.pipe(
            Effect.onError((cause) =>
              Cause.hasInterruptsOnly(cause) ? Effect.void : Queue.failCause(events, cause),
            ),
          ),
        );
        return yield* Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      }).pipe(Effect.ensuring(Effect.sync(() => waiting.delete(id))));
    const sink: SdkCallbacks = {
      emit: (event) => {
        if (event.kind === "turn-started") runningTurn = event.turn;
        if (event.kind === "tool")
          owners.set(event.call, {
            turn: event.turn,
            parent: event.parent,
            helper: event.parent === undefined ? undefined : helpers.get(event.parent),
          });
        if (event.kind === "subagent") {
          if (event.state === "running") {
            if (event.started || !helpers.has(event.call)) {
              const helper = { running: true };
              helpers.set(event.call, helper);
              // A child can report its call before the helper reports its
              // start. Bind both the call and any already waiting request.
              for (const owner of [...owners.values(), ...waiting.values()])
                if (owner.parent === event.call && owner.helper === undefined)
                  owner.helper = helper;
            }
          } else {
            const helper = helpers.get(event.call);
            if (helper) helper.running = false;
            for (const [call, owner] of owners)
              if (owner.parent === event.call) owners.delete(call);
          }
        }
        if (event.kind === "turn-ended") {
          if (runningTurn === event.turn) runningTurn = null;
          for (const [call, owner] of owners)
            if (owner.turn === event.turn && !alive(owner)) owners.delete(call);
        }
        pending.push(event);
      },
      flush,
      streamEnded: (report) =>
        Effect.gen(function* () {
          ended = true;
          yield* flush.pipe(
            Effect.andThen(FiberMap.clear(requests)),
            Effect.andThen(
              Queue.fail(
                events,
                new EngineEnded({ message: "Claude Code stopped", detail: { report } }),
              ),
            ),
            Effect.ignoreCause,
            Effect.forkIn(scope, { startImmediately: true }),
          );
        }),
      approve: (ask) => request(ask.id, ask.call, host.approve(ask)),
      ask: (ask) => request(ask.id, ask.call, host.ask(ask)),
    };
    const legacy: SdkStart = {
      ...start,
      ...(catalogue ? { catalogue } : {}),
      from: undefined,
      ...("from" in start
        ? {
            from: {
              kind: "fork" as const,
              session: start.from.session,
              at: start.from.at,
              ...(start.ephemeral ? { ephemeral: true as const } : {}),
            },
          }
        : start.resume
          ? { from: { kind: "resume" as const, session: start.resume } }
          : {}),
    };
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closing = true;
        yield* FiberMap.clear(requests);
        yield* Queue.shutdown(events);
      }),
    );
    const opening = openClaudeSession(
      {
        executable: config.executable,
        run,
        startCallback: (effect) => {
          forkTask(`callback-${++next}`, Effect.ignoreCause(effect));
        },
        env: config.env,
        sdk,
        identity,
        linkSkills: config.linkSkills,
        spawn: (options) =>
          sdkProcess(
            launcher,
            processScope,
            run,
            {
              ...options,
              cwd: options.cwd ?? start.folder,
              env: { ...config.env, ...options.env },
            },
            (cause) =>
              Effect.suspend(() => {
                if (closing) return Effect.void;
                const failure =
                  cause instanceof EngineStartFailed
                    ? cause
                    : new EngineEnded({
                        message: "Claude Code stopped",
                        detail: { report: String(cause) },
                      });
                return Deferred.fail(processFailed, failure).pipe(Effect.asVoid);
              }),
            Deferred.succeed(processReady, undefined).pipe(Effect.asVoid),
          ),
      },
      legacy,
      sink,
    ).pipe(
      Effect.mapError(({ cause }) =>
        Schema.is(
          Schema.Union([
            EngineSessionGone,
            EngineSignedOut,
            EngineTooOld,
            ModeRefused,
            EngineStartFailed,
            Schema.Union([EngineEnded, EngineRefused, EngineUnreadable]),
          ]),
        )(cause)
          ? cause
          : unreadable(cause),
      ),
    );
    const session = yield* opening.pipe(Effect.raceFirst(Deferred.await(processFailed)));
    yield* Deferred.await(processReady).pipe(Effect.raceFirst(Deferred.await(processFailed)));
    const current = session;
    yield* Deferred.await(processFailed).pipe(
      Effect.catchTag("ENGINE_ENDED", (error) => current.unexpected(String(error.detail?.report))),
      Effect.catchTag("ENGINE_START_FAILED", (error) => current.unexpected(error.message)),
      Effect.forkScoped,
    );
    yield* flush;
    const check = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend<A, E | EngineEnded, R>(() =>
        ended || closing
          ? Effect.fail(new EngineEnded({ message: "Claude Code stopped" }))
          : effect,
      );
    const result: DriverSession = {
      id: current.id,
      fresh: current.fresh,
      events: Stream.fromQueue(events),
      catalogue: Effect.sync(() => current.catalogue()),
      prompt: ({ input, turn, speaker }) => check(current.prompt([...input], turn, speaker)),
      interrupt: check(current.interrupt()),
      setMode: (mode) => check(current.setMode(mode)),
      setOption: ({ id, value }) => check(current.setOption(id, value)),
      underCall: (shown) => current.underCall(shown).pipe(Effect.andThen(flush)),
      steer: ({ input, message, speaker, held }) =>
        current.steer([...input], message, speaker, held),
      compact: check(current.compact()),
      setAutoCompactTarget: (tokens) =>
        Effect.suspend(() =>
          ended || closing ? Effect.void : current.setAutoCompactTarget(tokens),
        ),
      implement: (proposal, mode) => check(current.implement(proposal, mode)),
      stopSubagent: (call) =>
        check(
          Effect.gen(function* () {
            const helper = helpers.get(call);
            const stopped = yield* current.stopSubagent(call);
            if (helper && helpers.get(call) === helper) {
              helper.running = false;
              for (const [id, owner] of waiting)
                if (owner.helper === helper) yield* FiberMap.remove(requests, id);
            }
            return stopped;
          }),
        ),
      stopCommand: (call) => check(current.stopCommand(call)),
      mcpApps: {
        readResource: (server, uri) => check(current.readResource(server, uri)),
        serverIdentity: (server) => check(current.serverIdentity(server)),
        callTool: <E, R>(
          server: string,
          digest: string,
          name: string,
          args: Record<string, unknown>,
          allow: (tool: AppTool) => Effect.Effect<void, E, R>,
        ) =>
          check(
            Effect.gen(function* () {
              const tool = yield* current.authorize(server, digest, name, allow);
              return yield* check(current.callTool(tool, args));
            }),
          ),
      },
      ...(current.matterTools
        ? {
            matterTools: {
              read: check(current.matterTools.read),
              reconnect: check(current.matterTools.reconnect),
            },
          }
        : {}),
    };
    return {
      ...result,
      connectors: current.connectors,
      connectorCalls: connectorCalls(check(current.connectorTools), (tool, input) =>
        check(current.callConnector(tool, input)),
      ),
    };
  });
  const open = Effect.fn("Claude.open")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    const sdk = yield* atHand(config.sdk);
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* acquire(sdk, start, host).pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });
  /** Claude Code's own list, for a computer whose SDK the first chat has yet
   * to bring. Only claude.ai's connectors have this type: Claude Code refuses
   * it in any configuration, while a local server can take any name. */
  const listed = Effect.fn("Claude.listed")(function* (folder: string) {
    const { code, stdout } = yield* command(
      { binary: config.executable, env: config.env, folder },
      ["mcp", "list", "--json"],
    ).pipe(Effect.provideService(EngineLauncher, launcher));
    if (code !== 0) return yield* unreadable(code);
    const rows = yield* readListed(stdout.split("\n").filter((line) => line.trim()));
    return rows
      .filter(({ type }) => type === "claudeai-proxy")
      .map(
        ({ name, state, displayUrl }): AccountConnector => ({
          name,
          state,
          address: displayUrl ?? undefined,
        }),
      );
  });
  /** A session no one prompts, for the account's connectors alone. */
  const connecting = (sdk: Sdk, folder: string) =>
    acquire(
      sdk,
      { folder, choices: {}, mode: ENGINES.claude.readOnlyMode, untrustedFolder: true },
      noHost,
      "connectors",
    );
  /** The signed-in account's connectors, or undefined with nobody signed in. */
  const accountConnectors = (folder: string) =>
    Effect.gen(function* () {
      const sdk = Option.getOrUndefined(yield* config.sdk.here);
      if (!sdk) {
        const status = yield* auth;
        if (!status.loggedIn) return undefined;
        return { email: status.email, connectors: yield* listed(folder) };
      }
      return yield* (yield* connecting(sdk, folder)).connectors;
    }).pipe(
      Effect.catchTag("ENGINE_SIGNED_OUT", () => Effect.succeed(undefined)),
      Effect.mapError(
        () =>
          new EngineUnreadable({
            message:
              "Claude couldn't list its connectors. Check its version in Settings → Providers.",
          }),
      ),
    );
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
      prepare: (use, still = Effect.succeed(use)) =>
        Effect.gen(function* () {
          if (Option.isSome(yield* config.sdk.here)) return true;
          const who = yield* identity;
          if (!who.signedIn)
            return yield* new EngineSignedOut({ message: "Nobody is signed in to Claude" });
          // The work may have gone while Claude answered: taken back, stopped.
          const now = yield* still;
          if (!now) return false;
          yield* config.sdk.download(now, SIGNED_IN);
          return true;
        }),
    },
    identity,
    generate: claudeGenerate(config, launcher),
    integrations: (folder) =>
      Effect.gen(function* () {
        // One account check supplies installed and available rows. A slow
        // public directory must not hide the person's existing connectors.
        const reading = yield* Effect.forkScoped(
          claudeCatalog.pipe(
            Effect.timeout(DETAILS_WITHIN),
            Effect.orElseSucceed((): readonly ClaudeEntry[] => []),
          ),
        );
        const account = yield* accountConnectors(folder);
        if (!account) return { items: [], signedOut: true };
        const entries = yield* Fiber.join(reading);
        const installed = installedConnectors(account.connectors, entries);
        const added = new Set(installed.map(({ id }) => id));
        const available = entries
          .filter(({ id }) => !added.has(id))
          .map((entry) => ({ ...shownEntry(entry), state: "available" as const }));
        return {
          items: [...installed, ...available],
          ...(!entries.length ? { directoryUnavailable: true } : {}),
          ...(account.email ? { accountEmail: account.email } : {}),
        } satisfies ConnectorList;
      }),
    connectors: (folder) =>
      Effect.gen(function* () {
        const sdk = Option.getOrUndefined(yield* config.sdk.here);
        if (!sdk)
          return yield* new EngineRefused({
            message: "Claude's connectors work here once a conversation on it has started",
          });
        return (yield* connecting(sdk, folder)).connectorCalls;
      }),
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
          return yield* acquire(sdk, { ...start, choices: {} }, noHost, { managed });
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
