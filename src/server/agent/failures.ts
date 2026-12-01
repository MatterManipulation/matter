// How main's side of the agent process fails, each code as it was.
import * as Schema from "effect/Schema";
import type { CodedFailure } from "../../sdk/coded-error.ts";
import { matterFailure } from "../../sdk/coded-error.ts";

/** A request that never reached the agent process, or a start asked as
 * Matter quits, which starts none. */
export class AgentNotRunning extends matterFailure<AgentNotRunning>()("AGENT_NOT_RUNNING", {
  message: "Matter's agent isn't running",
}) {}

/** The agent process ended with the request on its way: `report` says how. */
export class AgentEnded extends matterFailure<AgentEnded>()("AGENT_ENDED", {
  fields: { report: Schema.String },
  message: "Matter's agents stopped before answering, so this may not have happened.",
}) {}

/** A quark that is stopping: its agents are closing. */
export class AgentsUnavailable extends matterFailure<AgentsUnavailable>()("AGENTS_UNAVAILABLE", {
  message: "This quark is stopping; its agents are closing.",
  guidance: "Open them again once the quark runs.",
}) {}

/** What an agent process ran and main couldn't verify gone: it may still
 * write where the next would work, so nothing starts beside it. */
export class AgentProcessesRunning extends matterFailure<AgentProcessesRunning>()(
  "PROCESS_STOP_FAILED",
  {
    message: "A program Matter's agents ran didn't stop, so they can't start again.",
    guidance: "Restart Matter.",
  },
) {}

/** The agent process couldn't be started, as Node or the ledger said: the
 * person reads that it isn't running, and the log why. */
export class AgentNotStarted extends matterFailure<AgentNotStarted>()("AGENT_NOT_RUNNING", {
  fields: { cause: Schema.Defect() },
  message: "Matter's agent isn't running",
}) {}

/** What the agent process answered as a failure: its own coded problem, in
 * its words and with its code, which the agent process's lane owns. */
type AgentAnswered = CodedFailure;

/** How a request of the agent process fails. */
export type AskFailure =
  | AgentNotRunning
  | AgentEnded
  | AgentProcessesRunning
  | AgentNotStarted
  | AgentAnswered;
