import { join, resolve } from "node:path";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { onTestFinished } from "vitest";
import {
  type CallTarget,
  identityKey,
  identityOf,
  type QuarkIdentity,
} from "../src/contract/quark-identity.ts";
import { Connection } from "../src/door/connection.ts";
import { Home } from "../src/home/home.ts";
import { type ProcessRecords, processRecords } from "../src/home/processes.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { aborted, ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { AgentTools } from "../src/quark-host/agent-tools.ts";
import { CallAgents } from "../src/quark-host/call-agents.ts";
import type { Caller, QuarkAgentCaller } from "../src/quark-host/callers.ts";
import { HOST_VIEWER, type ToolViewer } from "../src/quark-host/callers.ts";
import { describeCall } from "../src/quark-host/described-calls.ts";
import { searchAborted } from "../src/quark-host/failures.ts";
import { Gluons } from "../src/quark-host/gluon-hub.ts";
import type { PersonTurns } from "../src/quark-host/person-turns.ts";
import { type HostPorts, OwnAgents } from "../src/quark-host/ports.ts";
import { callStopped } from "../src/quark-host/process-calls.ts";
import type { QuarkProcessLaunch } from "../src/quark-host/process-protocol.ts";
import { QuarkHost as Host, type HostServices, hostLayer } from "../src/quark-host/quark-host.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { hostStops, Router } from "../src/quark-host/router.ts";
import { SetupNeeds } from "../src/quark-host/setup-needs.ts";
import type { Task } from "../src/quark-host/tasks.ts";
import type { OwnAgentEvent } from "../src/sdk/agent-journal.ts";
import type { AgentForkPlace, AgentForkRequest } from "../src/sdk/agents.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { MatterState, Permissions } from "../src/sdk/contracts.ts";
import type { CopyAsk } from "../src/sdk/copies-schema.ts";
import type { MethodCall } from "../src/sdk/desktop.ts";
import type { GluonAddress, GluonChange, GluonSearch, GluonState } from "../src/sdk/gluons.ts";
import type { LiveUpdate } from "../src/sdk/live-frame.ts";
import type { LogLevel } from "../src/sdk/log-entries.ts";
import type { WebEvent } from "../src/sdk/web.ts";
import { hostEntriesFolder } from "../src/testing/hosted-home.ts";
import { ownTasks, type TestEndpoint, type TestMain, testEndpoint } from "./endpoint-on.ts";
import { hearingOf, portsOf, type TestPorts } from "./host-ports.ts";

/** A call for a test caller that stops with an AbortSignal. */
export const untilAborted = <A, E, R>(
  call: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined,
  stopped: (mayHaveRun: boolean) => Error = callStopped,
): Effect.Effect<A, E | Error, R> =>
  signal?.aborted
    ? Effect.fail(stopped(false))
    : signal
      ? Effect.raceFirst(call, Effect.andThen(aborted(signal), Effect.fail(stopped(true))))
      : call;

/** Plain Node over this run's build: another Vitest run rebuilding
 * the shared artifacts cannot remove modules from a quark still loading. A
 * test file in the browser-like environment can't load the bundler, so it
 * runs the build `global-setup.ts` made. */
export const launch: QuarkProcessLaunch = {
  node: process.execPath,
  entry: join(
    typeof document === "undefined"
      ? await Effect.runPromise(hostEntriesFolder())
      : resolve("artifacts/test"),
    "quark-process.mjs",
  ),
};

/** How a test's host starts its processes, and what it starts with. */
export interface TestHostOptions extends TestPorts {
  launch?: Partial<QuarkProcessLaunch>;
  processes?: ProcessRecords;
  permissions?: Permissions;
  seen?: readonly string[];
  activationMs?: number;
}

/** The host's family as a test runs it, over its ports (`portsOf`), in a
 * runtime of its own. */
function hostRuntime(
  installed: readonly InstalledQuark[],
  home: string,
  options: Omit<TestHostOptions, keyof TestPorts>,
  ports: Context.Context<HostPorts>,
  reap?: Effect.Effect<void, unknown>,
) {
  const records = options.processes ?? processRecords(home);
  const layer = hostLayer({
    launch: { ...launch, ...options.launch },
    processes: records,
    ...(options.activationMs === undefined ? {} : { activationMs: options.activationMs }),
    ...(reap ? { reap } : {}),
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        QuarkStates.layer({
          installed,
          ...(options.permissions ? { permissions: options.permissions } : {}),
          ...(options.seen ? { seen: options.seen } : {}),
        }),
        QuarkLogs.layer,
      ),
    ),
    Layer.provide(
      Layer.succeedContext(
        Context.mergeAll(
          ports,
          Context.make(Home, { path: home }),
          Context.make(
            ProcessLedger,
            ledgerOf((pid) => records.track(pid)),
          ),
        ),
      ),
    ),
  );
  return ManagedRuntime.make(layer);
}

type HostRuntime = ReturnType<typeof hostRuntime>;

/** Hears what a listener registered in a scope of its own hears, until the answered stop. */
const listening = (
  runtime: HostRuntime,
  heard: Effect.Effect<void, never, Scope.Scope | HostServices>,
) => {
  const scope = runtime.runSync(Scope.make());
  runtime.runSync(Scope.provide(heard, scope));
  return () => void runtime.runFork(Scope.close(scope, Exit.void));
};

/** A connection to the door as a test's client, live until `end`: what is
 * pushed to it reaches `hear`, and `as` runs what it asks. */
function connectionOf(
  runtime: HostRuntime,
  hear: (path: string, args: readonly unknown[]) => void,
) {
  const scope = runtime.runSync(Scope.make());
  const connection = runtime.runSync(
    Connection.make(
      { device: "a-device" },
      {
        send: (path, args) => {
          hear(path, args);
          return true;
        },
        ask: (path) => Effect.die(new Error(`A test's client isn't asked ${path}`)),
        presence: () => ({ visible: true, focused: true }),
        report: () => {},
      },
    ).pipe(Scope.provide(scope)),
  );
  return {
    as: <A, E>(effect: Effect.Effect<A, E, HostServices | Connection>) =>
      runtime.runSync(Effect.provideService(effect, Connection, connection)),
    end: () => runtime.runPromise(Scope.close(scope, Exit.void)),
  };
}

/** Another connection's client, beside the test's window: what it heard, by
 * push, and what it asks. */
function clientOf(runtime: HostRuntime) {
  const heard: unknown[][] = [];
  const connected = connectionOf(runtime, (path, args) => heard.push([path, ...args]));
  return {
    heard,
    watch: (quarkId: string, service: string, member: string, watch: string) =>
      connected.as(
        Router.use((router) => router.watch(quarkId, service, member, watch, undefined)),
      ),
    setSeen: (ids: readonly string[]) =>
      connected.as(QuarkStates.use((states) => states.setSeen(ids))),
    watchGluons: (gluons: readonly GluonAddress[]) =>
      connected.as(Gluons.use((each) => each.show(gluons))),
    end: connected.end,
  };
}

/** The host as a test drives it: each member runs the host's Effect, as
 * Matter's main does through `run`. The tests keep the old shape of their
 * calls; the host is the layer. What the window asks, it asks as one
 * connection, until `disconnect` ends it and starts the next. */
function hostHandle(runtime: HostRuntime, ports: Context.Context<HostPorts>) {
  const sync = <A, E>(effect: Effect.Effect<A, E, HostServices>) => runtime.runSync(effect);
  const servicesHeard = new Set<(event: LiveUpdate) => void>();
  const gluonsHeard = new Set<(changes: GluonChange[]) => void>();
  const windowOf = () =>
    connectionOf(runtime, (path, args) => {
      if (path === "matter.subscribeServices")
        for (const hear of servicesHeard) hear(args[0] as LiveUpdate);
      if (path === "matter.gluons.onChange")
        for (const hear of gluonsHeard) hear(args[0] as GluonChange[]);
    });
  let window = windowOf();
  const asWindow = <A, E>(effect: Effect.Effect<A, E, HostServices | Connection>) =>
    window.as(effect);
  const run = <A, E>(effect: Effect.Effect<A, E, HostServices>, signal?: AbortSignal) =>
    runtime.runPromise(untilAborted(effect, signal));
  const hearing = hearingOf(ports);
  const states = () => sync(QuarkStates.use(Effect.succeed));
  let disposed: Promise<void> | undefined;
  return {
    get state(): MatterState {
      return sync(Effect.flatMap(QuarkStates.use(Effect.succeed), (states) => states.raw));
    },
    /** The state as Matter publishes it, a failure standing over it. */
    get published(): MatterState {
      return SubscriptionRef.getUnsafe(states().state);
    },
    get quarks(): readonly InstalledQuark[] {
      return sync(Host.use((host) => host.quarks));
    },
    get heldInstallations(): readonly string[] {
      return sync(Host.use((host) => host.heldInstallations));
    },
    start: () => run(Host.use((host) => host.start)),
    apply: (next: readonly InstalledQuark[]) => run(Host.use((host) => host.apply(next))),
    startAgain: (id: string) => run(Host.use((host) => host.startAgain(id))),
    stop: () => run(Host.use((host) => host.stop())),
    restart: (quarks?: readonly InstalledQuark[]) => run(Host.use((host) => host.restart(quarks))),
    checkStopped: () => run(Host.use((host) => host.checkStopped)),
    bound: (identity: QuarkIdentity) => sync(QuarkStates.use((states) => states.bound(identity))),
    /** Stops every quark and ends the host's runtime; fails as the old host
     * did when a quark didn't clean up. */
    /** Stops every quark, and settles once what they logged is on disk; fails
     * as the old host did when a quark didn't clean up. The host stays, stopped:
     * what is asked of it after is refused as it was. */
    dispose() {
      disposed ??= (async () => {
        await run(Host.use((host) => host.stop())).catch(() => {});
        await run(QuarkLogs.use((logs) => logs.settled));
        const { hostStatus, hostError } = sync(QuarkStates.use((states) => states.raw));
        if (hostStatus === "failed") throw new Error(hostError ?? "The quark host failed");
      })();
      return disposed;
    },
    setPermissions: (permissions: Permissions) => sync(states().setPermissions(permissions)),
    setSeen: (ids: readonly string[]) => asWindow(states().setSeen(ids)),
    subscribe: (listener: (state: MatterState) => void) =>
      listening(runtime, states().published(listener)),
    subscribeServices: (listener: (event: LiveUpdate) => void) => {
      servicesHeard.add(listener);
      return () => void servicesHeard.delete(listener);
    },
    /** The window's gluons' changes, as main pushes them. */
    subscribeGluons: (listener: (changes: GluonChange[]) => void) => {
      gluonsHeard.add(listener);
      return () => void gluonsHeard.delete(listener);
    },
    watchGluons: (gluons: readonly GluonAddress[]) =>
      asWindow(Gluons.use((each) => each.show(gluons))),
    /** Another client connected beside the window. */
    connect: () => clientOf(runtime),
    subscribeLogs: (listener: (quarkId: string, line: string) => void) =>
      listening(
        runtime,
        QuarkLogs.use((logs) => logs.lines(({ quarkId, line }) => listener(quarkId, line))),
      ),
    writeLog: (quarkId: string, level: LogLevel, message: string) =>
      sync(QuarkLogs.use((logs) => logs.write(quarkId, level, message, undefined))),
    readLog: (quarkId: string, lines: number) =>
      run(QuarkLogs.use((logs) => logs.read(quarkId, lines))),
    call: (quarkId: string, call: MethodCall, signal?: AbortSignal) =>
      run(
        Router.use((router) => router.call(quarkId, call)),
        signal,
      ),
    callForRun: (quarkId: string, call: MethodCall, signal: AbortSignal, runOf: number) =>
      run(
        Router.use((router) => router.call(quarkId, call, runOf)),
        signal,
      ),
    watch: (quarkId: string, service: string, member: string, watch: string, input?: unknown) =>
      asWindow(
        Router.use((router) => router.watch(quarkId, service, member, watch, undefined, input)),
      ),
    watchForRun: (
      quarkId: string,
      service: string,
      member: string,
      watch: string,
      runOf: number,
      input?: unknown,
    ) =>
      asWindow(Router.use((router) => router.watch(quarkId, service, member, watch, runOf, input))),
    unwatch: (quarkId: string, watch: string) =>
      asWindow(Router.use((router) => router.unwatch(quarkId, watch))),
    /** The window's document goes: its connection ends, and the next is another. */
    disconnect: () => {
      const last = window;
      window = windowOf();
      return last.end();
    },
    askFork: (
      installation: string,
      fork: AgentForkRequest,
      placed?: (place: AgentForkPlace) => void,
    ) => run(Router.use((router) => router.askFork(installation, fork, placed))),
    copies: {
      plan: (installation: string, ask: CopyAsk) =>
        run(Router.use((router) => router.copies.plan(installation, ask))),
      open: (installation: string, copy: string) =>
        run(Router.use((router) => router.copies.open(installation, copy))),
    },
    runShell: (code: string, folder: string) =>
      run(Router.use((router) => router.runShell(code, folder))),
    runTool: (
      target: CallTarget,
      name: string,
      input: unknown,
      signal?: AbortSignal,
      turns?: PersonTurns,
      agent?: Caller,
      toolCall?: string,
    ) =>
      run(
        AgentTools.use((tools) => tools.runTool(target, name, input, turns, agent, toolCall)),
        signal,
      ),
    query: (name: string, input: unknown, signal?: AbortSignal) =>
      run(
        AgentTools.use((tools) => tools.query(name, input)),
        signal,
      ),
    tool: (name: string, viewer: ToolViewer = HOST_VIEWER) =>
      sync(AgentTools.use((tools) => tools.tool(name, viewer))),
    operation: (quarkId: string, named: string, viewer: ToolViewer = HOST_VIEWER) =>
      sync(AgentTools.use((tools) => tools.operation(quarkId, named, viewer))),
    quarkTools: (quarkId: string, viewer: ToolViewer = HOST_VIEWER) =>
      sync(AgentTools.use((tools) => tools.quarkTools(quarkId, viewer))),
    cardDocument: (quarkId: string, view: string, viewer: ToolViewer = HOST_VIEWER) =>
      sync(AgentTools.use((tools) => tools.cardDocument(quarkId, view, viewer))),
    revisionOf: (installation: string) =>
      sync(AgentTools.use((tools) => tools.revisionOf(installation))),
    /** What an agent's call of Matter's tool `tool` would do, as its quark describes it. */
    describeCall: (
      tool: string,
      input?: string,
      caller?: Parameters<ReturnType<typeof describeCall>>[2],
    ) =>
      run(
        Effect.gen(function* () {
          const ask = describeCall(yield* QuarkStates, yield* Router, yield* QuarkLogs);
          return yield* ask(tool, input, caller);
        }),
      ),
    describe: (agent: QuarkAgentCaller) =>
      runtime.runPromise(Context.get(ports, OwnAgents).describe(agent)),
    /** What happened to a surface, for the run of exactly that identity. */
    webEvent: (identity: QuarkIdentity, event: WebEvent) =>
      hearing.web.tellNow(identityKey(identity), event),
    /** The person set a secret: its run hears the key first, then its needs are read again. */
    async secretSet(identity: QuarkIdentity, key: string) {
      hearing.secrets.tellNow(identityKey(identity), key);
      await run(SetupNeeds.use((needs) => needs.refresh(identity)));
    },
    agentsNews: (installation: string, event: OwnAgentEvent) =>
      hearing.agents.tellNow(installation, event),
    refreshCallAgents: () => run(CallAgents.use((agents) => agents.refresh)),
    callAgentGone: (gone: (agent: Caller) => boolean) =>
      sync(CallAgents.use((agents) => agents.gone(gone))),
    gluons: {
      search: (quarkId: string, request: GluonSearch, signal?: AbortSignal) =>
        runtime.runPromise(
          untilAborted(
            Gluons.use((gluons) => gluons.search(quarkId, request)),
            signal,
            searchAborted,
          ),
        ),
      watch: (gluon: GluonAddress, hear: (state: GluonState | null) => void) =>
        listening(
          runtime,
          Gluons.use((gluons) => gluons.watch(gluon, hear)),
        ),
    },
    /** The host's services, for a test that runs an Effect of its own. */
    runtime,
    ports,
  };
}

/** A host as a test runs one: its ports are the test's stand-ins (`portsOf`). */
export type QuarkHost = ReturnType<typeof hostHandle>;

/** A host as a test runs one: its ports are the test's stand-ins (`portsOf`). */
export function testHost(
  installed: InstalledQuark[],
  home: string,
  options: TestHostOptions = {},
): QuarkHost {
  const { launch: given, processes, permissions, seen, activationMs, ...stands } = options;
  const ports = portsOf(stands);
  return hostHandle(
    hostRuntime(
      installed,
      home,
      {
        ...(given ? { launch: given } : {}),
        ...(processes ? { processes } : {}),
        ...(permissions ? { permissions } : {}),
        ...(seen ? { seen } : {}),
        ...(activationMs === undefined ? {} : { activationMs }),
      },
      ports,
    ),
    ports,
  );
}

/** What a test's Matter gives its endpoint and host, as main does. */
export interface SupervisorOptions extends TestPorts {
  launch: QuarkProcessLaunch;
  home: string;
  processes: ProcessRecords;
  permissions?: Permissions;
  installs?: TestMain["installs"];
  removals?: TestMain["removals"];
  marketplaces?: TestMain["marketplaces"];
  secretAsks?: TestMain["secrets"];
  schedules?: TestMain["schedules"];
  pages?: TestMain["pages"];
  installFailures?: TestMain["installFailures"];
  sources?: TestMain["sources"];
  outsideTold?: TestMain["outsideTold"];
  underCalls?: TestMain["underCalls"];
  turnNow?: TestMain["turnNow"];
  /** Hears each outside session that ends, by its public ID. */
  outsideEnded?: (session: string) => void;
}

/** Matter's main as a test runs it: the host's family, Matter's endpoint
 * beside it, and the window's calls by request ID, as main's IPC edge keeps them. */
export function testSupervisor(installed: InstalledQuark[], options: SupervisorOptions) {
  const {
    secrets,
    confirmations,
    generate,
    agents,
    releaseAgents,
    palette,
    web,
    notify,
    tellAgent,
    describeAgent,
    agentAccess,
    windows,
    launch: given,
    home,
    processes,
    permissions,
    ...endpointOptions
  } = options;
  const ports = portsOf({
    ...(secrets ? { secrets } : {}),
    ...(confirmations ? { confirmations } : {}),
    ...(generate ? { generate } : {}),
    ...(agents ? { agents } : {}),
    ...(releaseAgents ? { releaseAgents } : {}),
    ...(palette ? { palette } : {}),
    ...(web ? { web } : {}),
    ...(notify ? { notify } : {}),
    ...(tellAgent ? { tellAgent } : {}),
    ...(describeAgent ? { describeAgent } : {}),
    ...(agentAccess ? { agentAccess } : {}),
    ...(windows ? { windows } : {}),
  });
  const runtime = hostRuntime(
    installed,
    home,
    { launch: given, processes, ...(permissions ? { permissions } : {}) },
    ports,
    Effect.promise(() => processes.reap()),
  );
  const host = hostHandle(runtime, ports);
  const { secretAsks, outsideEnded, ...main } = endpointOptions;
  // Agents' tasks are main's from its start; the endpoint listens once asked.
  const tasks = ownTasks();
  let endpoint: Promise<TestEndpoint> | undefined;
  let quitting = false;
  const mcpEndpoint = (): Promise<TestEndpoint> => {
    if (quitting)
      return Promise.reject(
        matterFailureOf({
          code: "MATTER_QUITTING",
          message: "Matter is quitting; its endpoint is closed.",
        }),
      );
    endpoint ??= testEndpoint(host, home, {
      matter: true,
      tasks,
      main: { ...main, ...(secretAsks ? { secrets: secretAsks } : {}) },
      ...(outsideEnded ? { outsideEnded } : {}),
    }).catch((error: unknown) => {
      // A listener that couldn't start is tried again by the next caller.
      endpoint = undefined;
      throw error;
    });
    return endpoint;
  };
  /** The window's calls in progress, by request ID, for its cancellations. */
  const calls = new Map<string, AbortController>();
  const tracked = <A>(requestId: string, send: (signal: AbortSignal) => Promise<A>) => {
    if (calls.has(requestId)) return Promise.reject(new Error("Duplicate request ID"));
    const controller = new AbortController();
    calls.set(requestId, controller);
    return send(controller.signal).finally(() => calls.delete(requestId));
  };
  return {
    get state() {
      return host.published;
    },
    get quarks() {
      return host.quarks;
    },
    get heldInstallations() {
      return host.heldInstallations;
    },
    bound: host.bound,
    subscribe: host.subscribe,
    subscribeServices: host.subscribeServices,
    subscribeGluons: host.subscribeGluons,
    watchGluons: host.watchGluons,
    connect: host.connect,
    searchGluons: (quarkId: string, requestId: string, request: GluonSearch) =>
      tracked(requestId, (signal) => host.gluons.search(quarkId, request, signal)),
    setPermissions: host.setPermissions,
    callAgentGone: host.callAgentGone,
    secretSet: host.secretSet,
    agentsNews: host.agentsNews,
    writeLog: host.writeLog,
    watch: (
      quarkId: string,
      service: string,
      member: string,
      watch: string,
      runOf: number,
      input?: unknown,
    ) => host.watchForRun(quarkId, service, member, watch, runOf, input),
    unwatch: host.unwatch,
    call: (quarkId: string, requestId: string, call: MethodCall) =>
      tracked(requestId, (signal) => host.call(quarkId, call, signal)),
    callForRun: (quarkId: string, requestId: string, call: MethodCall, runOf: number) =>
      tracked(requestId, (signal) => host.callForRun(quarkId, call, signal, runOf)),
    cancel: (requestId: string, reason = "Request cancelled") =>
      calls.get(requestId)?.abort(new Error(reason)),
    runTool: (installation: string, name: string, input: unknown) => {
      const quark = host.quarks.find((each) => each.installation === installation);
      if (!quark) return Promise.reject(new Error("That quark was removed or installed again."));
      return host.runTool(identityOf(quark), name, input);
    },
    /** Starts the quarks, then the endpoint; a failure stands over the state. */
    start() {
      // After a stop, a fresh start, as a new host was.
      void (hostStops(host.state) ? host.restart() : host.start())
        .then(() => mcpEndpoint())
        .catch((error: unknown) => runtime.runSync(Host.use((each) => each.failed(error))));
    },
    stop: host.stop,
    /** As main's change does: a running host takes the set; a stopped one starts again on it. */
    async apply(quarks: InstalledQuark[]) {
      if (hostStops(host.state)) {
        await this.restart(quarks);
        return true;
      }
      return host.apply(quarks);
    },
    startAgain: host.startAgain,
    /** Stops every quark and starts them again on `quarks`; refused while one is held. */
    async restart(quarks?: InstalledQuark[]) {
      await host.stop();
      await host.checkStopped();
      void host.restart(quarks).catch(() => {});
    },
    mcpEndpoint,
    /** Nothing an installation's agents held opens the endpoint again. */
    async revokeAgentTokens(installation: string) {
      (await endpoint?.catch(() => undefined))?.revokeAgentTokens(installation);
    },
    onTaskEnded: (listener: (task: Task) => void) => tasks.handle.onEnded(listener),
    /** Matter quits: tasks are interrupted, the quarks stop, the endpoint closes. */
    async close() {
      quitting = true;
      tasks.handle.interrupt();
      await host.dispose().catch(() => {});
      await (await endpoint?.catch(() => undefined))?.close();
    },
    host,
  };
}
export type Supervisor = ReturnType<typeof testSupervisor>;

/** Waits on the host's published state, including a change already made. */
export function untilHost(host: QuarkHost, ready: (state: MatterState) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (state: MatterState) => {
      if (!ready(state)) return;
      stop();
      resolve();
    };
    const stop = host.subscribe(check);
    onTestFinished(() => {
      stop();
    });
    check(host.state);
  });
}

/** The dev kit command global-setup made, as a test runs it itself. */
export const KIT_COMMAND = resolve("src/sdk/dist/matter-quark.mjs");
/** How tests' installers build: with this checkout's packages. */
export const buildEnvironment = {
  packages: resolve("node_modules"),
  node: process.execPath,
  // A test ends what it starts.
  track: () => () => {},
};

/** A tool's answer as an agent reads it: its text, as the JSON it is. */
export async function toolValue(host: QuarkHost, name: string, input: unknown = {}) {
  const [first] = CallToolResultSchema.parse(await host.query(name, input)).content;
  if (first?.type !== "text") return null;
  try {
    return JSON.parse(first.text) as unknown;
  } catch {
    return first.text;
  }
}
