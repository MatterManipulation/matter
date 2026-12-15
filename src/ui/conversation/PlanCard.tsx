// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import { useContext, useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { usePersonAct } from "./controls.ts";
import { keyed } from "./Diff.tsx";
import { type Access, AnswerOwner, ConversationHostContext } from "./host.ts";
import { MarkdownText } from "./markdown/MarkdownText.tsx";
import { Chevron } from "./marks.tsx";
import { FindFold, useOpen } from "./transcript-context.tsx";
import type { ConversationPlan as PlanEntry } from "./types.ts";

export type ProposalEntry = Extract<AgentEntry, { kind: "proposal" }>;

const STEP_MARK = { completed: "check", in_progress: "current", pending: "pending" } as const;

/** Whether the plan has steps and every one of them is completed. */
export const planDone = (plan: PlanEntry): boolean =>
  plan.steps.length > 0 && plan.steps.every((step) => step.status === "completed");

/** The engine's checklist for the turn. Once every step is done it folds to
 * one line, which opens again. A step still in progress blinks only while its
 * turn runs: one a stopped turn left behind holds still. */
export function Plan({ plan, live }: { plan: PlanEntry; live: boolean }) {
  const done = planDone(plan);
  const key = `plan:${plan.id}`;
  const [open, setOpen] = useOpen(key, () => false);
  return (
    <>
      {done && !open && (
        <button
          type="button"
          className="conversation-plan-summary conversation-plan-done"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          <Icon name="check" />
          Plan: {plan.steps.length === 1 ? "1 step" : `${plan.steps.length} steps`} done
          <Chevron direction="right" />
        </button>
      )}
      <FindFold foldKey={key} open={!done || open}>
        <section
          className="conversation-plan"
          aria-label="Plan"
          data-entry={plan.id}
          data-live={live || undefined}
        >
          <header>
            <span>Plan</span>
            {done && (
              <Tooltip label="Fold the plan">
                <button
                  type="button"
                  className="conversation-plan-fold"
                  onClick={() => setOpen(false)}
                >
                  <Chevron direction="down" />
                </button>
              </Tooltip>
            )}
          </header>
          <ol>
            {keyed(plan.steps, (step) => step.content).map(({ key, item: step }) => (
              <li key={key} data-status={step.status}>
                <Icon name={STEP_MARK[step.status]} />
                <span>{step.content}</span>
              </li>
            ))}
          </ol>
        </section>
      </FindFold>
    </>
  );
}

/** A plan the agent proposes in plan mode: Implement starts the work, and
 * the person's reply changes it; a side question offers none. A read-only agent's Implement leaves read-only
 * for how agents work as Settings → Agent says, so it asks first, naming that
 * way, which goes with the Implement. A plan a newer one replaced folds to a line. */
export function PlanCard({ proposal, readOnly }: { proposal: ProposalEntry; readOnly: boolean }) {
  const owner = useContext(AnswerOwner);
  const host = useContext(ConversationHostContext);
  const act = usePersonAct();
  const [step, setStep] = useState<
    { kind: "idle" } | { kind: "confirming"; access: Access } | { kind: "starting" }
  >({ kind: "idle" });
  const [problem, setProblem] = useState<Problem>();
  const key = `proposal:${proposal.id}`;
  const [open, setOpen] = useOpen(key, () => false);
  const folded = proposal.state !== "open" && proposal.state !== "implemented";
  const implement = async (access?: Access) => {
    if (!owner) return;
    setProblem(undefined);
    setStep({ kind: "starting" });
    // It stays starting until the plan reads as implemented, which hides the button.
    const result = await act(owner, {
      op: "implement",
      proposal: proposal.id,
      ...(access ? { access: access.value } : {}),
    });
    if (!result.ok) {
      setProblem(result.problem);
      setStep({ kind: "idle" });
    }
  };
  /** A read-only agent's Implement names the access it takes before it goes. */
  const press = () => {
    const access = readOnly ? host?.access?.() : undefined;
    if (access) setStep({ kind: "confirming", access });
    else void implement();
  };
  return (
    <>
      {folded && !open && (
        <button
          type="button"
          className="conversation-plan-summary"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          Earlier plan
          <Chevron direction="right" />
        </button>
      )}
      <FindFold foldKey={key} open={!folded || open}>
        <section
          className="conversation-proposal"
          aria-label="Proposed plan"
          data-entry={proposal.id}
          data-state={proposal.state}
        >
          <header>
            <span>Plan</span>
            {proposal.state === "implemented" && (
              <span className="conversation-proposal-state">Implemented</span>
            )}
            <CopyButton text={proposal.text} label="Copy the plan" />
          </header>
          <MarkdownText text={proposal.text} record={proposal.id} />
          {/* A side question stays read-only, and a helper's plan is its answer: neither offers Implement. */}
          {proposal.state === "open" &&
            owner &&
            owner.kind !== "side" &&
            owner.kind !== "helper" && (
              <div className="matter-conversation conversation-approval-options">
                {step.kind === "confirming" ? (
                  <>
                    <p className="conversation-proposal-ask">Implement with {step.access.name}?</p>
                    <Button size="sm" variant="primary" onClick={() => void implement(step.access)}>
                      Implement
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setStep({ kind: "idle" })}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={step.kind === "starting"}
                    onClick={press}
                  >
                    {step.kind === "starting" ? "Starting…" : "Implement"}
                  </Button>
                )}
              </div>
            )}
          {problem && <p role="alert">{problemLine(problem)}</p>}
        </section>
      </FindFold>
    </>
  );
}
