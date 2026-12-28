// Matter's agent as main's layer builds it, for a test: the service on a
// runtime of its own, read through promises as the test's own code reads it.
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { AgentEvent, QuarkAgentActivity } from "../src/agent/bridge.ts";
import type {
  AgentRequest,
  ConversationItem,
  QuarkAgentKey,
  QuarkAgentRequest,
  ResetLimit,
} from "../src/agent/protocol.ts";
import type { QuarkAgentOwner } from "../src/agent/quark-sessions.ts";
import { matterLine } from "../src/home/matter-log-line.ts";
import { processRecords, RecordedProcesses } from "../src/home/processes.ts";
import type { MatterReport } from "../src/home/transcript.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { agentLogFile, logWriter } from "../src/quark-host/quark-log.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { QuickAnswerRequest } from "../src/sdk/quick-answer.ts";
import { Agent, AgentPorts, type QuarkAgentEvent } from "../src/server/agent.ts";
import { Attachments } from "../src/server/attachments.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { isThrown } from "../src/unmoved.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";
import { onHome } from "./home.ts";

export interface AgentOptions {
  readonly home: string;
  /** The agent process: the fake one unless a test builds the real one. */
  readonly entry?: string;
  readonly mcp?: () => Promise<{ url: string; token: string }>;
  readonly limited?: (owner: ConversationAddress, reset: ResetLimit) => void;
  /** The ports main holds as Matter's own now (`AgentPorts.hold`). */
  readonly held?: Set<number>;
}

/** The agent's layer, with what main gives it, over this home's ledger. */
function agentLayer(options: AgentOptions) {
  const { home } = options;
  const records = processRecords(home);
  const log = logWriter();
  return Layer.mergeAll(
    Agent.layer({
      node: process.execPath,
      entry: options.entry ?? resolve("tests/fixtures/fake-agent.mjs"),
      home,
      pathUnread: false,
    }),
    ForksInProgress.layer,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        // Main's attachments, as a Matter that starts on this home has them.
        onHome(home, Attachments.layer),
        // Matter's endpoint as the agent reaches it: its address and the agent's token.
        Layer.succeed(
          EndpointAccess,
          endpointAccessOf({
            address: Effect.promise(
              options.mcp ?? (async () => ({ url: "http://127.0.0.1:1/mcp", token: "a" })),
            ).pipe(Effect.map(({ url, token }) => ({ url, token, agentToken: token }))),
          }),
        ),
        Layer.succeed(AgentPorts, {
          skills: Effect.succeed([]),
          reads: Effect.succeed({ tools: [], asking: [] }),
          person: Effect.succeed({}),
          toolsMoved: Stream.empty,
          log: (line, detail) =>
            log.append(agentLogFile(home), matterLine(line, detail)).pipe(Effect.ignore),
          paired: Effect.succeed([]),
          hold: (port) =>
            Effect.acquireRelease(
              Effect.sync(() => void options.held?.add(port)),
              () => Effect.sync(() => void options.held?.delete(port)),
            ),
        }),
        Layer.succeed(
          ProcessLedger,
          ledgerOf((pid) => records.track(pid)),
        ),
        Layer.succeed(RecordedProcesses, { stillRunning: [], unmovedRecords: records }),
      ),
    ),
  );
}

/** The agent for a test, with the names its tests read it by. */
export async function agentOn(options: AgentOptions) {
  const runtime = ManagedRuntime.make(agentLayer(options));
  const agent = await runtime.runPromise(
    Effect.gen(function* () {
      return yield* Agent;
    }),
  );
  // A rejection is what the code not yet an Effect under it threw, as main's `run` reads it.
  const run = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal) =>
    runtime.runPromise(effect, signal ? { signal } : undefined).catch((failure: unknown) => {
      throw isThrown(failure) ? failure.error : failure;
    });
  /** Heard until what this answers is called. */
  const hearing = (heard: Effect.Effect<void, never, Scope.Scope>) => {
    const scope = runtime.runSync(Scope.make());
    runtime.runSync(Scope.provide(heard, scope));
    return () => void runtime.runPromise(Scope.close(scope, Exit.void));
  };
  const changes = <A>(ref: SubscriptionRef.SubscriptionRef<A>, listener: (value: A) => void) =>
    hearing(
      Effect.asVoid(
        Effect.forkScoped(
          Stream.runForEach(Stream.drop(SubscriptionRef.changes(ref), 1), (value) =>
            Effect.sync(() => listener(value)),
          ),
        ),
      ),
    );
  if (options.limited) {
    const told = options.limited;
    hearing(agent.limited.heard(({ owner, reset }) => told(owner, reset)));
  }
  return {
    service: agent,
    run,
    close: () => runtime.dispose(),
    request: (request: AgentRequest) => run(agent.request(request)),
    accessOf: (conversation: "matter" | QuarkAgentKey) =>
      runtime.runSync(agent.accessOf(conversation)),
    currentView: () => runtime.runSync(SubscriptionRef.get(agent.view)),
    quarkAgentsWorking: (): QuarkAgentActivity[] =>
      runtime
        .runSync(SubscriptionRef.get(agent.activity))
        .filter((each) => each.activity?.state === "working"),
    subscribe: (listener: (event: AgentEvent) => void) => {
      listener({ type: "view", view: runtime.runSync(SubscriptionRef.get(agent.view)) });
      return hearing(agent.events.heard(listener));
    },
    subscribeQuarkAgents: (listener: (event: QuarkAgentEvent) => void) =>
      hearing(agent.quarkNews.heard(listener)),
    subscribeQuarkWorking: (listener: (working: QuarkAgentActivity[]) => void) =>
      changes(agent.activity, (activity) =>
        listener(activity.filter((each) => each.activity?.state === "working")),
      ),
    quarkAgent: (owner: QuarkAgentOwner, request: QuarkAgentRequest) =>
      run(agent.quarkAgent(owner, request)),
    closeQuarkAgents: (installation: string) => run(agent.closeQuarkAgents(installation)),
    generate: (
      installation: string,
      title: string,
      request: QuickAnswerRequest,
      signal: AbortSignal,
    ) => run(agent.generate(installation, title, request), signal),
    tell: (report: MatterReport) => run(agent.tell(report)),
    toConversation: (to: ConversationAddress, item: ConversationItem) =>
      run(agent.toConversation(to, item)),
    restart: () => run(agent.restart),
    /** The agent's own attachments: what a message it sends commits. */
    attach: (name: string, bytes: Uint8Array) =>
      runtime.runPromise(Attachments.use((each) => each.attach(name, bytes))),
  };
}
export type TestAgent = Awaited<ReturnType<typeof agentOn>>;
