// A test's own ports (`src/quark-host/ports.ts`): each stand-in a test gives,
// written as the plain function it was, over `HostPorts.layerNone` for the
// rest. The host sees ports; the test keeps its stand-ins.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { QuarkIdentity } from "../src/contract/quark-identity.ts";
import { identityKey } from "../src/contract/quark-identity.ts";
import {
  type KeyedListeners,
  keyedListeners,
  type Listeners,
  listeners,
} from "../src/listeners.ts";
import type { Reachable } from "../src/quark-host/agent-address.ts";
import type { StampedAgentsRequest } from "../src/quark-host/agents-broker.ts";
import type { AgentDescription, Caller, QuarkAgentCaller } from "../src/quark-host/callers.ts";
import {
  Confirmations,
  HostPorts,
  LoopbackOffers,
  Notices,
  OwnAgents,
  PaletteSink,
  type PortFailure,
  SecretRequests,
  WebPages,
  Windows,
} from "../src/quark-host/ports.ts";
import type { QuarkProcessEvents } from "../src/quark-host/process-handle.ts";
import type { NativeSecretRequest } from "../src/quark-host/secret-broker.ts";
import type { OwnAgentEvent } from "../src/sdk/agent-journal.ts";
import type { AgentAccess } from "../src/sdk/agents.ts";
import type { NotificationOutcome, QuarkNotification } from "../src/sdk/notifications.ts";
import type { PaletteEntry, PaletteSearch } from "../src/sdk/palette.ts";
import type { QuickAnswerRequest } from "../src/sdk/quick-answer.ts";
import type { WebEvent, WebRequest } from "../src/sdk/web.ts";
import type { WindowReply, WindowRequest } from "../src/sdk/windows.ts";
import type { ConfirmationHandler } from "./native-handlers.ts";

/** A stand-in's promise as its port's Effect: what it rejects with is the port's failure. */
const fromPromise = <A>(work: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, PortFailure> =>
  Effect.tryPromise({ try: work, catch: (error) => error as PortFailure });

/** What a test stands in for, each optional: absent, `layerNone`'s answer. */
export interface TestPorts {
  secrets?: (
    identity: QuarkIdentity,
    request: NativeSecretRequest,
    signal: AbortSignal,
  ) => Promise<string | null | undefined>;
  confirmations?: ConfirmationHandler;
  generate?: (
    identity: QuarkIdentity,
    request: QuickAnswerRequest,
    signal: AbortSignal,
  ) => Promise<unknown>;
  agents?: (
    identity: QuarkIdentity,
    request: StampedAgentsRequest,
    signal: AbortSignal,
  ) => Promise<unknown>;
  releaseAgents?: (identity: QuarkIdentity) => Promise<void>;
  palette?: (
    identity: QuarkIdentity,
    run: number,
    entries: readonly PaletteEntry[],
    search?: PaletteSearch,
  ) => void;
  web?: {
    request(
      identity: QuarkIdentity,
      request: WebRequest,
      signal: AbortSignal,
      person: boolean,
    ): Promise<unknown>;
    release(identity: QuarkIdentity): void;
  };
  notify?: (
    identity: QuarkIdentity,
    notification: QuarkNotification,
  ) => NotificationOutcome | Promise<NotificationOutcome>;
  tellAgent?: (from: { id: string; title: string }, to: Reachable, text: string) => Promise<void>;
  describeAgent?: (agent: QuarkAgentCaller) => Promise<AgentDescription>;
  agentAccess?: (agent: Caller) => Promise<AgentAccess>;
  windows?: (request: WindowRequest) => Promise<WindowReply>;
}

const none = Effect.runSync(Effect.scoped(Layer.build(HostPorts.layerNone)));

/** What a test's Matter tells each run, as main's owners do: a web event and
 * a secret set by the run's identity, its agents' news by installation, and
 * that how an agent works may have changed. */
export interface Hearing {
  readonly web: KeyedListeners<WebEvent>;
  readonly secrets: KeyedListeners<string>;
  readonly agents: KeyedListeners<OwnAgentEvent>;
  readonly changed: Listeners<void>;
  readonly deleted: Listeners<{ readonly installation: string; readonly key: string }>;
}
const hearings = new WeakMap<Context.Context<HostPorts>, Hearing>();
/** What the test tells the runs of a host on `ports` (`portsOf`). */
export const hearingOf = (ports: Context.Context<HostPorts>): Hearing => {
  const found = hearings.get(ports);
  if (!found) throw new Error("These ports weren't made by portsOf");
  return found;
};

/** The ports a host runs on in a test: the test's stand-ins, and `layerNone` for the rest. */
export function portsOf(given: TestPorts = {}): Context.Context<HostPorts> {
  const hearing: Hearing = {
    web: keyedListeners<WebEvent>(),
    secrets: keyedListeners<string>(),
    agents: keyedListeners<OwnAgentEvent>(),
    changed: listeners<void>(),
    deleted: listeners(),
  };
  const agents = Context.get(none, OwnAgents);
  const pages = Context.get(none, WebPages);
  const {
    secrets,
    confirmations,
    generate,
    agents: requests,
    releaseAgents,
    palette,
    web,
    notify,
    tellAgent,
    describeAgent,
    agentAccess,
    windows,
  } = given;
  const ports = none.pipe(
    Context.add(
      Confirmations,
      confirmations
        ? {
            ask: (identity, input, caller) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  const card = new AbortController();
                  return { card, asked: confirmations(identity, input, card.signal, caller) };
                }),
                ({ card }) => Effect.sync(() => card.abort()),
              ).pipe(
                Effect.map(({ asked }) => ({
                  waiting: asked.waiting,
                  outcome: fromPromise(() => asked.outcome).pipe(
                    Effect.catch(() => Effect.succeed({ decision: "timeout" as const })),
                  ),
                })),
              ),
          }
        : Context.get(none, Confirmations),
    ),
    Context.add(SecretRequests, {
      ...(secrets
        ? {
            request: (identity, request) =>
              fromPromise((signal) => secrets(identity, request, signal)),
          }
        : Context.get(none, SecretRequests)),
      hear: (identity, heard) => hearing.secrets.heard(identityKey(identity), heard),
    }),
    Context.add(OwnAgents, {
      generate: generate
        ? (identity, request) => fromPromise((signal) => generate(identity, request, signal))
        : agents.generate,
      request: requests
        ? (identity, request) => fromPromise((signal) => requests(identity, request, signal))
        : agents.request,
      release: releaseAgents
        ? (identity) => fromPromise(() => releaseAgents(identity))
        : agents.release,
      tell: tellAgent
        ? (from, to, text) => fromPromise(() => tellAgent(from, to, text))
        : agents.tell,
      connectorTools: () => Effect.succeed({ tools: [] }),
      callConnector: () => Effect.succeed(null),
      describe: describeAgent
        ? (agent) => fromPromise(() => describeAgent(agent))
        : agents.describe,
      access: agentAccess ? (agent) => fromPromise(() => agentAccess(agent)) : agents.access,
      helperAccess: agents.helperAccess,
      engineOf: agents.engineOf,
      modeOf: agents.modeOf,
      hear: (identity, heard) => hearing.agents.heard(identity.installation, heard),
      changed: (heard) => hearing.changed.heard(() => heard()),
      deleted: (heard) => hearing.deleted.heard(heard),
    }),
    Context.add(WebPages, {
      // A run's pages hear what the test says happened to them, and close
      // with its scope as the stand-in's release.
      open: (identity, heard) =>
        Effect.gen(function* () {
          yield* hearing.web.heard(identityKey(identity), heard);
          if (!web) return yield* pages.open(identity, heard);
          yield* Effect.addFinalizer(() => Effect.sync(() => web.release(identity)));
          return {
            request: (request: WebRequest, person: boolean) =>
              fromPromise((signal) => web.request(identity, request, signal, person)),
          };
        }),
    }),
    Context.add(
      Notices,
      notify
        ? {
            notify: (identity, notification) =>
              fromPromise(async () => notify(identity, notification)),
          }
        : Context.get(none, Notices),
    ),
    Context.add(
      Windows,
      windows
        ? { request: (request) => fromPromise(() => windows(request)) }
        : Context.get(none, Windows),
    ),
    Context.add(
      PaletteSink,
      palette
        ? {
            published: (identity, run, entries, search) =>
              Effect.sync(() => palette(identity, run, entries, search)),
          }
        : Context.get(none, PaletteSink),
    ),
    Context.add(LoopbackOffers, Context.get(none, LoopbackOffers)),
  );
  hearings.set(ports, hearing);
  return ports;
}

/** A run's events that ask nothing of the host: a test's process whose calls
 * and follows go nowhere, and whose notes, windows and notices are taken. */
export const idleEvents: QuarkProcessEvents = {
  callsFull: () => Effect.void,
  use: () => Effect.void,
  follow: () => Effect.never,
  log: () => Effect.void,
  commandFailed: () => Effect.void,
  notify: () => Effect.succeed("shown"),
  tellAgent: () => Effect.void,
  open: () => Effect.void,
  palette: () => Effect.void,
  setup: () => Effect.void,
  gluonChanged: () => Effect.void,
  gluonRef: () => Effect.fail(new Error("No gluons here")),
};
