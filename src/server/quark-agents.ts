import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ENGINE_CHOICES } from "../agent/engines.ts";
import { publicSnapshot } from "../agent/public-agent.ts";
import type { QuarkAgentSnapshot } from "../agent/quark-sessions.ts";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import type { StampedAgentsRequest } from "../quark-host/agents-broker.ts";
import { EndpointAccess } from "../quark-host/endpoint-access.ts";
import type { AgentsReleaseReason } from "../quark-host/ports.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { Agent } from "./agent.ts";
import { ForksInProgress } from "./forks-in-progress.ts";

/** Matter's agents haven't said what engines they can start yet. */
export class AgentUnavailable extends matterFailure<AgentUnavailable>()("AGENT_UNAVAILABLE", {
  message: "Matter's agents aren't running yet.",
  guidance: "Try again in a moment.",
}) {}

/** The fork kept under this key couldn't be made. */
export class ForkNotMade extends matterFailure<ForkNotMade>()("AGENT_NOT_FOUND", {
  fields: { key: Schema.String },
  message: "Matter couldn't make the new chat.",
  agentGuidance: ({ key }) =>
    `Matter couldn't make the fork kept under this key.\nNo agent ${key} is recorded.`,
}) {
  // Its key is in its words; the envelope carries no detail, as before.
  get detail() {
    return undefined;
  }
}

/**
 * A quark's process ended: its agents close, with whatever their engines
 * run, then nothing they held opens the endpoint. The tokens go whether or
 * not the close could verify those programs gone: one Matter couldn't end
 * keeps no way in. The close's failure is the stop's.
 */
export const releaseQuarkAgents = Effect.fn("Agent.releaseQuarkAgents")(function* (
  installation: string,
  reason?: AgentsReleaseReason,
) {
  const closed = yield* Effect.exit(
    Agent.use((agent) => agent.closeQuarkAgents(installation, reason)),
  );
  yield* EndpointAccess.use((access) => access.revoke(installation));
  return yield* closed;
});

/** Reopens recorded agents of `identity` that have cut-off work ready to carry
 * on under the person's preference, issuing each its endpoint token. */
export const resumeQuarkAgents = Effect.fn("Agent.resumeQuarkAgents")(function* (
  identity: QuarkIdentity,
  title: string,
) {
  const agent = yield* Agent;
  const access = yield* EndpointAccess;
  const keys = yield* agent
    .cutOffQuarkAgents(identity.installation)
    .pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning(
            `${title}'s interrupted agents couldn't be read: ${failureAccount(error)}`,
          ),
          [] as readonly string[],
        ),
      ),
    );
  yield* Effect.forEach(
    keys,
    (key) =>
      Effect.gen(function* () {
        const token = yield* access.issue({ installation: identity.installation, key });
        yield* agent.quarkAgent(
          { installation: identity.installation, key, quark: { id: identity.id, title } },
          { op: "get", token },
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`${title}'s agent ${key} couldn't reopen: ${failureAccount(error)}`),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});

/**
 * A quark's request of its own agents, as main answers it. The installation
 * is the one the request's channel names, so a quark reaches its own agents
 * alone; each agent's token is issued here, never chosen by the quark.
 * `running` is its process's run, which the channel gives: a get that waited
 * past it issues no token and opens no agent.
 */
export const answerAgentsRequest = Effect.fn("Agent.answerAgentsRequest")(function* (
  identity: QuarkIdentity,
  title: string,
  request: StampedAgentsRequest,
) {
  const agent = yield* Agent;
  const { installation } = identity;
  if (request.op === "engines") return ENGINE_CHOICES;
  if (request.op === "options") return yield* agent.engineOptions(request.engine);
  if (request.op === "list") return yield* agent.quarkAgentsList(installation);
  const owner = { installation, key: request.key, quark: { id: identity.id, title } };
  switch (request.op) {
    case "open":
    case "get": {
      // A fork of this key main is making comes first: the open finds it, or,
      // when it failed, no agent, never an empty one its descriptor would make.
      if (!(yield* ForksInProgress.use((forks) => forks.made(installation, request.key))))
        return yield* new ForkNotMade({ key: request.key });
      const descriptor = request.op === "open" ? request.descriptor : undefined;
      // Nothing waits between this and the open, which its quark's stop
      // closes: a get its process outlived is interrupted before it.
      const token = yield* EndpointAccess.use((access) =>
        access.issue({ installation, key: request.key }),
      );
      const got = yield* agent.quarkAgent(owner, {
        op: "get",
        ...(descriptor ? { descriptor } : {}),
        token,
      });
      // The agent process answers a get with the agent's snapshot.
      const snapshot = publicSnapshot(got as QuarkAgentSnapshot);
      // An open answers where the agent stands, and as of which journal
      // sequence; its journal crosses only when its quark reads it.
      return request.op === "open" ? { seq: snapshot.seq, state: snapshot.state } : snapshot;
    }
    case "fork":
      return yield* agent.quarkAgent(owner, { op: "fork", turn: request.turn, into: request.into });
    case "send":
      return yield* agent.quarkAgent(owner, { op: "send", message: request.message });
    case "stop":
      return yield* agent.quarkAgent(owner, { op: "stop" });
    case "retry":
      return yield* agent.quarkAgent(owner, { op: "retry" });
    case "set-option":
      return yield* agent.quarkAgent(owner, {
        op: "set-option",
        option: request.option,
        value: request.value,
      });
    case "switch-engine":
      return yield* agent.quarkAgent(owner, {
        op: "switch-engine",
        engine: request.engine,
        ...(request.model === undefined ? {} : { model: request.model }),
      });
    case "answer-question":
      return yield* agent.quarkAgent(owner, {
        op: "answer-question",
        question: request.question,
        answers: request.answers,
        by: request.by,
      });
    case "delete":
      return yield* agent.quarkAgent(owner, { op: "delete" });
    default:
      return request satisfies never;
  }
});
