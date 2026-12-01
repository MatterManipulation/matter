import { AgentIcon } from "@matter/ui";
import { useId } from "react";
import { ENGINE_CHOICES, type EngineId, engineAccountLine, isEngineId } from "../agent/engines.ts";
import { failureError } from "../sdk/errors.ts";
import { ChoiceFeedback, useChoice } from "../ui/conversation/Switches.tsx";
import { FIRST_USE_AHEAD } from "./first-use.ts";
import { useComputer } from "./on-the-computer.tsx";
import type { AgentState } from "./shell/agent.ts";

/** What an agent is for, said wherever the person chooses one: the first
 * open's agent card and Matter's window before one is chosen. */
export const AGENT_LINE = "Your agent builds quarks, small apps you can change by asking.";

/** The engines to choose Matter's agent from, each with the account it runs
 * with and whether it is on the computer, `pressed` pressed. What a press
 * does, and whether one may be pressed now, is the holder's. */
export function EngineTiles({
  agent,
  pressed,
  disabled = false,
  onPick,
}: {
  agent: AgentState;
  pressed: EngineId | undefined;
  disabled?: boolean;
  onPick(engine: EngineId): void;
}) {
  const accounts = useId();
  const computer = useComputer();
  const { view } = agent;
  return (
    <fieldset className="engine-picker matter-conversation" aria-label="Agent">
      <div className="engine-cards">
        {ENGINE_CHOICES.map((choice) => (
          <button
            key={choice.id}
            type="button"
            className="engine-card"
            aria-pressed={choice.id === pressed}
            aria-label={choice.name}
            aria-describedby={`${accounts}-${choice.id}`}
            disabled={disabled}
            onClick={() => onPick(choice.id)}
          >
            <AgentIcon engine={choice.id} size="lg" />
            <span className="engine-card-name">{choice.name}</span>
            <small id={`${accounts}-${choice.id}`} className="engine-card-account">
              {engineAccountLine(choice)}
            </small>
            {view?.engines[choice.id]?.install.state === "installed" && (
              <small className="engine-card-here">
                {/* Found, and known to be signed out: the sign-in it will ask for is no surprise. */}
                {view.engines[choice.id]?.identity?.signedIn === false
                  ? "Needs sign-in"
                  : `On ${computer}`}
              </small>
            )}
            {/* No way to get it on this system yet: said before it is chosen. */}
            {view?.engines[choice.id]?.install.state !== "installed" &&
              view?.engines[choice.id]?.get.by === "none" && (
                <small className="engine-card-here">On macOS and Linux for now</small>
              )}
            {/* What it still needs before its first use, said where it is chosen. */}
            {view?.engines[choice.id]?.install.state === "installed" &&
              view.engines[choice.id]?.firstUse !== undefined && (
                <small className="engine-card-here engine-card-ahead">{FIRST_USE_AHEAD}</small>
              )}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** The engines in Matter's conversation before one is chosen: a press
 * chooses it, its wait and failure said under them, once. A pick a later
 * one replaced is let go of: the agent's says where it went. */
export function EngineCards({ agent }: { agent: AgentState }) {
  const { view } = agent;
  const chosen = view?.session?.engine ?? null;
  const local = useChoice(chosen ?? "", view?.engineChoice, async (value) => {
    if (!isEngineId(value)) throw new Error(`Unknown engine: ${value}`);
    const answer = await agent.choose(value);
    if ("problem" in answer) throw failureError(answer.problem);
    return answer.picked !== "superseded";
  });
  const pressed = local.choice?.value ?? chosen;
  return (
    <>
      <EngineTiles
        agent={agent}
        pressed={pressed && isEngineId(pressed) ? pressed : undefined}
        disabled={!view || local.sending || view.engineChoice?.state === "applying"}
        onPick={(engine) => {
          if (engine !== chosen || local.choice?.state === "failed") void local.pick(engine);
        }}
      />
      <ChoiceFeedback label="Agent" choice={local.choice} />
    </>
  );
}
