import type { Ref } from "react";
import type {
  AgentControlResult,
  AgentPersonAct,
  AgentWindowRequest,
} from "../../sdk/agent-controls.ts";
import type { AgentState } from "../../sdk/agent-state.ts";
import { agentEngineName } from "../../sdk/agents.ts";
import { type ConversationAddress, targetKey } from "../../sdk/conversations.ts";
import { failureError } from "../../sdk/errors.ts";
import { AgentPicker, type AgentPickerHandle } from "./AgentPicker.tsx";
import type { ConversationComposerProps } from "./Composer.tsx";
import type { ConversationHost } from "./host.ts";
import { Usage } from "./Usage.tsx";

/** A conversation's agent's controls in its box's row, from its state: at
 * its start the agent's chip, whose picker holds its engine, model, effort,
 * permissions (which only the person changes, through Matter), Plan, its
 * other options and Restart; at its end the context and the plan's limits. */
export function agentBar(
  owner: ConversationAddress,
  state: Pick<
    AgentState,
    | "engines"
    | "engine"
    | "engineChoice"
    | "mode"
    | "options"
    | "needed"
    | "optionsProblem"
    | "connection"
    | "usage"
    | "compacting"
    | "quota"
    | "running"
  >,
  request: (request: AgentWindowRequest) => Promise<AgentControlResult>,
  /** The person's act there, on the conversation's computer. */
  personAct: (owner: ConversationAddress, act: AgentPersonAct) => Promise<AgentControlResult>,
  picker?: Ref<AgentPickerHandle>,
): NonNullable<ConversationComposerProps["bar"]> {
  const asked = async (done: AgentWindowRequest) => {
    const result = await request(done);
    if (!result.ok) throw failureError(result.problem);
  };
  /** A switch of engine, and whether the picker holds it for news to come:
   * only one the running turn holds (`queued`). Applied, the conversation is
   * on it; replaced, no news of it comes. A bare success is an older
   * computer's, which meant applied. */
  const switched = async (done: AgentWindowRequest) => {
    const result = await request(done);
    if (!result.ok) throw failureError(result.problem);
    return result.picked === "queued";
  };
  const acted = async (done: AgentPersonAct) => {
    const result = await personAct(owner, done);
    if (!result.ok) throw failureError(result.problem);
  };
  const key = `${targetKey(owner)}:${state.engine}`;
  const usage = (
    <Usage
      key={key}
      connected={state.connection === "ready"}
      usage={state.usage}
      quota={state.quota}
      engine={
        state.engines?.find((each) => each.id === state.engine) ?? {
          id: state.engine,
          name: agentEngineName(state.engine),
        }
      }
      compact={owner}
      compacting={state.compacting === true}
      running={state.running}
    />
  );
  // A side question stays read-only, on its conversation's engine, whose cache its fork reads.
  const side = owner.kind === "side";
  // A helper's model, effort and mode are the person's to change, as any
  // conversation's; its engine stays as it was started. The mode they pick
  // is its mode, whatever its tree's.
  const helper = owner.kind === "helper";
  const fixed = side || helper;
  const mode = side ? undefined : state.mode;
  return {
    start: (
      <AgentPicker
        ref={picker}
        // Another conversation's picks, and a menu open for it, never carry over.
        key={key}
        engines={state.engines}
        engine={{ value: state.engine, choice: state.engineChoice }}
        options={state.options.map((option) =>
          state.connection === "needsChoice" &&
          state.needed === option.id &&
          option.choice?.state === "failed" &&
          option.choice.problem.code === "AGENT_OPTION_UNAVAILABLE"
            ? { ...option, choice: undefined }
            : option,
        )}
        needed={state.needed}
        optionsProblem={state.optionsProblem}
        connection={state.connection}
        {...(fixed
          ? {}
          : {
              onEngine: (engine, model) =>
                switched({ op: "switch-engine", engine, ...(model ? { model } : {}) }),
            })}
        onOption={(option, value) => asked({ op: "set-option", option, value })}
        {...(state.connection === "needsSetup"
          ? {}
          : { onRestart: () => void request({ op: "reconnect" }) })}
        {...(mode
          ? {
              permissions: {
                value: mode.id,
                values: mode.values ?? [],
                choice: mode.choice,
                // Plan is the engine's mode it plans in, entered as the person's
                // Plan; a helper's is its read-only mode, which plans nothing.
                onPick: (value) =>
                  acted(
                    value === mode.plan && !helper
                      ? { op: "plan", on: true }
                      : { op: "set-mode", mode: value },
                  ),
              },
            }
          : {})}
      />
    ),
    end: usage,
  };
}

/** What its engine needs before a box takes a message (`ConversationHost.engineReadiness`). */
type Readiness = ReturnType<NonNullable<ConversationHost["engineReadiness"]>>;

/** Whether a conversation's box takes the person's message now, and if not
 * what it says: closed, unread (`unread` says why), its engine's download
 * holding Send (`waiting`), the person's act asked for, else as its state
 * says (`availabilityOf`). The one condition for its box and for what sends
 * as its box does (`sendFromAfar`). */
export function boxAvailability({
  closed,
  runsOn,
  connection,
  needed,
  journalFailed,
  readiness,
  unread,
}: {
  closed?: string | undefined;
  /** Its engine's name, none until it has one. */
  runsOn: string | undefined;
  connection: AgentState["connection"] | undefined;
  needed?: string | undefined;
  journalFailed: boolean;
  readiness: Readiness;
  unread: string;
}): ConversationComposerProps["availability"] {
  if (closed !== undefined) return { kind: "blocked", placeholder: closed };
  if (!runsOn || !connection || journalFailed) return { kind: "blocked", placeholder: unread };
  if (readiness?.kind === "waiting") return { kind: "waiting", why: readiness.why };
  if (readiness?.kind === "blocked") return { kind: "blocked", placeholder: readiness.placeholder };
  return availabilityOf(connection, runsOn, needed);
}

/** Whether a conversation takes the person's message: it does while its engine
 * rests, connects or failed, and the message wakes it; none goes while it waits
 * on the person to set its engine up, choose its permissions, or choose again,
 * and its box names what to do. */
function availabilityOf(
  connection: AgentState["connection"],
  engine: string,
  needed?: string,
): ConversationComposerProps["availability"] {
  switch (connection) {
    case "ready":
    case "stopped":
    case "connecting":
    case "failed":
      return { kind: "ready" };
    case "needsChoice":
      return {
        kind: "blocked",
        placeholder:
          needed === "mode"
            ? "Choose its permissions below"
            : `${engine} doesn't offer this choice. Choose another below.`,
      };
    // The host's `engineReadiness` says which of these asks nothing of the
    // person; without it, both wait on them.
    case "needsSetup":
      return { kind: "blocked", placeholder: `Set up ${engine} to start` };
    case "needsSignIn":
      return { kind: "blocked", placeholder: `Sign in to ${engine} to start` };
    case "needsAccess":
      return {
        kind: "blocked",
        placeholder: "Choose when it asks you, above",
      };
    default:
      return connection satisfies never;
  }
}
