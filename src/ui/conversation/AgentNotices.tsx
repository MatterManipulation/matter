import { useState } from "react";
import type { Problem } from "../../sdk/errors.ts";
import { Button, ProblemNotice } from "../primitives.tsx";
import { useComputerAway } from "./away.ts";
import type { ConversationView } from "./conversation-store.ts";

/** Why the agent can't take part now, if it can't. */
export function AgentNotices({
  name,
  view,
  retry,
  reconnect,
  signIn,
  engineName,
  gone,
  retryable = true,
}: {
  name: string;
  view: ConversationView;
  /** Said in place of a read that found it gone. */
  gone?: string;
  retry(): Promise<{ ok: true } | { ok: false; problem: Problem }>;
  reconnect(): Promise<unknown>;
  signIn?: (() => void) | undefined;
  engineName?: string | undefined;
  /** Whether a start that failed can go better again: one refused as too
   * old (`ConversationHost.tooOld`) can't, and only its guidance shows. */
  retryable?: boolean;
}) {
  const away = useComputerAway();
  // Why Try again failed, for the journal problem it was pressed on.
  const [refused, setRefused] = useState<{ on: string; problem: Problem }>();
  if (view.status === "loading") return null;
  if (view.status === "failed")
    return (
      <ProblemNotice
        problem={
          // Matter's words for the quark's code, not the person: the agent by its name.
          view.problem.code === "AGENT_NOT_OPEN"
            ? { message: `${name} isn't open.` }
            : view.problem.code === "CONVERSATION_GONE" && gone !== undefined
              ? { message: gone }
              : view.problem
        }
      />
    );
  const { state, failure } = view.journal;
  if (failure) return <ProblemNotice problem={failure} />;
  if (state.journalProblem)
    return (
      <>
        <div className="conversation-problem" role="alert">
          <span>{state.journalProblem}</span>
          <Button
            size="sm"
            onClick={async () => {
              const on = state.journalProblem ?? "";
              setRefused(undefined);
              const result = await retry();
              if (!result.ok) setRefused({ on, problem: result.problem });
            }}
          >
            Try again
          </Button>
        </div>
        {refused?.on === state.journalProblem && <ProblemNotice problem={refused.problem} />}
      </>
    );
  if (state.connection === "failed" && state.problem)
    return (
      <div className="conversation-problem" role="alert">
        <span>{state.problem}</span>
        {signIn && (
          <Button
            size="sm"
            {...(engineName ? { "aria-label": `Sign in to ${engineName}` } : {})}
            onClick={signIn}
          >
            Sign in
          </Button>
        )}
        {retryable && !away && (
          <Button size="sm" onClick={() => void reconnect()}>
            Try again
          </Button>
        )}
      </div>
    );
  // Reconnect starts its engine again, which takes up the same conversation;
  // what it works on now stops, and the line says so before the press. While
  // the computer itself is away, Reconnect cannot work and the header names
  // the real cause; it returns once the computer is back if still true.
  if (state.toolsProblem && !away) {
    const reconnecting = state.toolsReconnecting === true;
    const stops = !reconnecting && (state.running || state.background === true);
    return (
      <div className="conversation-problem" role="alert">
        <span>
          {state.toolsProblem}
          {stops && " Reconnecting stops the work under way."}
        </span>
        <Button size="sm" busy={reconnecting} onClick={() => void reconnect()}>
          {reconnecting ? "Reconnecting…" : stops ? "Stop and reconnect" : "Reconnect"}
        </Button>
      </div>
    );
  }
  return null;
}
