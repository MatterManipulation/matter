// `runQuark`: the project's quark, built and run as Matter runs it, in real
// processes in a home of the test's own. This file puts the run together:
// the home (`hosted-home.ts`), what stands in for the person and Matter's
// own parts (`hosted-person.ts`), Matter's host and endpoint, and how the
// test reaches the quark through them (`hosted-calls.ts`,
// `endpoint-client.ts`).

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf } from "../contract/quark-identity.ts";
import { Home as HomePath } from "../home/home.ts";
import { processRecords } from "../home/processes.ts";
import { ledgerOf, ProcessLedger } from "../owned-process.ts";
import { AgentTools } from "../quark-host/agent-tools.ts";
import { type Caller, HOST_VIEWER, outsideCaller, quarkCaller } from "../quark-host/callers.ts";
import { endpointLayer } from "../quark-host/endpoint.ts";
import { EndpointAccess } from "../quark-host/endpoint-access.ts";
import { Gluons } from "../quark-host/gluon-hub.ts";
import { type HostPorts, MainRequests, PaletteSink } from "../quark-host/ports.ts";
import { type HostServices, hostLayer, QuarkHost } from "../quark-host/quark-host.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Router } from "../quark-host/router.ts";
import { Tasks } from "../quark-host/tasks.ts";
import { matterFailureOf } from "../sdk/coded-error.ts";
import { failureOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { PaletteRun } from "../sdk/palette.ts";
import { allowedActionRefusal } from "../server/allowed-actions.ts";
import { Palettes, ToolNoLongerAvailable } from "../server/palette.ts";
import type { AgentUnderTest, HostedQuarkUnderTest, RunQuark, RunQuarkOptions } from "./api.ts";
import { endpointClient } from "./endpoint-client.ts";
import { hostedCalls } from "./hosted-calls.ts";
import { hostedHome } from "./hosted-home.ts";
import { standIns } from "./hosted-person.ts";

export type {
  AgentRequest,
  AgentUnderTest,
  Asked,
  Following,
  HostedQuarkUnderTest,
  PersonAnswer,
  PersonOptions,
  ProviderItems,
  QuarkUnderTest,
  RunQuark,
  RunQuarkOptions,
  ScriptedAgent,
  ScriptedAgentMessage,
  ScriptedAgents,
  StartQuarkOptions,
} from "./api.ts";
export { startQuark, testPoller, testProcesses } from "./start-quark.ts";
export { testClient } from "./test-client.ts";
export { type Dismissed, type TestFrameActions, testFrame } from "./test-frame.ts";
export {
  type TestGluonFound,
  type TestGluonQuark,
  type TestGluonShowing,
  type TestGluonsOptions,
  testGluons,
} from "./test-gluons.ts";
export {
  type TestLoopbackForward,
  type TestLoopbackOptions,
  testLoopback,
} from "./test-loopback.ts";
export { type TestComputer, type TestPeerRequest, testPeers } from "./test-peers.ts";
export {
  type TestWebPagesOptions,
  type TestWebPlaceKind,
  testWebPages,
} from "./test-web-pages.ts";
export {
  type PortCall,
  type TestProblem,
  type TestQuarkScope,
  type TestWindow,
  type TestWindowOptions,
  type TestWindowPort,
  type TestWindowRequest,
  testFailure,
  testWindowPort,
} from "./window-port.ts";

type Home = Effect.Success<ReturnType<typeof hostedHome>>;

/** A failure the host refused, as a test reads one of Matter's. */
const refused = (error: unknown) => matterFailureOf(failureOf(error));

/** Matter's host for the home, with the person's allowed actions and the
 * palette indexes it accepted. A restart stops its quarks and starts them
 * again, as Matter's own restart does; the grants and the indexes stay. */
const hostedMatter = (
  { home, installed, quark, launch }: Home,
  portsWith: (
    palette: PaletteSink["Service"],
    decide: (
      identity: import("../contract/quark-identity.ts").QuarkIdentity,
      permission: string,
      on: boolean,
    ) => Effect.Effect<boolean, Error>,
  ) => Context.Context<HostPorts>,
  options: Pick<RunQuarkOptions, "permissions" | "providerPermissions">,
) =>
  Effect.gen(function* () {
    /** The installed quark of that ID: the one under test, or a provider beside it. */
    const installedAs = (id: string) => {
      const found = installed.find((each) => each.manifest.id === id);
      if (!found) throw new Error(`${id} isn't installed beside the quark under test`);
      return found;
    };
    /** Each installation's grants, the quark under test's and its providers'. */
    const grants = new Map<string, Record<string, boolean | undefined>>([
      [quark.installation, { ...options.permissions }],
      ...Object.entries(options.providerPermissions ?? {}).map(
        ([id, given]) => [installedAs(id).installation, { ...given }] as const,
      ),
    ]);
    const permissions = () => ({
      installations: Object.fromEntries(
        [...grants].map(([installation, each]) => [
          installation,
          Object.fromEntries(
            Object.entries(each).flatMap(([key, on]) =>
              on === undefined ? [] : [[key, on] as const],
            ),
          ),
        ]),
      ),
      seeWindows: true,
    });
    const statesContext = yield* Layer.build(
      QuarkStates.layer({
        installed,
        permissions: permissions(),
        // As if each quark's window were on screen: its paced checks run as they would there.
        seen: installed.map((each) => each.manifest.id),
      }),
    );
    const states = Context.get(statesContext, QuarkStates);
    const state = () => SubscriptionRef.getUnsafe(states.state);
    const palettes = Context.get(yield* Layer.build(Palettes.layer), Palettes);
    // Read in the turn, as the person's search reads it.
    const now = Effect.runSyncWith(yield* Effect.context<never>());
    const running = (installation: string) =>
      state().quarks.some((each) => each.installation === installation && each.status === "ready");
    const permit = (permission: string, on: boolean, of = quark) =>
      Effect.try({
        try: () => {
          const refusal = allowedActionRefusal(
            of,
            state().quarks.find((each) => each.installation === of.installation),
            of.revision,
            permission,
            on,
          );
          if (refusal) throw refusal;
          grants.set(of.installation, { ...grants.get(of.installation), [permission]: on });
        },
        catch: refused,
      }).pipe(Effect.andThen(() => states.setPermissions(permissions())));
    const ports = portsWith(
      PaletteSink.of({
        published: (identity, run, entries, search) =>
          palettes.published(identity, run, entries, search),
      }),
      // As Matter's card writes the person's answer: only while still undecided.
      (identity, permission, on) =>
        Effect.suspend(() => {
          const of = installedAs(identity.id);
          return grants.get(of.installation)?.[permission] === undefined
            ? Effect.as(permit(permission, on, of), true)
            : Effect.succeed(false);
        }),
    );
    const records = processRecords(home);
    const family = yield* Layer.build(
      hostLayer({ launch, processes: records }).pipe(Layer.provideMerge(QuarkLogs.layer)),
    ).pipe(
      Effect.provide(
        Context.mergeAll(
          statesContext,
          ports,
          Context.make(HomePath, { path: home }),
          Context.make(
            ProcessLedger,
            ledgerOf((pid) => records.track(pid)),
          ),
        ),
      ),
    );
    const context: Context.Context<HostServices> = Context.merge(family, statesContext);
    const host = Context.get(context, QuarkHost);
    yield* host.start;
    return {
      context,
      ports,
      palettes: {
        snapshot: () => now(palettes.snapshot),
        operation: (picked: PaletteRun) => palettes.operation(picked, running),
      },
      state,
      stop: host.stop(),
      restart: Effect.orDie(host.restart()),
      /** Turns an allowed action of `of` on or off, as Settings does and refuses. */
      permit,
      installedAs,
    };
  });

/** The quark's palette as the person's search has it: its accepted index,
 * and an entry or action run as picking it does. A place is recorded as a
 * view opened. */
const paletteOf = (
  matter: Effect.Success<ReturnType<typeof hostedMatter>>,
  id: string,
  opened: { view: string; props?: JsonValue }[],
): HostedQuarkUnderTest["palette"] => {
  const index = () => matter.palettes.snapshot().find((each) => each.quark === id);
  return {
    get entries() {
      return index()?.entries ?? [];
    },
    run: (entry, action) =>
      Effect.gen(function* () {
        const now = index();
        const target = now?.entries.find((item) => item.id === entry);
        const selected =
          action === undefined
            ? target?.target
            : target?.actions?.find((item) => item.id === action)?.target;
        if (selected?.kind === "place") {
          opened.push({
            view: selected.view,
            ...(selected.params === undefined ? {} : { props: selected.params }),
          });
          return;
        }
        const { target: run, run: published } = yield* matter.palettes.operation({
          quark: id,
          generation: now?.generation ?? -1,
          entry,
          ...(action === undefined ? {} : { action }),
        });
        // As main runs it: in the run that published the index.
        if (run.kind === "method") {
          yield* Router.use((router) =>
            router.call(
              id,
              {
                service: `${id}.${run.service}`,
                member: run.member,
                ...(run.input === undefined ? {} : { input: run.input }),
              },
              published,
            ),
          );
          return;
        }
        const tools = yield* AgentTools;
        // As main runs a palette entry's tool: by the member its entry names.
        const tool = (yield* tools.quarkTools(id, HOST_VIEWER)).find(
          ({ operation }) => operation.member === run.operation,
        );
        if (!tool) return yield* Effect.fail(new ToolNoLongerAvailable());
        yield* tools.runTool(
          id,
          tool.operation.name,
          run.input ?? {},
          undefined,
          undefined,
          undefined,
          published,
        );
      }).pipe(Effect.provide(matter.context), Effect.mapError(refused), Effect.asVoid),
  };
};

/**
 * Runs the quark's real processes in a temporary Matter home, on the live clock.
 *
 * Builds the project's quark and starts it as Matter does until the test's
 * scope ends, which stops it and removes the home. Use `startQuark` to run
 * in-process on the test's clock instead.
 */
export const runQuark: RunQuark = (options = {}) =>
  Effect.gen(function* () {
    const home = yield* hostedHome(options);
    const { quark } = home;
    const { id } = quark.manifest;
    const { ports, record, agentRecord, emitTo } = standIns(options, quark);
    const matter = yield* hostedMatter(home, ports, options);
    // Matter's endpoint over the host, with no main to ask: only the quarks' tools.
    const served = yield* Layer.build(
      endpointLayer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(EndpointAccess.layer, Tasks.layer, MainRequests.layerNone),
        ),
        Layer.provide(
          Layer.succeedContext(
            Context.mergeAll(
              matter.context,
              matter.ports,
              Context.make(HomePath, { path: home.home }),
            ),
          ),
        ),
      ),
    );
    const access = Context.get(served, EndpointAccess);
    const tasks = Context.get(served, Tasks);
    const client = endpointClient(yield* access.address.pipe(Effect.orDie), tasks);
    const calls = hostedCalls({
      context: matter.context,
      installed: home.installed,
      quark,
      client,
    });
    /** Each raw call that became a task, by the task's ID: the agent that
     * made it, which alone reads and cancels it. */
    const startedBy = new Map<string, Caller>();
    /** The runner's client as tasks know it: every agent outside Matter is one. */
    const outside = outsideCaller("@matter/testing");
    /** An agent, as tasks know it (`by`) and by the token its calls carry,
     * both read as each call is made: one of the quark's own is the life its
     * key has then, as the endpoint reads it. */
    const agentClient = (by: () => Caller, token?: Effect.Effect<string>): AgentUnderTest => ({
      tools: Effect.flatMap(token ?? Effect.succeed(undefined), (each) => client.toolsOf(each)),
      describe: (method, ...input) => Effect.suspend(() => calls.describe(method, input[0], by())),
      call: (method, ...input) =>
        Effect.flatMap(token ?? Effect.succeed(undefined), (each) =>
          calls.agentCall(method, input[0], by(), each),
        ) as never,
      mcp: (tool, input) =>
        Effect.flatMap(token ?? Effect.succeed(undefined), (each) => {
          const caller = by();
          return client.call(tool, input, each).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                const task = client.taskOf(result);
                if (task !== undefined) startedBy.set(task, caller);
              }),
            ),
          );
        }),
    });
    return {
      ...record,
      web: {
        requests: record.web.requests,
        closed: record.web.closed,
        emit: (event) => emitTo(identityOf(quark), event),
      },
      tools: client.tools,
      get setup() {
        return matter.state().quarks.find((each) => each.manifest.id === id)?.setup ?? [];
      },
      palette: paletteOf(matter, id, record.opened),
      call: (method, ...input) => calls.call(method, input[0]) as never,
      read: (state) => calls.follow(state, () => true) as never,
      follow: (ref, input) => calls.followInput(ref, input) as never,
      until: (state, holds) => calls.follow(state, holds as (value: unknown) => boolean) as never,
      stop: matter.stop,
      restart: matter.restart,
      permit: (permission, on) => matter.permit(permission, on),
      permitProvider: (provider, permission, on) =>
        Effect.suspend(() => matter.permit(permission, on, matter.installedAs(provider))),
      dataDir: home.dataDir,
      // As the agent whose raw call became the task: a task answers no other.
      cancelTask: (task) =>
        tasks.cancel(task, startedBy.get(task) ?? outside).pipe(Effect.mapError(refused)),
      searchGluons: (owner, search = { limit: 50 }) =>
        Gluons.use((gluons) => gluons.search(owner, search)).pipe(
          Effect.provide(matter.context),
          Effect.mapError(refused),
        ),
      watchGluon: (gluon, hear) =>
        Gluons.use((gluons) => gluons.watch(gluon, hear)).pipe(Effect.provide(matter.context)),
      agent: agentClient(() => outside),
      ownAgent: (key) =>
        agentClient(
          // No scripted agent of that key has no life, and so no caller and no token.
          () => quarkCaller({ installation: quark.installation, key }, agentRecord(key)),
          access.issue({ installation: quark.installation, key }),
        ),
    } satisfies HostedQuarkUnderTest;
  });
