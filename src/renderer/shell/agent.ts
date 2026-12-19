import { useAtomValue } from "@effect/atom-react/Hooks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";
import { useMemo } from "react";
import type { AgentBridge, AgentEvent, AgentReply, AgentRequest } from "../../agent/bridge.ts";
import { ENGINE_IDS, type EngineId } from "../../agent/engines.ts";
import type { PersonAct, PickOutcome } from "../../agent/protocol.ts";
import type { AgentView } from "../../agent/view.ts";
import { MODEL_OPTION } from "../../sdk/agent-state.ts";
import type { Problem } from "../../sdk/errors.ts";
import type { Connection } from "../connections.ts";
import { useConnection } from "./connection.tsx";
import { asked, heard, latest, refusal, request, settled, settledWith, told } from "./main.ts";
import { agentBridgeAtom, connectionsAtom } from "./registry.tsx";

/** Matter's agent and its engines as the window sees them, through main:
 * what comes before a conversation exists, for Settings, the menu and the
 * first open. The conversation itself is read by its own store
 * (`useConversation`). */
export interface AgentStatus {
  /** Null until the agent has reported, and while it isn't running. */
  readonly view: AgentView | null;
  /** The agent stopped on its own or couldn't start, with why when it said
   * so in the person's words; cleared once it reports again. */
  readonly ended?: { readonly problem?: Problem };
  /** The agents' bridge that told it: over the connection before, it is
   * what that computer said before it went. */
  readonly over?: AgentBridge;
  /** Its first read was refused, with nothing heard of these agents before:
   * no read of them is on its way. */
  readonly refused?: true;
}

const UNREPORTED: AgentStatus = { view: null };
const REFUSED: AgentStatus = { view: null, refused: true };

const after = (now: AgentStatus, event: AgentEvent): AgentStatus => {
  if (event.type === "ended")
    return { view: null, ended: event.problem ? { problem: event.problem } : {} };
  return event.view ? { view: event.view } : { ...now, view: null };
};

/** The agent's events that may wait unread at once, at any time: the page
 * reads them as they come, so more is a bug, which the page says with Reload
 * (`latest`). */
const EVENTS_WAITING = 1024;

/** One computer's agents' status: its view as that computer's Matter has it,
 * then every event since the page began listening (`heard`), an end
 * included. A refused read leaves it as it stands, said as refused only
 * where nothing was heard of them before (`refused`). With no agent there (a
 * test of something else), it reports nothing. */
const agentStatusOfAtom = Atom.family((computer: string) =>
  latest((get): Stream.Stream<AgentStatus> => {
    const agent = get(agentBridgeAtom(computer));
    if (!agent) return Stream.never;
    // Heard of before, over a connection gone: what it said stays as it was.
    const heardBefore = Option.isSome(
      Option.flatMap(get.self<AsyncResult.AsyncResult<AgentStatus>>(), AsyncResult.value),
    );
    return heard<AgentEvent>(
      {
        snapshot: () => agent.view().then((view) => ({ type: "view", view })),
        subscribe: (listener) => agent.subscribe(listener),
      },
      EVENTS_WAITING,
    ).pipe(
      Stream.scan(
        () => UNREPORTED,
        (now, said) =>
          Result.isSuccess(said)
            ? { ...after(now, said.success), over: agent }
            : now === UNREPORTED && !heardBefore
              ? REFUSED
              : now,
      ),
      // Not its seed: over a new connection (its computer back after it was
      // away) the view held stays until that one answers, so nothing drawn
      // of it, Matter's conversation and its box among them, is drawn anew.
      Stream.drop(1),
    );
  }, UNREPORTED),
);

/** Matter's agent's status: its own computer's; none reported on a page
 * with no computer of its own. */
const agentStatusAtom = Atom.readable((get) => {
  const here = get(connectionsAtom).here;
  return here ? get(agentStatusOfAtom(here.computer.id)) : UNREPORTED;
});

/** Only the agent's view: what Matter's status, menu and dialogs read, which
 * redraws them only when the view changes. */
export const agentViewAtom = Atom.map(agentStatusAtom, (status) => status.view);

/** Whether a computer's agents have answered over the connection the page
 * holds now: back from away, what was held from before has not. */
export const agentAnsweredAtom = Atom.family((computer: string) =>
  Atom.readable((get) => get(agentStatusOfAtom(computer)).over === get(agentBridgeAtom(computer))),
);

/** Whether a computer's agents have told their first view, null or not. */
export const agentReportedAtom = Atom.family((computer: string) =>
  Atom.map(agentStatusOfAtom(computer), (status) => status !== UNREPORTED && status !== REFUSED),
);

/** One computer's agents' view, as a conversation there reads it. */
export const agentViewOfAtom = Atom.family((computer: string) =>
  Atom.map(agentStatusOfAtom(computer), (status) => status.view),
);

/** Every ask without the agent (a test of something else). */
const NO_AGENT: Problem = { message: "Matter's agent isn't running yet" };
const MATTER = { kind: "matter" } as const;

/** Main's typed reply as a request: done, or why not in its words. */
const replied = (ask: () => Promise<AgentReply>): Effect.Effect<void, Problem> =>
  Effect.flatMap(asked(ask), (reply) => (reply.ok ? Effect.void : Effect.fail(reply.problem)));

/** What the window asks of a computer's Matter agent, each a request
 * (`request`): its caller runs it and hears that run's outcome (`useRequest`). */
export const agentRequestAtom = Atom.family((computer: string) =>
  request((get) => {
    const agent = get(agentBridgeAtom(computer));
    return (next: AgentRequest) =>
      agent ? replied(() => agent.request(next)) : Effect.fail(NO_AGENT);
  }),
);
/** What an engine's models are read anew on: its version, sign-in, discovery
 * of choices, and what it needs before its first use, as the view has them.
 * The same key reads nothing again. */
const modelsKeyAtom = Atom.family((computer: string) =>
  Atom.family((engine: EngineId) =>
    Atom.map(agentViewOfAtom(computer), (view) => {
      const each = view?.engines[engine];
      return `${each?.install.state === "installed" ? each.install.version : ""}:${each?.signIn.state}:${each?.identity?.signedIn}:${each?.optionsDiscovery?.state ?? "read"}:${each?.firstUse?.state ?? "ready"}`;
    }),
  ),
);

/** The models `engine` offers on a computer, for the fallback Settings →
 * Agent picks: read as it is first shown, again as its sign-in or discovery
 * changes or the person tries again (a refresh), the models read last
 * showing meanwhile. */
export const engineModelsAtom = Atom.family((computer: string) =>
  Atom.family((engine: EngineId) =>
    Atom.make((get): Effect.Effect<readonly Model[], Problem> => {
      get(modelsKeyAtom(computer)(engine));
      const agent = get(agentBridgeAtom(computer));
      if (!agent) return Effect.fail(NO_AGENT);
      return told(
        Effect.flatMap(
          asked(() => agent.options(engine)),
          (read) => {
            if (!read.ok) return Effect.fail(read.problem);
            const model = read.options.options.find((option) => option.id === MODEL_OPTION);
            return Effect.succeed(
              (model?.values ?? []).map(({ value, name }) => ({ value, name })),
            );
          },
        ),
      );
    }),
  ),
);
/** One of an engine's models. */
export interface Model {
  readonly value: string;
  readonly name: string;
}
/** An engine's models as the fallback reads them. */
export type Models =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly models: readonly Model[] }
  | { readonly state: "failed"; readonly problem: Problem };

/** The engines downloaded, whose models the fallback offers. */
export const installedEngines = (view: AgentView | null): EngineId[] =>
  ENGINE_IDS.filter((engine) => view?.engines[engine]?.install.state === "installed");

/** The models of each engine downloaded on a computer, by engine. */
export const installedModelsAtom = Atom.family((computer: string) =>
  Atom.make(
    (get) =>
      Object.fromEntries(
        installedEngines(get(agentViewOfAtom(computer))).map((engine): [EngineId, Models] => {
          const read = get(engineModelsAtom(computer)(engine));
          const problem = refusal(read);
          if (problem) return [engine, { state: "failed", problem }];
          return [
            engine,
            AsyncResult.isSuccess(read)
              ? { state: "ready", models: read.value }
              : { state: "loading" },
          ];
        }),
      ) as Partial<Record<EngineId, Models>>,
  ),
);

/** Where a pick of Matter's engine went (`PickOutcome`), or why not. */
type Chose = { readonly picked: PickOutcome } | { readonly problem: Problem };

/** Matter's agent as a part that sets it up reads it: where it stands, and
 * the asks such parts make, each answering why it failed, if it did, and a
 * pick where it went. */
export type AgentState = AgentStatus & {
  readonly request: (next: AgentRequest) => Promise<Problem | undefined>;
  readonly act: (act: PersonAct) => Promise<Problem | undefined>;
  readonly choose: (engine: EngineId) => Promise<Chose>;
};

/** A pick's answer as the part reads it. A bare success is an older
 * computer's, whose `choose` answered once the conversation was on the
 * engine: applied. A page drives another computer's Matter, whatever its
 * version, so it meets one. */
const chose = (ask: () => Promise<AgentReply>): Promise<Chose> =>
  settledWith(
    Effect.flatMap(asked(ask), (reply) =>
      reply.ok ? Effect.succeed({ picked: reply.picked ?? "applied" }) : Effect.fail(reply.problem),
    ),
  );

/** The asks of a part drawn for no computer: each refused. */
const UNREACHED: Pick<AgentState, "request" | "act" | "choose"> = {
  request: async () => NO_AGENT,
  act: async () => NO_AGENT,
  choose: async () => ({ problem: NO_AGENT }),
};

/** A computer's agents as a part drawn for `connection` reads them: their
 * status there, and the asks, made of that computer's Matter; none reported,
 * and every ask refused, with no computer. */
function useAgentOn(connection: Connection | null): AgentState {
  const status = useAtomValue(agentStatusOfAtom(connection?.computer.id ?? ""));
  const agent = connection?.agent;
  // The asks stay the same while the agents do, however their status moves:
  // a part that asks as it shows asks once.
  const asks = useMemo(
    () =>
      connection
        ? {
            request: (next: AgentRequest) =>
              settled(agent ? replied(() => agent.request(next)) : Effect.fail(NO_AGENT)),
            act: (act: PersonAct) =>
              settled(agent ? replied(() => agent.act(MATTER, act)) : Effect.fail(NO_AGENT)),
            choose: (engine: EngineId): Promise<Chose> =>
              agent
                ? chose(() => agent.request({ type: "choose", engine }))
                : Promise.resolve({ problem: NO_AGENT }),
          }
        : UNREACHED,
    [connection, agent],
  );
  return useMemo(
    () => ({ ...status, request: asks.request, act: asks.act, choose: asks.choose }),
    [status, asks],
  );
}

/** A computer's agents as a conversation there sets them up. */
export const useAgentAt = (connection: Connection): AgentState => useAgentOn(connection);

/** The agents of the computer the part is drawn for (`useConnection`). */
export const useAgent = (): AgentState => useAgentOn(useConnection());
