// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ProviderSubagentBar.tsx
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AGENT_STANDING_WORDS } from "../../sdk/agent-state.ts";
import { useEscapeToClose } from "../escape-stack.ts";
import { Button } from "../primitives.tsx";
import { usePersonAct } from "./controls.ts";
import { entryFacts } from "./entry-facts.ts";
import type { ToolPart } from "./flow-types.ts";
import { AnswerOwner, ConversationHostContext } from "./host.ts";
import { type PendingAsk, PendingPanel } from "./RequestCards.tsx";
import { askedAtOf } from "./requests.ts";
import { useRunsModel } from "./runs-line.ts";
import { SubagentIcon, SubagentTook } from "./SubagentRows.tsx";
import {
  isSubagentAtWork,
  subagentEntries,
  subagentSays,
  subagentsIn,
} from "./subagent-reading.ts";
import { ConversationTranscript, type ConversationTranscriptProps } from "./Transcript.tsx";
import { outcomeOf, stepOf } from "./tool-steps.ts";
import { SubagentsWaiting } from "./transcript-context.tsx";
import { TranscriptActionsContext } from "./turn-actions.tsx";
import type { ConversationTool as ToolEntry } from "./types.ts";
import { useDockHeight } from "./use-dock-height.ts";
import { INITIAL_SUBAGENT_LIST, WorkStrip } from "./WorkStrip.tsx";

/** The same transcript, in the parent's column. The call and its children
 * are its whole source, including when read cold after a restart. */
export function SubagentView({
  part,
  folder,
  starterRole,
  covered,
  transcript,
  asks,
  steps,
  onBack,
}: {
  part: ToolPart;
  folder: string | undefined;
  /** "Lead" when the conversation's own agent started it, or the starting subagent's name. */
  starterRole: string;
  covered: boolean;
  transcript: ConversationTranscriptProps;
  /** What waits for the person in the whole conversation, oldest first. */
  asks: readonly PendingAsk[];
  /** The conversation's steps by record. */
  steps: ReadonlyMap<string, ToolEntry>;
  onBack(): void;
}) {
  const { call } = part;
  const host = useContext(ConversationHostContext);
  const actions = useContext(TranscriptActionsContext);
  const label = stepOf(call, host?.quarks?.tool).label;
  const live = isSubagentAtWork(call);
  // Its own calls' requests: its steps say they wait, and its line says so once.
  const requests = useMemo(
    () =>
      asks.flatMap(({ request }) =>
        request.kind === "approval" &&
        request.approval.call !== undefined &&
        steps.get(request.approval.call)?.parent === call.id
          ? [request]
          : [],
      ),
    [asks, steps, call.id],
  );
  const waitingAt = requests.length ? Math.min(...requests.map(askedAtOf)) : undefined;
  const waits = useContext(SubagentsWaiting).get(call.id);
  const status = outcomeOf(call);
  const done = !live && !waits && status === "completed";
  const state =
    live && !waits && !call.subagent?.waits
      ? AGENT_STANDING_WORDS.working
      : subagentSays(call, waits);
  const runs = call.subagent?.runs;
  const model = useRunsModel(runs);
  // Its strip lists its own subagents, so it folds and pages on its own.
  const [listState, setListState] = useState(INITIAL_SUBAGENT_LIST);
  const entries = useMemo(
    () => subagentEntries(transcript.entries, part, starterRole),
    [transcript.entries, part, starterRole],
  );
  const subagents = useMemo(() => subagentsIn(part.work), [part.work]);
  const back = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState<HTMLElement | null>(null);
  useDockHeight(section);
  useEscapeToClose(onBack, !covered, () => section);
  useLayoutEffect(() => back.current?.focus({ preventScroll: true }), []);
  const act = usePersonAct();
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string>();
  // Its stop is done once it stops: given work again, it can be stopped again.
  if (stopping && !live) setStopping(false);
  const stop = async () => {
    if (!transcript.owner || stopping) return;
    setStopping(true);
    setProblem(undefined);
    const result = await act(transcript.owner, { op: "stop-subagent", call: call.id });
    if (!result.ok) {
      setProblem(result.problem.message);
      setStopping(false);
    }
  };
  return (
    <section
      ref={setSection}
      className="matter-conversation conversation conversation-subagent-view"
      aria-label={`Subagent: ${label}`}
      aria-hidden={covered ? true : undefined}
      inert={covered ? true : undefined}
      // A press on its words leaves the focus in it, where Escape goes back.
      tabIndex={-1}
      data-covered={covered ? "" : undefined}
      onMouseDown={(event) => {
        if (event.button === 3) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 3) return;
        event.preventDefault();
        onBack();
      }}
    >
      <header className="conversation-subagent-head">
        <h2 className="conversation-subagent-title" title={label}>
          {label}
        </h2>
      </header>
      <ConversationTranscript
        entries={entries}
        name={label}
        onOpenLink={transcript.onOpenLink}
        onOpenAttachment={transcript.onOpenAttachment}
        {...(transcript.owner ? { owner: transcript.owner } : {})}
        readOnly={transcript.readOnly}
        actions={actions}
        requests={requests}
        {...(live
          ? {
              active: {
                agent: { id: call.id, name: label },
                turn: `subagent:${call.id}`,
                waiting: waits !== undefined,
                ...(waitingAt !== undefined ? { waitingAt } : {}),
              },
            }
          : {})}
      />
      <div className="conversation-dock">
        <AnswerOwner.Provider value={transcript.owner}>
          <WorkStrip
            parts={subagents}
            list={{ state: listState, setState: setListState }}
            starter={{ role: starterRole, ref: back, open: onBack }}
          />
        </AnswerOwner.Provider>
        {problem && (
          <p className="conversation-problem" role="alert">
            {problem}
          </p>
        )}
        {!covered && (
          <PendingPanel
            asks={asks}
            calls={steps}
            folder={folder}
            answeredByAgents={entryFacts(transcript.entries).answeredByAgents}
            onOpenLink={transcript.onOpenLink}
          />
        )}
        <section
          className="conversation-composer conversation-subagent-bar"
          aria-label="Subagent controls"
        >
          <div className="conversation-subagent-bar-row">
            <div className="conversation-subagent-bar-details">
              <span className="conversation-subagent-bar-model">
                <SubagentIcon call={call} />
                {model && <strong title={model}>{model}</strong>}
                {runs?.effort && <span>{runs.effort}</span>}
              </span>
              <span
                className="conversation-subagent-bar-state"
                data-tone={status === "failed" ? "problem" : waits ? "wait" : undefined}
              >
                <span role="status">{state}</span>
                <span aria-hidden>
                  {live ? " " : done && call.subagent?.endedAt !== undefined ? " in " : ""}
                  {(live || done) && <SubagentTook call={call} />}
                </span>
              </span>
            </div>
            <span className="conversation-subagent-bar-independent">Runs on its own</span>
            {live && transcript.owner && (
              <Button
                size="sm"
                aria-label={`Stop ${label}`}
                disabled={stopping}
                onClick={() => void stop()}
              >
                {stopping ? "Stopping" : "Stop"}
              </Button>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
