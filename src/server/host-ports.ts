import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { connectorTools } from "../contract/integrations.ts";
import { loadAgentSettings } from "../home/agent-settings.ts";
import { loadEngine, matterConversation } from "../home/conversation-files.ts";
import { loadHelperEngine } from "../home/helpers.ts";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { agentFiles, loadRecord } from "../home/quark-agents.ts";
import { QuarkSecrets } from "../home/secrets.ts";
import { asParent, type Caller } from "../quark-host/callers.ts";
import type { EndpointAccess } from "../quark-host/endpoint-access.ts";
import { identityKey } from "../quark-host/identity.ts";
import {
  MatterAgentNotChosen,
  MatterAgentNotThere,
  ToldAgentGone,
} from "../quark-host/input-failures.ts";
import * as Ports from "../quark-host/ports.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import type { AgentEngine } from "../sdk/agents.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { Agent } from "./agent.ts";
import { QuietTurns } from "./attention.ts";
import { Confirmations } from "./confirmations.ts";
import type { ForksInProgress } from "./forks-in-progress.ts";
import { MainNews } from "./main-news.ts";
import { Palettes } from "./palette.ts";
import { answerAgentsRequest, releaseQuarkAgents, resumeQuarkAgents } from "./quark-agents.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { Scheduler } from "./scheduler.ts";
import { webPort } from "./web-routes.ts";
import { Windows } from "./window-handlers.ts";

const MATTER_AGENT_UNAVAILABLE = new Set([
  "AGENT_NOT_RUNNING",
  "AGENT_ENDED",
  "AGENT_CLOSED",
  "PROCESS_STOP_FAILED",
]);

class CallingAgentUnknown extends matterFailure<CallingAgentUnknown>()("AGENT_UNKNOWN", {
  message: "Matter doesn't know the agent that called.",
  guidance: "Call again once the agent's quark runs.",
}) {}

/** A card main's queue puts for a quark the host runs; none for one it no longer does. */
const confirmationsPort = Layer.effect(
  Ports.Confirmations,
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const confirmations = yield* Confirmations;
    return Ports.Confirmations.of({
      // A card is put in the turn it is asked, so whether it waits is known
      // at once; the scope's end closes it, answered or not.
      ask: (identity, input, caller, offer) =>
        Effect.gen(function* () {
          const quark = yield* Effect.option(states.bound(identity));
          // A quark Matter no longer runs asks nobody.
          if (Option.isNone(quark))
            return { waiting: false, outcome: Effect.succeed({ decision: "timeout" as const }) };
          const requester = {
            id: identity.id,
            title: quark.value.manifest.title,
            installation: identity.installation,
          };
          let waiting = false;
          const asked = yield* Effect.forkScoped(
            confirmations.ask(
              input,
              requester,
              caller,
              () => {
                waiting = true;
              },
              undefined,
              offer && { ...offer, identity },
            ),
            { startImmediately: true },
          );
          return { waiting, outcome: Fiber.join(asked) };
        }),
    });
  }),
);

/** A quark's secrets, only under the identity its channel names: a quark
 * Matter no longer runs reaches no store, refused as it was. */
const secretsPort = Layer.effect(
  Ports.SecretRequests,
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const secrets = yield* QuarkSecrets;
    const news = yield* MainNews;
    return Ports.SecretRequests.of({
      request: (identity, request) =>
        Effect.andThen(states.bound(identity), () => {
          const { installation } = identity;
          if (request.action === "get") return secrets.get(installation, request.key);
          const changed =
            request.action === "set"
              ? secrets.set(installation, request.key, request.value)
              : secrets.delete(installation, request.key);
          return Effect.as(changed, undefined);
        }),
      hear: (identity, heard) => news.secretSets.heard(identityKey(identity), heard),
    });
  }),
);

/** Matter's agents as quarks reach them: the installation is the channel's,
 * the token main's. */
const agentsPort = Layer.effect(
  Ports.OwnAgents,
  Effect.gen(function* () {
    const { path: home } = yield* Home;
    const files = yield* HomeFiles;
    const states = yield* QuarkStates;
    const agent = yield* Agent;
    const news = yield* MainNews;
    const quiet = yield* QuietTurns;
    const scheduler = yield* Scheduler;
    const agents = yield* Effect.context<Agent | ForksInProgress | EndpointAccess>();
    /** One of the home's reads, for a port that holds no service. */
    const atHome = <A, E>(work: Effect.Effect<A, E, HomeFiles>) =>
      Effect.provideService(work, HomeFiles, files);
    const installed = Ref.get(states.installed);
    /** The engine a conversation keeps, in the files `of` names. One it can't
     * read is none: a card leaves it unnamed, and it reaches no connector. */
    const engineIn = <E>(of: Effect.Effect<AgentEngine | undefined, E, HomeFiles>) =>
      atHome(of).pipe(Effect.orElseSucceed(() => undefined));
    const engineOf = (caller: Caller) => {
      if (caller.kind !== "agent") return Effect.succeed(undefined);
      const conversation = asParent(caller.conversation);
      if (conversation.kind === "matter") return engineIn(loadEngine(matterConversation(home)));
      if (conversation.kind !== "quark") return Effect.succeed(undefined);
      const { installation, key } = conversation;
      return engineIn(
        Effect.gen(function* () {
          const record = yield* loadRecord(home, installation, key);
          return (
            (yield* loadEngine(agentFiles(home, installation, key))) ?? record?.descriptor.engine
          );
        }),
      );
    };
    return Ports.OwnAgents.of({
      generate: (identity, request) =>
        Effect.flatMap(states.bound(identity), (quark) =>
          agent.generate(identity.installation, quark.manifest.title, request),
        ),
      request: (identity, request) =>
        Effect.gen(function* () {
          const quark = yield* states.bound(identity);
          // Its process ending interrupts it: a get then issues no token and
          // opens no agent.
          const answered = yield* answerAgentsRequest(identity, quark.manifest.title, request).pipe(
            Effect.provide(agents),
          );
          // A deleted agent keeps its quark busy no longer, and the quarks it
          // called hear it is gone for good. Its schedules go with its record;
          // one left by a failed write goes at its next run, which finds the
          // record gone.
          if (request.op === "delete") {
            const gone = { installation: identity.installation, key: request.key };
            yield* quiet.gone(gone.installation, gone.key);
            yield* news.agentDeleted.tell(gone);
            yield* scheduler.collect.pipe(
              Effect.catch((error) =>
                Effect.logError(`Schedules weren't collected: ${failureAccount(error)}`),
              ),
            );
          }
          return answered;
        }),
      // Its process ended: its agents' tokens open nothing, and they close
      // with whatever their engines run, before it may start again.
      release: (identity, reason) =>
        releaseQuarkAgents(identity.installation, reason).pipe(Effect.provide(agents)),
      ready: (identity, title) => resumeQuarkAgents(identity, title).pipe(Effect.provide(agents)),
      // What a quark tells an agent, Matter's or one whose address a tool
      // call brought, goes to that agent's conversation, named as the
      // quark's, while Matter has it.
      tell: (from, to, text) =>
        Effect.gen(function* () {
          if (to.kind === "matter")
            return yield* Effect.asVoid(
              agent
                .toConversation(
                  { kind: "matter" },
                  { kind: "report", report: { id: randomUUID(), text, quark: from } },
                )
                .pipe(
                  Effect.catchIf(
                    (error) => isCodedFailure(error) && error.code === "AGENT_NO_ENGINE",
                    () => Effect.fail(new MatterAgentNotChosen()),
                  ),
                  Effect.catchIf(
                    (error) => isCodedFailure(error) && MATTER_AGENT_UNAVAILABLE.has(error.code),
                    () => Effect.fail(new MatterAgentNotThere()),
                  ),
                ),
            );
          // The same record, or the agent is gone: one made again under its key is another.
          const known = (yield* installed).some((quark) => quark.installation === to.installation);
          const record = known
            ? yield* atHome(loadRecord(home, to.installation, to.key))
            : undefined;
          if (record?.id !== to.record) return yield* Effect.fail(new ToldAgentGone());
          yield* agent.tellQuarkAgent(
            { installation: to.installation, key: to.key },
            { id: randomUUID(), text, quark: from, record: to.record },
          );
        }),
      connectorTools: (engine) =>
        agent
          .integrations({ kind: "tools", engine })
          .pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(connectorTools)),
            Effect.catchTag("SchemaError", Effect.die),
          ),
      callConnector: (call) =>
        agent
          .integrations({ kind: "call", ...call })
          .pipe(Effect.map((value) => (value ?? null) as JsonValue)),
      // Another quark's agent, for a quark it calls: its record, and whose it is.
      describe: (caller) =>
        Effect.gen(function* () {
          const owner = (yield* installed).find(
            (quark) => quark.installation === caller.installation,
          );
          const record = owner
            ? yield* atHome(loadRecord(home, caller.installation, caller.key))
            : undefined;
          if (!owner || !record) return yield* Effect.fail(new CallingAgentUnknown());
          const { name, place } = record.descriptor;
          return {
            record: record.id,
            quark: { id: owner.manifest.id, title: owner.manifest.title },
            name,
            ...(place ? { place } : {}),
          };
        }),
      access: (caller) => {
        // An agent outside Matter, or a direct call from another computer,
        // works as the person lets Matter's own.
        if (caller.kind !== "agent")
          return Effect.map(
            atHome(loadAgentSettings(home)),
            (settings) => settings.access ?? "asks",
          );
        const { conversation } = caller;
        if (conversation.kind === "matter") return agent.accessOf("matter");
        if (conversation.kind === "quark")
          return agent.accessOf({ installation: conversation.installation, key: conversation.key });
        // A local helper works under its parent's ID and access; a linked
        // helper running here for another computer's tree uses its own mode.
        const { parent } = conversation;
        if (parent.kind === "matter") return agent.accessOf("matter");
        if (parent.kind === "quark")
          return agent.accessOf({ installation: parent.installation, key: parent.key });
        return Effect.map(agent.helperAccessOf(conversation), (known) => known ?? "asks");
      },
      modeOf: (caller) => {
        // An agent outside Matter, or a direct call from another computer,
        // works as the person lets Matter's own.
        if (caller.kind !== "agent")
          return Effect.map(
            atHome(loadAgentSettings(home)),
            (settings) => `chosen:${settings.access ?? "asks"}`,
          );
        const { conversation } = caller;
        if (conversation.kind === "matter") return agent.modeOf("matter");
        if (conversation.kind === "quark")
          return agent.modeOf({ installation: conversation.installation, key: conversation.key });
        const { parent } = conversation;
        if (parent.kind === "matter") return agent.modeOf("matter");
        if (parent.kind === "quark")
          return agent.modeOf({ installation: parent.installation, key: parent.key });
        return Effect.map(
          agent.helperAccessOf(conversation),
          (known) => `helper:${known ?? "unknown"}`,
        );
      },
      engineOf,
      runsOn: (caller) =>
        caller.kind === "agent" && caller.conversation.kind === "helper"
          ? engineIn(loadHelperEngine(home, caller.conversation))
          : engineOf(caller),
      helperAccess: (helper) => agent.helperAccessOf(helper),
      hear: (identity, heard) => news.agentNews.heard(identity.installation, heard),
      changed: (heard) => news.agentsChanged.heard(heard),
      deleted: (heard) => news.agentDeleted.heard(heard),
    });
  }),
);

/**
 * What main gives the quark host (`ports.ts`), over its own owners: the
 * person's cards, a quark's secrets, Matter's agents, the web pages, the
 * person's notifications, Matter's windows and the palette.
 */
export const hostPortsLayer = Layer.mergeAll(
  confirmationsPort,
  secretsPort,
  agentsPort,
  webPort,
  Layer.effect(
    Ports.Notices,
    Effect.map(QuarkNotices, (notices) => Ports.Notices.of({ notify: notices.receive })),
  ),
  Layer.effect(
    Ports.Windows,
    Effect.map(Windows, (windows) => Ports.Windows.of({ request: windows.handle })),
  ),
  Layer.effect(
    Ports.PaletteSink,
    Effect.map(Palettes, (palettes) => Ports.PaletteSink.of({ published: palettes.published })),
  ),
);
