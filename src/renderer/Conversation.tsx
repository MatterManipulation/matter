// From the module every quark window shares: its store, draft and request cards
// are the ones each quark's conversation has.

import { Button } from "@matter/ui";
import { ConversationAt, ConversationHostContext, useConversation } from "@matter/ui/host";
import { memo, useContext, useEffect, useRef } from "react";
import { engineSpec, isEngineId } from "../agent/engines.ts";
import { problemLine } from "../sdk/errors.ts";
import { Mark } from "../ui/conversation/marks.tsx";
import { WaitingLine } from "../ui/waiting.tsx";
import { AGENT_LINE, EngineCards } from "./EngineCards.tsx";
import { KeptConversation, useKeptMatter } from "./KeptConversation.tsx";
import { useAgent } from "./shell/agent.ts";
import { NOWHERE, useConnection } from "./shell/connection.tsx";

const MATTER = { kind: "matter" } as const;

/** Matter's one conversation, and what comes before it exists: its agent
 * stopped, starting, or with no engine chosen. Drawn again only for what it
 * reads itself, never because the page around it drew. */
export const Conversation = memo(function Conversation({
  openExternal,
  focus = 0,
}: {
  openExternal(url: string): void | Promise<void>;
  /** Each time it changes, the input takes the focus: the conversation was just opened. */
  focus?: number;
}) {
  const agent = useAgent();
  const { view, request } = agent;
  // What the phone kept of it holds until the agent is read: nothing between them.
  const kept = useKeptMatter(useConnection()?.computer.id);
  // Opening it shows the transcript and connects the engine if it can.
  useEffect(() => void request({ type: "open" }), [request]);
  // Opening it is the person's use of its engine too, as a new box's is
  // (`chosen`): what the engine needs first, as Claude's download, readies
  // now and is said meanwhile.
  const host = useContext(ConversationHostContext);
  const engine = view?.session?.engine;
  const firstUse = engine ? view?.engines[engine]?.firstUse : undefined;
  const needed = firstUse?.state === "needed";
  useEffect(() => {
    if (!host || !engine || !needed) return;
    // A download that failed is the engine's view's to say, with Try again.
    host.engineOptions(engine, { chosen: true }).catch(() => {});
  }, [host, engine, needed]);
  // Once its engine is ready, whoever readied it (this window, a new box,
  // Settings' Try again), it is opened again, so it connects and its models
  // show before the first message.
  const ready = engine !== undefined && firstUse === undefined;
  const before = useRef<{ engine: string | undefined; ready: boolean } | undefined>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = { engine, ready };
    if (ready && was?.engine === engine && !was.ready) void request({ type: "open" });
  }, [engine, ready, request]);
  const computer = useConnection()?.computer.id ?? NOWHERE;
  const read = useConversation(MATTER).view;
  if (agent.ended)
    return (
      <div className="matter-conversation conversation">
        <div className="conversation-transcript">
          <section className="conversation-setup" aria-label="Matter's agent stopped">
            <Mark size="medium" />
            <h2>Matter's agent stopped</h2>
            {agent.ended.problem && (
              <p className="conversation-setup-problem">{problemLine(agent.ended.problem)}</p>
            )}
            <Button variant="primary" onClick={() => void request({ type: "open" })}>
              Start again
            </Button>
          </section>
        </div>
      </div>
    );
  // Only while its first read is on its way: one refused shows that it starts.
  if (!view)
    return kept && !agent.refused ? (
      <KeptConversation computer={computer} kept={kept} line={false} />
    ) : (
      <AgentStarting />
    );
  // Its conversation was read before an agent was chosen, and is read again
  // as it hears that one was: until then its "no agent" is the moment
  // before, so the choice stays in sight and nothing says a failure.
  const choosing = read.status === "failed" && read.problem.code === "AGENT_NO_ENGINE";
  // An engine chosen, or picked and on its way, as after the first open's
  // Next, with no conversation on it read yet: it is waited for, never
  // offered again.
  const picking = view.engineChoice?.state === "applying" ? view.engineChoice.value : undefined;
  const starting = view.session?.engine ?? (picking && isEngineId(picking) ? picking : undefined);
  if ((!view.session || choosing) && starting)
    return (
      <div className="matter-conversation conversation">
        <WaitingLine atOnce>Starting {engineSpec(starting).title}…</WaitingLine>
      </div>
    );
  if (!view.session || choosing)
    return (
      <div className="matter-conversation conversation">
        <div className="conversation-transcript">
          <section className="conversation-setup" aria-label="Set up Matter's agent">
            <Mark size="medium" />
            <h2>Matter's agent</h2>
            <p>{AGENT_LINE}</p>
            <EngineCards agent={agent} />
          </section>
        </div>
      </div>
    );
  return (
    <ConversationAt
      at={MATTER}
      sides
      name={engineSpec(view.session.engine).title}
      label="Conversation"
      boxLabel="Message Matter"
      focus={focus}
      onOpenLink={openExternal}
      empty={
        <div className="conversation-welcome">
          <Mark size="large" />
        </div>
      }
    />
  );
});

/** Matter's agent before its view is read: as the page starts it goes on
 * from the line before, in its place, so in no transcript's inset. */
export function AgentStarting() {
  return (
    <div className="matter-conversation conversation">
      <WaitingLine atOnce>Matter's agent is starting…</WaitingLine>
    </div>
  );
}
