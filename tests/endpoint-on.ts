import type { ComputerToolCall, SubagentCall } from "../src/agent/protocol.ts";
import type { SubagentResult } from "../src/agent/subagents.ts";
import type { ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import type { ComputerChange } from "../src/home/computer.ts";
// Matter's endpoint as tests run it: `EndpointAccess`, `Tasks`, Matter's own
// tools and the routes, over a test's host, with main played by the test's
// own answers. The tests keep the old shape of their calls; the endpoint is
// the layers.

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { UnderCall } from "../src/agent/protocol.ts";
import type { DrawnPage } from "../src/contract/desk-web.ts";
import { Home } from "../src/home/home.ts";
import type { PageDraft } from "../src/home/transcript.ts";
import { type Caller, outsideCaller, type QuarkAgentCaller } from "../src/quark-host/callers.ts";
import { endpointLayer } from "../src/quark-host/endpoint.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { Gluons } from "../src/quark-host/gluon-hub.ts";
import type { LookChange } from "../src/quark-host/matter-tools/appearance.ts";
import type { QuarkOffer } from "../src/quark-host/matter-tools/quarks.ts";
import type { McpRequest, QuarkTools } from "../src/quark-host/matter-tools/table.ts";
import { MatterTools } from "../src/quark-host/matter-tools.ts";
import type { PersonTurns } from "../src/quark-host/person-turns.ts";
import {
  type AskContext,
  type KitNow,
  type KnownEngine,
  MainRequests,
  type PortFailure,
  Windows,
} from "../src/quark-host/ports.ts";
import type { HostServices } from "../src/quark-host/quark-host.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { type Task, Tasks } from "../src/quark-host/tasks.ts";
import type { AgentEngineOptions } from "../src/sdk/agent-state.ts";
import type { MatterState } from "../src/sdk/contracts.ts";
import type { ConversationAddress, HelperConversation } from "../src/sdk/conversations.ts";
import type { QuarkInstallFailure } from "../src/sdk/desktop.ts";
import type { GluonPage, GluonSearch } from "../src/sdk/gluons.ts";
import type { MatterToolName } from "../src/sdk/matter-names.ts";
import { personSkillsFolder } from "../src/sdk/person-skills-folder.ts";
import type { WindowReply, WindowRequest } from "../src/sdk/windows.ts";
import { type QuarkHost, testHost } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** One of main's requests as a test answers it, as main's promise code did. */
export type Answer<Request> = (
  request: Request,
  signal: AbortSignal,
  turns?: PersonTurns,
  asker?: AskContext["asker"],
) => Promise<unknown>;

/** What a test's main answers Matter's tools: each refuses unless the test gives its own. */
export interface TestMain {
  readonly windows?: Answer<WindowRequest>;
  readonly installs?: Answer<import("../src/sdk/quark-installs.ts").QuarkInstallRequest>;
  readonly removals?: Answer<import("../src/sdk/quark-installs.ts").QuarkRemoveRequest>;
  readonly quarkSwitches?: Answer<import("../src/sdk/quark-installs.ts").QuarkSwitchRequest>;
  readonly quarkRestarts?: (
    request: import("../src/sdk/quark-installs.ts").QuarkRestartRequest,
  ) => Promise<unknown>;
  readonly marketplaces?: Answer<import("../src/sdk/marketplace-requests.ts").MarketplaceRequest>;
  readonly secrets?: Answer<import("../src/quark-host/matter-tools/asks.ts").SecretAsk>;
  readonly schedules?: Answer<import("../src/quark-host/matter-tools/asks.ts").ScheduleAsk>;
  /** Whether devices reach Matter, and a turn of it, `on` the request. */
  readonly remoteAccess?: {
    read(): Promise<unknown>;
    set: Answer<boolean>;
    pair?: Answer<undefined>;
  };
  /** The computers this one reaches, this computer's rename, and a removal by name. */
  readonly computers?: {
    read(): Promise<unknown>;
    rename(change: ComputerChange): Promise<unknown>;
    remove: Answer<string>;
    update?: Answer<string>;
    add?: Answer<undefined>;
  };
  /** This computer's look, read and changed. */
  readonly look?: {
    read(): Promise<unknown>;
    set(change: LookChange): Promise<unknown>;
  };
  readonly gluons?: {
    search(quarkId: string, request: GluonSearch, signal?: AbortSignal): Promise<GluonPage>;
  };
  readonly pages?: {
    draw(html: string, seen: boolean, signal?: AbortSignal): Promise<DrawnPage>;
    show(conversation: ConversationAddress, page: PageDraft): Promise<void>;
  };
  readonly installFailures?: () => readonly QuarkInstallFailure[];
  /** Matter's kit and its workshop as the Quarks page shows them: ready when not given. */
  readonly kit?: () => KitNow;
  readonly sources?: {
    write(quarkId: string): Promise<{ folder: string }>;
    upstream(quarkId: string): Promise<unknown>;
    updateOf(quarkId: string): QuarkOffer | undefined;
  };
  readonly outsideTold?: () => string | undefined;
  /** The Matter running, as the endpoint names itself. */
  readonly version?: string;
  /** The engines main says the person has, and each one's choices by
   * engine; `read` hears each engine read whole, which would start it. */
  readonly engines?: {
    known(): readonly KnownEngine[];
    held(engine: string): AgentEngineOptions | undefined;
    read(engine: string): AgentEngineOptions | undefined;
  };
  readonly underCalls?: (to: ConversationAddress, shown: UnderCall) => void;
  /** A call of the subagent tools, as the caller's conversation answers it. */
  readonly subagents?: (to: ConversationAddress, call: SubagentCall) => SubagentResult;
  /** The turn a conversation says runs as a call starts; none by default. */
  readonly turnNow?: (to: ConversationAddress) => string | null;
  /** The computers an agent's `on` names, and their tools' answers. */
  readonly elsewhere?: {
    on(
      on: string,
    ): Effect.Effect<{ id: string; name: string; device: string } | undefined, PortFailure>;
    /** Its answer there, or an Effect of it, which may hold or fail as a read there does. */
    tool(
      computer: string,
      call: ComputerToolCall,
    ): ComputerToolAnswer | Effect.Effect<ComputerToolAnswer, PortFailure>;
  };
}

const none = (what: string) => () => Promise.reject(new Error(`No ${what} in this test`));

/** A stand-in's promise as its port's Effect: what it rejects with is the port's failure. */
const fromPromise = <A>(work: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, PortFailure> =>
  Effect.tryPromise({ try: work, catch: (error) => error as PortFailure });

/** A test's main, answering with the test's promises. */
function mainOf(given: TestMain = {}): MainRequests["Service"] {
  const asked =
    <Request, Reply>(answer: Answer<Request> | undefined, what: string) =>
    (request: Request, context: AskContext) =>
      fromPromise((signal) =>
        (answer ?? none(what))(request, signal, context.turns, context.asker),
      ) as Effect.Effect<Reply, PortFailure>;
  const { sources, pages, underCalls, outsideTold, engines } = given;
  return MainRequests.of({
    install: asked(given.installs, "installs"),
    remove: asked(given.removals, "removals"),
    switchQuark: asked(given.quarkSwitches, "quark switches"),
    restartQuark: (request) =>
      fromPromise(() => (given.quarkRestarts ?? none("quark restarts"))(request)) as Effect.Effect<
        never,
        PortFailure
      >,
    marketplace: asked(given.marketplaces, "marketplaces"),
    secret: asked(given.secrets, "secrets"),
    schedule: asked(given.schedules, "schedules"),
    remoteAccess: given.remoteAccess
      ? (fromPromise(() => given.remoteAccess?.read() ?? Promise.resolve()) as Effect.Effect<
          never,
          PortFailure
        >)
      : nothing.remoteAccess,
    remoteAccessSet: asked(given.remoteAccess?.set, "remote access"),
    remoteAccessPair: (context) =>
      asked<undefined, never>(given.remoteAccess?.pair, "pairing")(undefined, context),
    computers: given.computers
      ? (fromPromise(() => given.computers?.read() ?? Promise.resolve()) as Effect.Effect<
          never,
          PortFailure
        >)
      : nothing.computers,
    computerRename: (change) =>
      given.computers
        ? (fromPromise(() => given.computers?.rename(change) ?? Promise.resolve()) as Effect.Effect<
            never,
            PortFailure
          >)
        : nothing.computerRename(change),
    computerRemove: asked(given.computers?.remove, "computers"),
    computerUpdate: asked(given.computers?.update, "computers"),
    computerAdd: (context) =>
      asked<undefined, never>(given.computers?.add, "adding")(undefined, context),
    computerOn: (on) => given.elsewhere?.on(on) ?? nothing.computerOn(on),
    computerTool: (computer, call, within) =>
      given.elsewhere
        ? Effect.suspend(() => {
            const answered = given.elsewhere?.tool(computer, call) ?? { content: [] };
            return Effect.isEffect(answered) ? answered : Effect.succeed(answered);
          })
        : nothing.computerTool(computer, call, within),
    appearance: given.look
      ? (fromPromise(() => given.look?.read() ?? Promise.resolve()) as Effect.Effect<
          never,
          PortFailure
        >)
      : nothing.appearance,
    appearanceSet: (change) =>
      given.look
        ? (fromPromise(() => given.look?.set(change) ?? Promise.resolve()) as Effect.Effect<
            never,
            PortFailure
          >)
        : nothing.appearanceSet(change),
    installFailures: Effect.sync(() => given.installFailures?.() ?? []),
    kit: given.kit ? Effect.sync(given.kit) : nothing.kit,
    source: (quarkId) =>
      sources ? fromPromise(() => sources.write(quarkId)) : nothing.source(quarkId),
    upstream: (quarkId) =>
      sources ? fromPromise(() => sources.upstream(quarkId)) : nothing.upstream(quarkId),
    updateOf: (quarkId) => Effect.sync(() => sources?.updateOf(quarkId)),
    drawPage: (html, seen) =>
      pages
        ? fromPromise((signal) => pages.draw(html, seen, signal))
        : nothing.drawPage(html, seen),
    showPage: (conversation, page) =>
      pages
        ? fromPromise(() => pages.show(conversation, page))
        : nothing.showPage(conversation, page),
    subagent: (conversation, call) =>
      given.subagents
        ? Effect.sync(() => given.subagents?.(conversation, call) ?? { text: "", failed: true })
        : nothing.subagent(conversation, call),
    linked: (caller, call) => nothing.linked(caller, call),
    underCall: underCalls && {
      turnNow: (to) => Effect.sync(() => given.turnNow?.(to) ?? null),
      show: (to, shown) => Effect.sync(() => underCalls(to, shown)),
    },
    outsideTold: Effect.sync(() => outsideTold?.()),
    version: given.version ?? nothing.version,
    engines: engines ? Effect.sync(() => engines.known()) : nothing.engines,
    engineOptions: (engine, held) =>
      engines
        ? Effect.sync(() => (held ? engines.held(engine) : engines.read(engine)))
        : nothing.engineOptions(engine, held),
  });
}
/** Main as an endpoint with none has it: what a test doesn't give answers so. */
const nothing = Effect.runSync(
  MainRequests.use(Effect.succeed).pipe(Effect.provide(MainRequests.layerNone)),
);

/** What a test gives Matter's tools in main's place, and a state of its own. */
export interface ToolsOptions {
  readonly main?: TestMain;
  /** Matter's state as Matter's own tools read it, in place of the host's. */
  readonly state?: MatterState;
  /** How long a call runs before it becomes a task: Matter's 30 s by default. */
  readonly afterMs?: number;
}

/** What Matter's tools run over, in a test: the host's services, its ports,
 * main's answers in place of main, and the test's own state where it gives one. */
const toolsOver = (host: QuarkHost, home: string, options: ToolsOptions) => {
  const hostContext = host.runtime.runSync(Effect.context<HostServices>());
  const main = options.main ?? {};
  const overrides = Context.mergeAll(
    Context.make(MainRequests, mainOf(main)),
    Context.make(Home, { path: home }),
    ...(main.windows
      ? [
          Context.make(Windows, {
            request: (request: WindowRequest) =>
              fromPromise((signal) =>
                (main.windows as Answer<WindowRequest>)(request, signal),
              ) as Effect.Effect<WindowReply, PortFailure>,
          }),
        ]
      : []),
    ...(main.gluons
      ? [
          Context.make(Gluons, {
            ...Context.get(hostContext, Gluons),
            search: (quarkId: string, request: GluonSearch) =>
              fromPromise((signal) =>
                (main.gluons as NonNullable<TestMain["gluons"]>).search(quarkId, request, signal),
              ),
          }),
        ]
      : []),
  );
  const states = options.state
    ? Layer.effect(
        QuarkStates,
        Effect.gen(function* () {
          const own = Context.get(hostContext, QuarkStates);
          return { ...own, state: yield* SubscriptionRef.make(options.state as MatterState) };
        }),
      )
    : Layer.succeed(QuarkStates, Context.get(hostContext, QuarkStates));
  return { hostContext, overrides, states };
};

/** Tasks as the old tests read them: promises and throws, over the service. */
export interface TestTasks {
  status(id: string, by: Caller): CallToolResult;
  cancel(id: string, by: Caller): CallToolResult;
  ended(id: string): Promise<void>;
  onEnded(listener: (task: Task) => void): () => void;
  /** Matter quits: Tasks' scope closes. */
  interrupt(): void;
  readonly service: Tasks["Service"];
}

function tasksHandle(service: Tasks["Service"], scope: Scope.Closeable): TestTasks {
  return {
    status: (id, by) => Effect.runSync(service.status(id, by)),
    cancel: (id, by) => Effect.runSync(service.cancel(id, by)),
    ended: (id) => Effect.runPromise(service.ended(id)),
    onEnded: (listener) => {
      const heard = Effect.runSync(Scope.make());
      Effect.runSync(Scope.provide(service.heard(listener), heard));
      return () => void Effect.runFork(Scope.close(heard, Exit.void));
    },
    interrupt: () => void Effect.runFork(Scope.close(scope, Exit.void)),
    service,
  };
}

/** Tasks of their own scope, which `interrupt` closes as Matter's quit does. */
export const ownTasks = (afterMs?: number) => {
  const scope = Effect.runSync(Scope.make());
  const service = Context.get(
    Effect.runSync(
      Layer.buildWithScope(afterMs === undefined ? Tasks.layer : Tasks.layerAfter(afterMs), scope),
    ),
    Tasks,
  );
  return { scope, service, handle: tasksHandle(service, scope) };
};

/** For a test that calls Matter's own tools directly, outside an MCP request. */
const noQuarkTools: QuarkTools = {
  list: () => Effect.die(new Error("No quark tools outside an MCP request")),
  one: () => Effect.die(new Error("No quark tools outside an MCP request")),
  call: () => Effect.die(new Error("No quark tools outside an MCP request")),
};

/** An MCP request from an agent other than Matter's, with no quark tools. */
export function agentRequest(caller: Caller = outsideCaller("s1")): McpRequest {
  return { quarks: noQuarkTools, caller };
}

/** Matter's own tools as a test calls them directly, over `host` (an empty
 * one by default), with the test's main and state. */
export function testTools(home: string, options: ToolsOptions & { host?: QuarkHost } = {}) {
  const host = options.host ?? testHost([], home);
  const { hostContext, overrides, states } = toolsOver(host, home, options);
  const tasks = ownTasks(options.afterMs);
  const runtime = ManagedRuntime.make(
    MatterTools.layer(personSkillsFolder(home)).pipe(
      Layer.provide(states),
      Layer.provide(
        Layer.succeedContext(
          Context.mergeAll(hostContext, host.ports, Context.make(Tasks, tasks.service), overrides),
        ),
      ),
    ),
  );
  const tools = runtime.runSync(MatterTools.use(Effect.succeed));
  return {
    call: (name: MatterToolName | string, args: unknown, request: McpRequest = agentRequest()) =>
      runtime.runPromise(tools.call(name as MatterToolName, args, request)),
    tasks: tasks.handle,
    async dispose() {
      await runtime.dispose();
      await Effect.runPromise(Scope.close(tasks.scope, Exit.void));
    },
  };
}

/** The endpoint as the old tests reach it. */
export interface TestEndpoint {
  readonly url: string;
  readonly token: string;
  readonly agentToken: string;
  issueAgentToken(agent: QuarkAgentCaller): string;
  issueHelperToken(helper: HelperConversation, from?: string): string;
  revokeAgentTokens(installation: string): void;
  readonly tasks: TestTasks;
  close(): Promise<void>;
}

/** Matter's endpoint over `host` (an empty one when none serves), with
 * Matter's own tools when `matter` is given, as main runs it. */
export async function testEndpoint(
  host: QuarkHost | undefined,
  home: string,
  options: ToolsOptions & {
    readonly matter?: boolean;
    /** Hears each outside session that ends, by its public ID. */
    readonly outsideEnded?: (session: string) => void;
    /** Tasks made before the endpoint, as main's are. */
    readonly tasks?: ReturnType<typeof ownTasks>;
  } = {},
): Promise<TestEndpoint> {
  const serving = host ?? testHost([], home);
  const { hostContext, overrides, states } = toolsOver(serving, home, options);
  const tasks = options.tasks ?? ownTasks(options.afterMs);
  const accessLayer = options.outsideEnded
    ? Layer.effect(
        EndpointAccess,
        Effect.gen(function* () {
          const access = yield* EndpointAccess;
          return EndpointAccess.of({
            ...access,
            endSession: (key) =>
              Effect.tap(access.endSession(key), (ended) =>
                Effect.sync(() => ended !== undefined && options.outsideEnded?.(ended)),
              ),
          });
        }),
      ).pipe(Layer.provide(EndpointAccess.layer))
    : EndpointAccess.layer;
  const base = Layer.succeedContext(
    Context.mergeAll(hostContext, serving.ports, Context.make(Tasks, tasks.service), overrides),
  );
  const routes = endpointLayer.pipe(
    Layer.provideMerge(accessLayer),
    Layer.provide(
      options.matter
        ? MatterTools.layer(personSkillsFolder(home)).pipe(
            Layer.provide(states),
            Layer.provide(base),
          )
        : Layer.empty,
    ),
    Layer.provide(base),
  );
  const runtime = ManagedRuntime.make(routes);
  const access = await runtime.runPromise(EndpointAccess.use(Effect.succeed));
  // A listener that couldn't start says why in its owner's words, and keeps nothing.
  const address = await runtime.runPromiseExit(
    Effect.mapError(access.address, ({ cause }) => cause),
  );
  if (Exit.isFailure(address)) {
    await runtime.dispose();
    if (!host) await serving.runtime.dispose();
    if (!options.tasks) await Effect.runPromise(Scope.close(tasks.scope, Exit.void));
    throw Cause.squash(address.cause);
  }
  const { url, token, agentToken } = address.value;
  return {
    url,
    token,
    agentToken,
    issueAgentToken: (agent) => Effect.runSync(access.issue(agent)),
    issueHelperToken: (helper, from) => Effect.runSync(access.issueHelper(helper, from)),
    revokeAgentTokens: (installation) => Effect.runSync(access.revoke(installation)),
    tasks: tasks.handle,
    async close() {
      await Effect.runPromise(Scope.close(tasks.scope, Exit.void));
      await runtime.dispose();
      if (!host) await serving.runtime.dispose();
    },
  };
}

/** Matter's endpoint with Matter's tools over a host with no quarks, main
 * played by `main` (refusing whatever it doesn't give), in a home of its own:
 * `EndpointAccess` and `Tasks` for the test to reach. */
export const endpointOn = (
  main: Partial<MainRequests["Service"]> = {},
  /** An endpoint already listening, whose routes alone this makes, as main's
   * quit closes them before it. */
  given?: { readonly access: EndpointAccess["Service"]; readonly home: string },
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const home = given?.home ?? (yield* Effect.promise(() => tempFolder("endpoint")));
      const host = testHost([], home);
      yield* Effect.addFinalizer(() => Effect.promise(() => host.runtime.dispose()));
      const hostContext = host.runtime.runSync(Effect.context<HostServices>());
      return endpointLayer.pipe(
        Layer.provideMerge(
          given ? Layer.succeed(EndpointAccess, given.access) : EndpointAccess.layer,
        ),
        Layer.provideMerge(MatterTools.layer(personSkillsFolder(home))),
        Layer.provideMerge(Tasks.layer),
        Layer.provide(Layer.succeed(MainRequests, MainRequests.of({ ...nothing, ...main }))),
        Layer.provide(
          Layer.succeedContext(
            Context.mergeAll(hostContext, host.ports, Context.make(Home, { path: home })),
          ),
        ),
      );
    }),
  );
