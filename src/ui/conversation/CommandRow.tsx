import { useContext, useState } from "react";
import type { AgentState } from "../../sdk/agent-state.ts";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { usePersonAct } from "./controls.ts";
import { AnswerOwner } from "./host.ts";
import { Elapsed } from "./marks.tsx";

/** A command the agent left running in the background (`AgentState.backgroundCommands`). */
export type BackgroundCommand = NonNullable<AgentState["backgroundCommands"]>[number];

/** What a row says of a command: its first line. */
export const commandLine = ({ command }: BackgroundCommand) =>
  command.trimStart().split("\n", 1)[0]?.trimEnd() ?? "";

/** A terminal's mark with the dot of work under way, as a subagent's mark has its engine's. */
export function CommandIcon() {
  return (
    <span
      className="conversation-subagent-icon"
      data-state="running"
      role="img"
      aria-label="Running"
    >
      <Icon name="execute" className="matter-conversation conversation-step-icon" />
      <span className="conversation-subagent-dot" aria-hidden="true" />
    </span>
  );
}

/** The person's Stop of a command, wherever it is drawn: whether it is on
 * its way, and the refusal that stays until the next press. */
export function useCommandStop(command: BackgroundCommand) {
  const owner = useContext(AnswerOwner);
  const act = usePersonAct();
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<string>();
  const stop = async () => {
    if (!owner || going) return;
    setProblem(undefined);
    setGoing(true);
    const result = await act(owner, { op: "stop-command", call: command.call });
    if (result.ok) return;
    setProblem(result.problem.message);
    setGoing(false);
  };
  return { stops: owner !== undefined, going, problem, stop };
}

/** A command's Stop: a small mark that says it under the pointer; `folded`,
 * the one beside the folded line's name, which is styled where it lies. */
export function CommandStop({
  command,
  stopping,
  folded = false,
}: {
  command: BackgroundCommand;
  stopping: ReturnType<typeof useCommandStop>;
  folded?: boolean;
}) {
  if (!stopping.stops) return null;
  return (
    <Tooltip label="Stop">
      <button
        type="button"
        className={folded ? "conversation-now-named-stop" : "conversation-subagent-stop"}
        aria-label={`Stop ${commandLine(command)}`}
        disabled={stopping.going}
        onClick={() => void stopping.stop()}
      >
        <Icon name="stop" className="conversation-subagent-stop-mark" />
      </button>
    </Tooltip>
  );
}

/** A background command in the list over the box, as a subagent's row there
 * is, but with nothing to open: its mark, its first line with the whole
 * under the pointer, the time it has run, and its Stop in the room the row
 * keeps. A refusal stays on the row; once it ends, the row goes. */
export function CommandRow({ command }: { command: BackgroundCommand }) {
  const stopping = useCommandStop(command);
  return (
    <div className="conversation-subagent" data-command="" data-dense="" data-now="">
      <div className="conversation-subagent-line">
        <div className="conversation-subagent-row conversation-command-row">
          <CommandIcon />
          <span className="conversation-subagent-words">
            <span
              className="conversation-subagent-name conversation-command-text"
              title={command.command}
            >
              {commandLine(command)}
            </span>
          </span>
          <span className="conversation-subagent-state">
            {stopping.going ? "Stopping" : <Elapsed since={command.since} words />}
          </span>
        </div>
        <span className="conversation-subagent-stop-room">
          <CommandStop command={command} stopping={stopping} />
        </span>
      </div>
      {stopping.problem && (
        <p className="conversation-subagent-problem" role="alert">
          {stopping.problem}
        </p>
      )}
    </div>
  );
}
