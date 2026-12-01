import { useId } from "react";
import {
  ACCESS_NAMES,
  ACCESS_WORDS,
  AGENT_ACCESS,
  type AgentAccess,
  asksEveryTimeLine,
  type EngineId,
  engineChoice,
} from "../agent/engines.ts";
import { failureError } from "../sdk/errors.ts";
import { ChoiceFeedback, useChoice } from "../ui/conversation/Switches.tsx";
import type { Connection } from "./connections.ts";
import { type AgentState, useAgent, useAgentAt } from "./shell/agent.ts";

/** How Matter's agent works, and where quarks' agents start: chosen once in
 * the first open, changed in the message box’s picker. Nothing is pressed until the
 * person chooses, but where the first open holds a choice (`held`): that one
 * is pressed, a press changes it, and the card sends it when it goes on. */
export function AccessPicker({
  agent,
  ownEngine,
  held,
}: {
  agent: AgentState;
  /** Matter's own agent's engine, there or proposed: its words for each way. */
  ownEngine?: EngineId | undefined;
  /** The choice the first open holds, unsent, and how a press changes it. */
  held?: { readonly access: AgentAccess; onPick(access: AgentAccess): void } | undefined;
}) {
  const lines = useId();
  const access = useAccess(agent, ownEngine);
  const { local } = access;
  const pressed = held ? held.access : access.pressed;
  return (
    <fieldset className="engine-picker access-picker matter-conversation" aria-label="Permissions">
      {AGENT_ACCESS.map((each) => (
        <button
          key={each}
          type="button"
          className="access-card"
          aria-pressed={each === pressed}
          aria-label={ACCESS_NAMES[each]}
          aria-describedby={`${lines}-${each}`}
          disabled={!held && local.sending}
          onClick={() => (held ? held.onPick(each) : void local.pick(each))}
        >
          {ACCESS_NAMES[each]}
          <small id={`${lines}-${each}`} className="access-card-line">
            {access.line(each)}
          </small>
        </button>
      ))}
      <ChoiceFeedback label="Permissions" choice={local.choice ?? access.stopped} />
    </fieldset>
  );
}

/** Where the agent’s permissions stand. Where Matter's own agent is set up
 * (`ownEngine`), an engine with no middle posture says what "Decides when to
 * ask" comes to. */
function useAccess(agent: AgentState, ownEngine: EngineId | undefined) {
  const { view } = agent;
  const chosen = view?.access;
  const engine = ownEngine ? engineChoice(ownEngine) : undefined;
  const everyTime = engine?.asksEveryTime ? engine.name : undefined;
  // A mode its engine doesn't offer or won't take for what was chosen: the
  // conversation stopped for another, which shows here too.
  const mode = view?.session?.mode?.choice;
  const stopped = mode?.state === "failed" ? mode : undefined;
  const local = useChoice(chosen ?? "", undefined, async (value) => {
    const access = AGENT_ACCESS.find((each) => each === value);
    if (!access) throw new Error(`Unknown access: ${value}`);
    const problem = await agent.request({ type: "set-access", access });
    if (problem) throw failureError(problem);
  });
  const picked = local.choice?.value ?? chosen;
  return {
    local,
    pressed: AGENT_ACCESS.find((each) => each === picked),
    stopped,
    line: (access: AgentAccess) =>
      access === "decides" && everyTime ? `${asksEveryTimeLine(everyTime)}.` : ACCESS_WORDS[access],
  };
}

/** The choice where a conversation waits for it (`needsAccess`): Matter's
 * agent's, or any of a quark's agents', which all start as it says. */
function AccessChoice({ agent }: { agent: AgentState }) {
  return (
    <section className="conversation-setup" aria-label="Permissions">
      <h2>Permissions</h2>
      <p>Choose when agents ask you before they act.</p>
      <AccessPicker agent={agent} />
    </section>
  );
}

/** `AccessChoice` in a conversation on another computer, from its agents. */
export function AccessChoiceAt({ connection }: { connection: Connection }) {
  return <AccessChoice agent={useAgentAt(connection)} />;
}

/** `AccessChoice` in a quark agent's conversation, from the page's agent. */
export function AccessChoiceHere() {
  return <AccessChoice agent={useAgent()} />;
}
