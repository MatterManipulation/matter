import * as Effect from "effect/Effect";
import type { Bound, HelperOrigin } from "../contract/computer-agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { RequestCaller } from "../sdk/confirmations.ts";
import { type HelperConversation, sameConversation } from "../sdk/conversations.ts";
import type { ToolCaller } from "../sdk/tool-caller.ts";
import { addressOf } from "./agent-address-format.ts";

/** One of a quark's agents, as its token names it: whichever life of the
 * key holds it. */
export interface QuarkAgentCaller {
  installation: string;
  key: string;
}
/** An agent outside Matter, by the session Matter minted for its client's
 * connection (`EndpointAccess`): a public ID, never the session's secret. */
interface OutsideCaller {
  kind: "outside";
  session: string;
  /** What its client called itself as it connected (MCP's `clientInfo.name`),
   * when it said: the client's word, never a quark's. */
  name?: string;
}
/** Who calls a tool, by the token it calls with: an agent outside Matter,
 * which asks `matter_task`, or an agent in one of Matter's conversations,
 * which hears how its tasks end as Matter's messages: Matter's agent's, or
 * one life of a quark's agent, by installation, key and the record it had
 * as it called. The endpoint reads the record once, as the call arrives, and
 * everything the call leads to (its task, its cards, a page, a schedule)
 * carries it: an agent made again under the key is another, and gets none
 * of them. A helper calls in its own conversation, and quarks hear it as its
 * parent. A side question reaches no tools of Matter's. */
export type Caller = OutsideCaller | AgentCaller | ComputerCaller;
interface AgentCaller {
  kind: "agent";
  conversation:
    | { kind: "matter" }
    | ({ kind: "quark"; record: string } & QuarkAgentCaller)
    | HelperConversation;
  /** A helper of a tree another computer's agent started here: that
   * computer's device's name, as Remote access listed it when the helper's
   * token was issued, which cards name it by. */
  from?: string;
  /** Public life ID of a linked helper's open token (`EndpointAccess.issueHelper`). */
  life?: string;
}
/** What a call through the door's tool route is about: a start, with its
 * origin, or the tree its helper roots, with the bound a message carries. */
type ComputerTreeCall =
  | { kind: "start"; origin: HelperOrigin }
  | { kind: "in"; helper: string; bound: Bound | undefined };
/** An agent on another computer whose Matter is paired here, calling
 * through the door's tool route (`ComputerAgents`): the device its session
 * is, named whole as Remote access lists it, and the tree its call is
 * about (none for `matter_engines`). Tasks know it by its device; quarks
 * hear it as an agent outside Matter. */
export interface ComputerCaller {
  kind: "computer";
  device: string;
  name: string;
  tree?: ComputerTreeCall;
}
export const outsideCaller = (session: string, name?: string): Caller => ({
  kind: "outside",
  session,
  ...(name === undefined ? {} : { name }),
});
export const MATTER_AGENT: Caller = { kind: "agent", conversation: { kind: "matter" } };
export const quarkCaller = ({ installation, key }: QuarkAgentCaller, record: string): Caller => ({
  kind: "agent",
  conversation: { kind: "quark", installation, key, record },
});

/** Another quark's agent, as its record says: the record's ID, which its
 * address carries, whose it is, and the name and place its quark gave it. */
export interface AgentDescription {
  record: string;
  quark: { id: string; title: string };
  name: string;
  place?: string;
}
/** Reads what Matter's record says of a quark's agent now. */
export type DescribeAgent<E> = (agent: QuarkAgentCaller) => Effect.Effect<AgentDescription, E>;

/** The life of the agent that called has ended (`describeLife`). */
export class AgentGone extends matterFailure<AgentGone>()("AGENT_GONE", {
  message: "The agent that called isn't there any more.",
}) {}

/** What Matter's record says now of the life of a quark's agent that called:
 * its name and place may have changed since, the life may not. One made
 * again under the key is another agent, so the one that called is gone and
 * its call ends here: nothing of it names or reaches the new one. */
export const describeLife = <E>(
  life: QuarkAgentCaller & { record: string },
  describe: DescribeAgent<E>,
): Effect.Effect<AgentDescription, E | AgentGone> =>
  Effect.flatMap(describe(life), (now) =>
    now.record === life.record ? Effect.succeed(now) : Effect.fail(new AgentGone()),
  );

/** Who called, as the quark `installation` may hear it: its own agents by
 * key; Matter's agent and other quarks' by an address it can tell things to;
 * an agent outside Matter by kind alone. */
export const toolCallerFor = <E>(
  caller: Caller,
  installation: string,
  describe: DescribeAgent<E>,
): Effect.Effect<ToolCaller, E | AgentGone> => {
  if (caller.kind === "outside")
    return Effect.succeed({ kind: "outside", session: caller.session });
  if (caller.kind === "computer")
    return Effect.succeed({ kind: "outside", session: computerSession(caller.device) });
  if (caller.conversation.kind === "helper" && caller.conversation.parent.kind === "computer")
    return Effect.succeed({
      kind: "outside",
      session: computerHelperSession(
        caller.conversation.parent.device,
        caller.conversation.parent.tree,
        caller.conversation.helper,
        caller.life,
      ),
    });
  const conversation = asParent(caller.conversation);
  if (conversation.kind === "computer")
    return Effect.succeed({ kind: "outside", session: computerSession(conversation.device) });
  if (conversation.kind === "matter")
    return Effect.succeed({ kind: "matter-agent", address: addressOf({ kind: "matter" }) });
  if (conversation.installation === installation)
    return Effect.succeed({ kind: "own-agent", key: conversation.key });
  return Effect.map(describeLife(conversation, describe), ({ record: _, ...about }) => ({
    kind: "agent" as const,
    address: addressOf(conversation),
    ...about,
  }));
};

/** The agent behind a call as the person's card names it: a quark's agent by
 * its name and quark, from its record, in the life of its conversation that
 * called, which draws the card too. One whose record can't be read fails the
 * request with describe's coded failure: no card goes to the person without
 * who asked. */
export const requestCallerFor = <E>(
  caller: Caller,
  describe: DescribeAgent<E>,
): Effect.Effect<RequestCaller, E | AgentGone> => {
  if (caller.kind === "outside")
    return Effect.succeed({
      kind: "outside",
      ...(caller.name === undefined ? {} : { name: caller.name }),
    });
  if (caller.kind === "computer")
    return Effect.succeed({ kind: "computer", name: caller.name, device: caller.device });
  const conversation = asParent(caller.conversation);
  if (conversation.kind === "computer")
    return Effect.succeed({
      kind: "computer",
      name: caller.from ?? "another computer",
      device: conversation.device,
    });
  if (conversation.kind === "matter") return Effect.succeed({ kind: "matter-agent" });
  return Effect.map(describeLife(conversation, describe), ({ quark, name }) => ({
    kind: "quark-agent" as const,
    quark: quark.title,
    name,
    conversation,
  }));
};

/** A helper is known to quarks and the person's cards as its parent agent,
 * which started it and gave it its work. */
export const asParent = (conversation: AgentCaller["conversation"]) =>
  conversation.kind === "helper" ? conversation.parent : conversation;

/** The installation whose own agent originally called (following a helper to
 * its parent), or undefined for Matter's agent, an outside agent or another
 * computer's agent. */
const callerInstallation = (caller: Caller): string | undefined => {
  if (caller.kind !== "agent") return undefined;
  const parent = asParent(caller.conversation);
  return parent.kind === "quark" ? parent.installation : undefined;
};

/** Who is looking at a quark's tools or cards: Matter's host itself (for
 * change detection, read/asking gates, palette runs and internal queries), or
 * a caller carrying the original quark installation it belongs to (`undefined`
 * for Matter's agent, outside agents and paired computers). */
export type ToolViewer =
  | { readonly kind: "host" }
  | { readonly kind: "caller"; readonly installation: string | undefined };

export const HOST_VIEWER: ToolViewer = { kind: "host" };

export const callerViewer = (caller: Caller | undefined): ToolViewer => ({
  kind: "caller",
  installation: caller ? callerInstallation(caller) : undefined,
});

export const installationViewer = (installation: string | undefined): ToolViewer => ({
  kind: "caller",
  installation,
});

/** Whether `a` and `b` are the same agent as tasks know them. Every agent
 * outside Matter is one caller here, though each has a session of its own:
 * they all hold the person's one token, and a client that connects again is
 * a new session that must still reach the task it started. The cost: one
 * outside agent can read or cancel another's task. */
export const sameCaller = (a: Caller, b: Caller): boolean => {
  if (a.kind === "computer" || b.kind === "computer")
    return a.kind === "computer" && b.kind === "computer" && a.device === b.device;
  return a.kind === "outside" || b.kind === "outside"
    ? a.kind === b.kind
    : sameConversation(a.conversation, b.conversation);
};

/** The session quarks hear a direct call from another computer by: its device's. */
export const computerSession = (device: string) => `computer:${device}`;

/** The session quarks hear a helper of a tree another computer started here by. */
export const computerHelperSession = (
  device: string,
  tree: string,
  helper: string,
  life?: string,
) =>
  life ? `computer:${device}:${tree}:${helper}:${life}` : `computer:${device}:${tree}:${helper}`;

/** Whether a call came from another computer: through the door's tool
 * route, or from a helper of a tree another computer started here. Such a
 * call reaches no other computer (one hop). */
export const fromAnotherComputer = (caller: Caller): boolean =>
  caller.kind === "computer" ||
  (caller.kind === "agent" &&
    caller.conversation.kind === "helper" &&
    caller.conversation.parent.kind === "computer");
