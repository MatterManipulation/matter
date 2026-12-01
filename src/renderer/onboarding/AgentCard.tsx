import { AgentIcon, Button } from "@matter/ui";
import { ConversationChoice as Choice, useConversation } from "@matter/ui/host";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AgentAccess,
  type EngineId,
  engineSpec,
  PROPOSED_ACCESS,
} from "../../agent/engines.ts";
import type { SessionView } from "../../agent/view.ts";
import { failureError, type Problem, problemLine } from "../../sdk/errors.ts";
import { Working } from "../../ui/conversation/marks.tsx";
import { WaitingWords } from "../../ui/waiting.tsx";
import { AccessPicker } from "../AccessPicker.tsx";
import { AGENT_LINE, EngineTiles } from "../EngineCards.tsx";
import { EngineStatus } from "../EngineSetup.tsx";
import { type Step, stepOf } from "../engine-standing.ts";
import { type AgentState, installedEngines, useAgent } from "../shell/agent.ts";
import { focusChoice } from "./focus-choice.ts";

const MATTER = { kind: "matter" } as const;

/** Whether the engine is being got ready: installed, signed in or connected.
 * Meanwhile the galaxy is a black hole, as when the agent works. */
function preparing(step: Step | null): boolean {
  return step?.kind === "installing" || step?.kind === "signingIn" || step?.kind === "connecting";
}

/** The step the chosen engine is at, or null before one is chosen. */
function agentStep({ view }: AgentState): Step | null {
  return view?.session ? stepOf(view.engines[view.session.engine], view.session) : null;
}

/** What the card's sends were answered as taken: how it works, and the
 * engine the conversation is on. Only an answer puts anything here: the
 * view draws the card, and never says a send is unneeded. */
type Committed = { readonly access?: AgentAccess; readonly engine?: EngineId };
/** Where the card is between sends: the engines shown (none chosen yet, or
 * Change pressed), an engine pressed whose send didn't take it, kept as
 * pressed, and what the last send's answer said, if it didn't go on. */
type Resting = {
  readonly at: "resting";
  readonly committed: Committed;
  readonly engines: boolean;
  readonly picked?: EngineId;
  readonly said?: { readonly problem: Problem } | { readonly note: string };
};
/** The card's one send: how it works, then the engine, on its way; `slow`
 * once it has taken `CHOICE_SLOW_MS`. */
type Sending = {
  readonly at: "sending";
  readonly engine: EngineId | undefined;
  readonly access: AgentAccess;
  readonly back: Resting;
  readonly slow: boolean;
};

/** How long a send may take before the card says so and Later can be
 * pressed; the send itself goes on. */
export const CHOICE_SLOW_MS = 8_000;

/** The first open's agent: the engines to choose from, and, once one is
 * chosen, that engine alone with where it stands and when it asks. Before
 * any is chosen, the first engine on this computer in Matter's order is
 * pressed, with `PROPOSED_ACCESS`, and Next keeps both: one press goes on.
 * When it asks is the card's own until a send keeps it. A press on an engine
 * and Next are each one send (`Sending`): how it works, then the engine,
 * where the card holds no answer that took them, each waited for. Meanwhile
 * nothing on the card can be pressed and it says what it does. Next goes on
 * only once the engine's answer says the conversation is on it; one held for
 * a running turn or replaced by a later pick, or refused, leaves the card as
 * it was, saying so. An engine chosen that isn't on this computer runs its
 * own installer; signing in is the person's, here, as the conversation sets
 * it up. */
export function AgentCard({
  openExternal,
  onPreparing,
  onNext,
  onLater,
}: {
  openExternal(url: string): void;
  /** Whether the engine is being got ready, as it changes. */
  onPreparing(preparing: boolean): void;
  onNext(): void;
  onLater(): void;
}) {
  const agent = useAgent();
  const { view, request } = agent;
  // Asking for the agent starts it, and says where each engine is.
  useEffect(() => void request({ type: "open" }), [request]);
  const session = view?.session ?? null;
  const engine = session?.engine ?? null;
  const step = agentStep(agent);
  const busy = preparing(step);
  useEffect(() => onPreparing(busy), [busy, onPreparing]);
  useEffect(() => () => onPreparing(false), [onPreparing]);
  const [card, setCard] = useState<Resting | Sending>({
    at: "resting",
    committed: {},
    engines: false,
  });
  // Taken in the press itself, before any render, so a second press in the
  // same moment sends nothing; `left` once Later went on during a send.
  const lock = useRef(false);
  const left = useRef(false);
  const sending = card.at === "sending" ? card : undefined;
  const rest = card.at === "sending" ? card.back : card;
  // When it asks, as the person pressed it on this card, until a send keeps it.
  const [draft, setDraft] = useState<AgentAccess>();
  // The proposal, of a way and of an engine, is one rule: it stands only
  // while the person has pressed nothing of it, no answer of this card took
  // one, and the view says none is saved or chosen (the one place that says
  // so). Once pressed or taken, that is the card's for the rest of the run,
  // whatever a lagging view names.
  const { committed } = rest;
  const proposedWay =
    draft || committed.access || view === null || view.access !== undefined
      ? undefined
      : PROPOSED_ACCESS;
  const proposed =
    rest.picked || committed.engine || engine ? undefined : installedEngines(view)[0];
  const access =
    sending?.access ?? draft ?? committed.access ?? view?.access ?? proposedWay ?? PROPOSED_ACCESS;
  const shown =
    sending?.engine ??
    rest.picked ??
    committed.engine ??
    (rest.engines ? engine : null) ??
    proposed;
  // What Next sends of the engine: the person's pick on this card, or the
  // proposal; one taken or chosen already is kept unsent.
  const picking = rest.picked ?? proposed;
  const chosen = session && step && !rest.engines ? { session, step } : undefined;
  // A send not answered in `CHOICE_SLOW_MS` says so, and Later may go on.
  useEffect(() => {
    if (!sending || sending.slow) return;
    const timer = window.setTimeout(
      () => setCard((now) => (now === sending ? { ...now, slow: true } : now)),
      CHOICE_SLOW_MS,
    );
    return () => window.clearTimeout(timer);
  }, [sending]);
  /** The one send: what the person chose on this card of how it works (or
   * the proposal where none is saved), then their pick of the engine (or the
   * proposal where none is chosen), each where no answer took it yet; then
   * on, or the card as it was with what the answer said. Nothing untouched
   * is sent. */
  const send = async (to: EngineId | undefined, leaves: boolean) => {
    if (lock.current) return;
    lock.current = true;
    const { committed } = rest;
    const way = draft ?? proposedWay;
    setCard({ at: "sending", engine: to, access, back: rest, slow: false });
    const stay = (said: Resting["said"], kept: Committed, picked?: EngineId) => {
      lock.current = false;
      if (left.current) return;
      setCard({ at: "resting", committed: kept, engines: rest.engines, picked, said });
    };
    let kept = committed;
    if (way && way !== committed.access) {
      const problem = await request({ type: "set-access", access: way });
      if (problem) return stay({ problem }, committed, to);
      kept = { ...committed, access: way };
      setDraft(undefined);
    }
    if (to && to !== committed.engine) {
      const answer = await agent.choose(to);
      if ("problem" in answer) return stay({ problem: answer.problem }, kept, to);
      const title = engineSpec(to).title;
      if (answer.picked === "superseded")
        return stay({ note: `A later choice replaced ${title}.` }, kept);
      if (answer.picked === "queued")
        return stay(
          { note: `${title} is saved and takes over once Matter's agent finishes its turn.` },
          { ...kept, engine: to },
          to,
        );
      // Choosing one that isn't here installs it, by either path: the person's act.
      const here = view?.engines[to];
      if (here?.install.state === "absent" && here.get.by !== "hand" && here.get.by !== "none")
        void request({ type: "install", engine: to });
      kept = { ...kept, engine: to };
    }
    lock.current = false;
    if (left.current) return;
    if (leaves) return onNext();
    setCard({ at: "resting", committed: kept, engines: false });
  };
  // Drawn with the focus on nothing, as when the card opens or the control
  // pressed went away: with a proposal, Next, so Enter goes on; once an
  // engine is chosen, when it asks, and the engines again on Change; with
  // none, the card's title, which shows no ring, so Tab enters the engines.
  const title = useRef<HTMLHeadingElement>(null);
  const onward = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const now = document.activeElement;
    if (sending || (now !== document.body && now !== title.current)) return;
    const card = title.current?.parentElement;
    if (chosen) return focusChoice(card?.querySelector('fieldset[aria-label="Permissions"]'));
    if (proposed) return onward.current?.focus({ preventScroll: true });
    if (engine) return focusChoice(card?.querySelector('fieldset[aria-label="Agent"]'));
    if (view && now === document.body) title.current?.focus({ preventScroll: true });
  });
  const ways = (
    <div className="onboarding-access">
      <h3 className="onboarding-subtitle">When should it ask you?</h3>
      <AccessPicker
        agent={agent}
        ownEngine={shown ?? engine ?? undefined}
        held={{ access, onPick: setDraft }}
      />
    </div>
  );
  return (
    <>
      <h2 ref={title} className="onboarding-title" tabIndex={-1}>
        Choose your agent
      </h2>
      {/* While a send is on its way, every control in the card's choices
          waits with it: the engines, the ways, Change and any setup step. */}
      {/* The choices scroll in a box of their own, clear above the actions: a
          fieldset itself neither scrolls by wheel nor clips its paint. */}
      <div className="onboarding-scroll">
        <fieldset className="onboarding-choices" disabled={Boolean(sending)}>
          {chosen ? (
            <Chosen
              agent={agent}
              {...chosen}
              access={ways}
              openExternal={openExternal}
              onChange={() => setCard({ ...rest, engines: true, said: undefined })}
            />
          ) : (
            <>
              <p className="onboarding-line">{AGENT_LINE}</p>
              <EngineTiles
                agent={agent}
                pressed={shown ?? undefined}
                disabled={!view}
                onPick={(to) =>
                  // Only an answer says an engine is taken: the view may still name one that failed.
                  to === rest.committed.engine
                    ? setCard({ ...rest, engines: false, picked: undefined, said: undefined })
                    : void send(to, false)
                }
              />
              {(shown || engine) && ways}
              {agent.ended ? (
                <div className="onboarding-step onboarding-problem" role="alert">
                  <p>
                    Matter's agent stopped.
                    {agent.ended.problem && ` ${problemLine(agent.ended.problem)}`}
                  </p>
                  <Button size="sm" onClick={() => void request({ type: "open" })}>
                    Start again
                  </Button>
                </div>
              ) : (
                !view && (
                  <p className="onboarding-step onboarding-status">
                    <Working label="Starting" />
                  </p>
                )
              )}
            </>
          )}
        </fieldset>
      </div>
      {sending ? (
        <p className="onboarding-sending" role="status">
          <WaitingWords>
            {sending.slow
              ? `This is taking long. You can go on with Later; ${sending.engine ? engineSpec(sending.engine).title : "your choice"} is still being chosen…`
              : sending.engine
                ? `Choosing ${engineSpec(sending.engine).title}…`
                : "Saving when it asks you…"}
          </WaitingWords>
        </p>
      ) : rest.said && "problem" in rest.said ? (
        <p className="onboarding-problem onboarding-not-taken" role="alert">
          {problemLine(rest.said.problem)}
        </p>
      ) : (
        rest.said && (
          <p className="onboarding-sending" role="status">
            {rest.said.note}
          </p>
        )
      )}
      <div className="onboarding-actions">
        <Button
          variant="ghost"
          disabled={Boolean(sending) && !sending?.slow}
          onClick={() => {
            // Gone on during a slow send: it goes on, and its answer moves the card no more.
            if (sending) left.current = true;
            onLater();
          }}
        >
          Later
        </Button>
        <Button
          ref={onward}
          variant="primary"
          disabled={!picking && !engine && !committed.engine}
          busy={Boolean(sending)}
          onClick={() => void send(picking, true)}
        >
          Next
        </Button>
      </div>
    </>
  );
}

/** The engine chosen, alone: its name with Change, where it stands, and when
 * it asks. Change waits while it installs or signs in, which Cancel ends. */
function Chosen({
  agent,
  session,
  step,
  access,
  openExternal,
  onChange,
}: {
  agent: AgentState;
  session: SessionView;
  step: Step;
  /** When it asks, under it. */
  access: ReactNode;
  openExternal(url: string): void;
  onChange(): void;
}) {
  const name = engineSpec(session.engine).title;
  return (
    <>
      {/* The agent and Change keep their row; every setup state has the same
          row beneath it, so finishing an install cannot move Next. */}
      <div className="onboarding-chosen">
        <AgentIcon engine={session.engine} />
        <strong>{name}</strong>
        <div className="onboarding-chosen-status">
          {step.kind === "needsChoice" ? (
            <div className="onboarding-choice">
              <p className="onboarding-line">
                {name} doesn't offer this choice. Choose another below.
              </p>
              <NeededChoice agent={agent} state={session} option={step.option} />
            </div>
          ) : (
            <EngineStatus agent={agent} session={session} openExternal={openExternal} />
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="onboarding-chosen-change"
          disabled={step.kind === "installing" || step.kind === "signingIn"}
          onClick={onChange}
        >
          Change
        </Button>
      </div>
      {access}
    </>
  );
}

/** The one option, or the mode, whose value the engine doesn't take, to pick
 * another before anything is sent, and why a pick was refused: the engine
 * writes that as the conversation's newest problem. */
function NeededChoice({
  agent,
  state,
  option,
}: {
  agent: AgentState;
  state: SessionView;
  option: string;
}) {
  const { view, request } = useConversation(MATTER);
  const newest = view.status === "ready" ? view.journal.entries.at(-1) : undefined;
  const refused = newest?.kind === "note" && newest.tone === "problem" ? newest : undefined;
  const needed = option === "mode" ? state.mode : state.options.find(({ id }) => id === option);
  if (!needed) return null;
  return (
    <>
      <Choice
        label={
          option === "mode"
            ? "When it asks"
            : (state.options.find(({ id }) => id === option)?.name ?? option)
        }
        value={needed.current}
        values={needed.values}
        disabled={needed.choice?.state === "applying"}
        choice={needed.choice}
        needed
        onPick={async (value) => {
          const problem =
            option === "mode"
              ? await agent.act({ op: "set-mode", mode: value })
              : await request({ op: "set-option", option, value }).then((reply) =>
                  reply.ok ? undefined : reply.problem,
                );
          if (problem) throw failureError(problem);
        }}
      />
      {refused && (
        <p className="onboarding-problem" role="alert">
          {refused.text}
        </p>
      )}
    </>
  );
}
