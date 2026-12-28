import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { AgentAccess } from "../sdk/agents.ts";
import type { CallAgent } from "../sdk/call-agent.ts";
import { addressOf, outsideAddressOf } from "./agent-address-format.ts";
import {
  type AgentGone,
  type Caller,
  computerHelperSession,
  computerSession,
  describeLife,
} from "./callers.ts";
import type { StampedAgent } from "./own-agent.ts";
import { OwnAgents, type PortFailure } from "./ports.ts";
import type { QuarkProcess } from "./process-handle.ts";

/** How long a burst of the agents' news is let pass before the quarks an
 * agent called hear how it works now. */
const SETTLE_MS = 250;

const ACCESS_RANK: Record<AgentAccess, number> = { asks: 0, decides: 1, own: 2 };

/** An agent that called: how the person last let it work, and the quarks its calls reached. */
interface Heard {
  readonly agent: Caller;
  readonly access: AgentAccess;
  readonly quarks: ReadonlySet<string>;
}

/**
 * The agents that called quarks, by `CallAgent` ID: how the person lets each
 * work, and the quarks its calls reached, each of which hears what changes
 * about it. None is forgotten while it lives: each goes as it is gone for
 * good (`gone`), and outside sessions are bounded where they are made.
 */
export class CallAgents extends Context.Service<
  CallAgents,
  {
    /** The agent behind a tool call, as every quark its call reaches hears it
     * (`CallAgent`): absolutely, a quark's agent by the life of its record,
     * with how the person lets it work now. `quarkId` hears what changes
     * about it from now on. */
    readonly of: (
      agent: Caller,
      quarkId: string,
    ) => Effect.Effect<StampedAgent, PortFailure | AgentGone>;
    /** A provider a consumer's call reached for the agent `id` hears of it too. */
    readonly reached: (id: string, quarkId: string) => Effect.Effect<void>;
    /** A quark's process hears what changes about the agents that called it,
     * for the scope it is asked in. */
    readonly hear: (
      quarkId: string,
      process: QuarkProcess,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Tells each quark an agent called when how the person lets it work changed. */
    readonly refresh: Effect.Effect<void>;
    /** Agents gone for good (an outside client that left, a deleted agent, a
     * closed linked tree, or an unpaired computer): each quark one called hears
     * so, once. */
    readonly gone: (gone: (agent: Caller) => boolean) => Effect.Effect<void>;
  }
>()("@matter/CallAgents") {
  static readonly layer: Layer.Layer<CallAgents, never, OwnAgents> = Layer.effect(
    CallAgents,
    Effect.gen(function* () {
      const agents = yield* OwnAgents;
      const heard = yield* Ref.make<ReadonlyMap<string, Heard>>(new Map());
      const hearing = yield* Ref.make<ReadonlyMap<string, QuarkProcess>>(new Map());
      const tell = (
        quarks: Iterable<string>,
        change: Parameters<QuarkProcess["tell"]["callAgentChanged"]>[0],
      ) =>
        Effect.map(Ref.get(hearing), (all) => {
          for (const quarkId of quarks) all.get(quarkId)?.tell.callAgentChanged(change);
        });
      const keep = (known: CallAgent, agent: Caller, quarkId: string) =>
        Effect.gen(function* () {
          const narrowed = yield* Ref.modify(heard, (all) => {
            const now = all.get(known.id);
            const quarks = now ? new Set([...now.quarks, quarkId]) : new Set([quarkId]);
            if (now && ACCESS_RANK[known.access] < ACCESS_RANK[now.access]) {
              return [
                quarks,
                new Map(all).set(known.id, { ...now, access: known.access, quarks }),
              ] as const;
            }
            return [
              undefined,
              new Map(all).set(
                known.id,
                now ? { ...now, quarks } : { agent, access: known.access, quarks },
              ),
            ] as const;
          });
          if (narrowed) yield* tell(narrowed, { agent: known.id, access: known.access });
        });
      const refreshLock = yield* Semaphore.make(1);
      const refresh = refreshLock.withPermit(
        Effect.gen(function* () {
          for (const [id, before] of yield* Ref.get(heard)) {
            const now = yield* Effect.orElseSucceed(
              agents.access(before.agent),
              () => before.access,
            );
            const current = (yield* Ref.get(heard)).get(id);
            if (now === before.access || current?.agent !== before.agent) continue;
            yield* Ref.update(heard, (all) => new Map(all).set(id, { ...current, access: now }));
            yield* tell(current.quarks, { agent: id, access: now });
          }
        }),
      );
      // A mode switched: the quarks an agent called hear how it works now,
      // checked once a burst of the agents' news has passed — or at once when
      // a direct access update (e.g. a linked helper's mode change) arrives.
      const settle = yield* FiberHandle.makeRuntime<never>();
      const scope = yield* Effect.scope;
      yield* agents.changed((immediate) => {
        if (immediate) {
          settle(Effect.forkIn(refresh, scope));
          return;
        }
        settle(Effect.andThen(Effect.sleep(SETTLE_MS), Effect.forkIn(refresh, scope)), {
          onlyIfMissing: true,
        });
      });
      /** Agents gone for good: the quarks each called hear so, and they are forgotten. */
      const gone = (match: (agent: Caller) => boolean) =>
        Effect.gen(function* () {
          for (const [id, each] of yield* Ref.get(heard)) {
            if (!match(each.agent)) continue;
            yield* Ref.update(heard, (all) => {
              const next = new Map(all);
              next.delete(id);
              return next;
            });
            yield* tell(each.quarks, { agent: id, gone: true });
          }
        });
      // A deleted agent is gone for good, in the turn its delete is answered.
      const now = yield* FiberSet.makeRuntime<never>();
      yield* agents.deleted((deleted) =>
        now(
          gone(
            (agent) =>
              agent.kind === "agent" &&
              agent.conversation.kind === "quark" &&
              agent.conversation.installation === deleted.installation &&
              agent.conversation.key === deleted.key,
          ),
        ),
      );
      return CallAgents.of({
        of: (agent, quarkId) =>
          Effect.gen(function* () {
            // A local helper acts under its parent's CallAgent ID and access:
            // keeping the parent caller ensures refresh and deletion follow it
            // even when a helper calls a quark before its parent does.
            const canonical: Caller =
              agent.kind === "agent" &&
              agent.conversation.kind === "helper" &&
              agent.conversation.parent.kind !== "computer"
                ? { kind: "agent", conversation: agent.conversation.parent }
                : agent;
            const access = yield* agents.access(canonical);
            const stamped = yield* stampOf(canonical, access, agents);
            yield* keep(stamped.known, canonical, quarkId);
            return stamped;
          }),
        reached: (id, quarkId) =>
          Ref.update(heard, (all) => {
            const now = all.get(id);
            return now
              ? new Map(all).set(id, { ...now, quarks: new Set([...now.quarks, quarkId]) })
              : all;
          }),
        hear: (quarkId, process) =>
          Effect.acquireRelease(
            Ref.update(hearing, (all) => new Map(all).set(quarkId, process)),
            () =>
              Ref.update(hearing, (all) => {
                if (all.get(quarkId) !== process) return all;
                const next = new Map(all);
                next.delete(quarkId);
                return next;
              }),
          ),
        refresh,
        gone,
      });
    }),
  );
}

/** What every quark a call reaches hears of the agent behind it: a quark's
 * agent by the life of its record (as `callers.ts` reads one). */
const stampOf = (
  agent: Caller,
  access: AgentAccess,
  agents: Pick<OwnAgents["Service"], "describe" | "helperAccess">,
): Effect.Effect<StampedAgent, PortFailure | AgentGone> => {
  if (agent.kind === "outside")
    return Effect.succeed({
      known: {
        id: outsideAddressOf(agent.session),
        kind: "outside",
        session: agent.session,
        ...(agent.name === undefined ? {} : { name: agent.name }),
        access,
      },
    });
  // Another computer's direct call reaches quarks as an outside agent for its
  // device: no contract of a quark changes. (Linked helpers are stamped below
  // with their own session, access and matterAsks.)
  if (agent.kind === "computer") {
    const session = computerSession(agent.device);
    return Effect.succeed({
      known: { id: outsideAddressOf(session), kind: "outside", session, name: agent.name, access },
    });
  }
  const { conversation } = agent;
  if (conversation.kind === "helper") {
    const { parent, helper } = conversation;
    // A local helper acts as its parent agent, which started it.
    if (parent.kind !== "computer")
      return stampOf({ kind: "agent", conversation: parent }, access, agents);
    return Effect.map(agents.helperAccess(conversation), (known) => {
      const session = computerHelperSession(parent.device, parent.tree, helper, agent.life);
      const stable = computerHelperSession(parent.device, parent.tree, helper);
      return {
        known: {
          id: outsideAddressOf(session),
          kind: "outside" as const,
          session,
          ...(agent.from === undefined ? {} : { name: agent.from }),
          ...(agent.life === undefined ? {} : { conversation: outsideAddressOf(stable) }),
          access: known ?? ("asks" as const),
          // Set only when the helper's mode is known to be Asks,
          // never on a read/plan/unknown fallback (fail-closed).
          ...(known === "asks" ? { matterAsks: true as const } : {}),
        },
      };
    });
  }
  if (conversation.kind === "matter")
    return Effect.succeed({
      known: { id: addressOf({ kind: "matter" }), kind: "matter", name: "Matter", access },
    });
  return describeLife(conversation, agents.describe).pipe(
    Effect.map(({ name, quark }) => ({
      known: { id: addressOf(conversation), kind: "quark" as const, quark, name, access },
      owner: { installation: conversation.installation, key: conversation.key },
    })),
  );
};
