// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import { memo, useContext, useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { draftOf, type QuestionDraft, type QuestionField } from "../../sdk/agent-questions.ts";
import { capitalized } from "../../sdk/agent-stamp.ts";
import { MATTER_REQUESTER, requestedBy } from "../../sdk/confirmations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { type ShownAsk, useAskShown } from "../frame.tsx";
import { Button } from "../primitives.tsx";
import { QuarkIcon } from "../QuarkIcon.tsx";
import { ApprovalPending, Head } from "./ApprovalCard.tsx";
import { useArmed } from "./ApprovalOptions.tsx";
import type { AnswerBox } from "./answer-box.ts";
import { askKey, useAskInFront } from "./ask-in-front.ts";
import { useComputerAway } from "./away.ts";
import { ConfirmationForm } from "./ConfirmationForm.tsx";
import { useControls, usePersonAct } from "./controls.ts";
import { ConversationHostContext, useConversationComputer } from "./host.ts";
import { useWindowKeeps } from "./kept-per-computer.tsx";
import { MatterSign } from "./marks.tsx";
import { QuestionForm } from "./QuestionForm.tsx";
import { requestKey } from "./transcript-context.tsx";
import type { ConversationRequest, ConversationTool as ToolEntry } from "./types.ts";

type AskedEntry = Extract<AgentEntry, { kind: "asked" }>;

/** Whether two values of one question field's draft are equal. */
function sameDraftValue(
  a: QuestionDraft[string] | undefined,
  b: QuestionDraft[string] | undefined,
): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, index) => item === b[index]);
  if (
    typeof a === "object" &&
    a !== null &&
    !Array.isArray(a) &&
    typeof b === "object" &&
    b !== null &&
    !Array.isArray(b)
  ) {
    if (a.own !== b.own) return false;
    if ("picked" in a && "picked" in b) return sameDraftValue(a.picked, b.picked);
    return !("picked" in a) && !("picked" in b);
  }
  return false;
}

/** Whether the person has chosen or typed anything into a question beyond its
 * initial draft: untouched or cleared back to defaults counts as none. */
function hasQuestionDraft(
  fields: readonly QuestionField[],
  draft: QuestionDraft | undefined,
): boolean {
  if (!draft) return false;
  const start = draftOf(fields);
  return fields.some((field) => !sameDraftValue(draft[field.key], start[field.key]));
}

/** What waits for the person, and whose it is when it isn't the
 * conversation's own agent's: a subagent's, by its name. */
export interface PendingAsk {
  request: ConversationRequest;
  whose?: string;
}

/**
 * What waits for the person in the conversation in view, one at a time, over
 * its message box: the one the person picked on Matter's waiting card while
 * it waits (`askInFront`), else the oldest, saying what it asks, with "1 of 4" while more
 * wait; the next shows once it is answered. Every one it holds is marked
 * shown, so Matter's waiting card leaves them to it. `calls` are the
 * conversation's steps by record, which say what an approval's call is.
 * It draws again only when they change, never with a streamed word.
 */
export const PendingPanel = memo(function PendingPanel({
  asks,
  calls,
  folder,
  answeredByAgents = [],
  box,
  onOpenLink,
}: {
  asks: readonly PendingAsk[];
  /** Opens a request's source link where the conversation opens its links. */
  onOpenLink(url: string): void | Promise<void>;
  calls: ReadonlyMap<string, ToolEntry>;
  folder?: string | undefined;
  /** Questions an agent answered, by their card's ID (`entryFacts`). */
  answeredByAgents?: readonly AskedEntry[];
  /** The message box under it, which takes a question's own words. */
  box?: AnswerBox | undefined;
}) {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const first = useAskInFrontOf(asks);
  // The question in front of the person when it went: when an agent's answer
  // took it and the person had started choosing or typing, the card stays in
  // front, held, saying so, with their draft still in it, until they close it.
  // When they had entered nothing, the card goes at once.
  const [shown, setShown] = useState(first);
  const [gone, setGone] = useState<PendingAsk>();
  // What the person had chosen or typed on each question, kept here: the
  // question can leave before its answer's record arrives, and the card
  // drawn again for that record starts from it. Its window keeps them across
  // a switch of computer (`KeptPerComputer`).
  const [own] = useState(() => new Map<string, QuestionDraft>());
  const computer = useConversationComputer();
  const drafts = useWindowKeeps()?.questionDrafts(computer) ?? own;
  const lost = gone?.request.kind === "question" ? gone.request.question.id : undefined;
  const answered = lost ? answeredByAgents.find((entry) => entry.id === lost) : undefined;
  if (first !== shown) {
    setShown(first);
    // Asks are made again as requests change: the same one keeps its key.
    const key = shown && requestKey(shown.request);
    const left = asks.some((ask) => requestKey(ask.request) === key) ? undefined : shown;
    if (left?.request.kind === "question") {
      const { id, fields } = left.request.question;
      if (!hasQuestionDraft(fields, drafts.get(id))) drafts.delete(id);
      else if (!answered) setGone(left);
    }
  }
  const current = answered ? gone : first;
  if (!current) return null;
  return (
    <section
      ref={setPanel}
      className="matter-conversation conversation-pending"
      aria-label="Waiting for your answer"
    >
      {asks.map(({ request }) => (
        <Shown key={requestKey(request)} request={request} panel={panel} />
      ))}
      {/* The next takes the place of the one answered, fading in where it was. */}
      <div key={requestKey(current.request)} className="conversation-pending-body">
        <Pending
          ask={current}
          count={Math.max(asks.length, 1)}
          calls={calls}
          folder={folder}
          drafts={drafts}
          box={box}
          onOpenLink={onOpenLink}
          {...(answered
            ? {
                first: {
                  answered,
                  close: () => {
                    if (lost) drafts.delete(lost);
                    setGone(undefined);
                  },
                },
              }
            : {})}
        />
      </div>
    </section>
  );
});

/** The ask a panel over `asks` shows in front: the one the person picked on
 * Matter's waiting card while it waits (`askInFront`), else the oldest. Its
 * transcript reads the same one (`AskedNow`). */
export function useAskInFrontOf(asks: readonly PendingAsk[]): PendingAsk | undefined {
  const inFront = useAskInFront(useConversationComputer());
  return (inFront && asks.find((ask) => askKey(shownAsk(ask.request)) === inFront)) || asks[0];
}

/** Who answered a question first, when an agent's answer took it from the
 * person, and what they answered. */
function AnsweredFirst({ answered, close }: { answered: AskedEntry; close(): void }) {
  const { answeredBy, reply } = answered;
  const gave =
    reply.kind === "answered"
      ? reply.answers.flatMap((answer) =>
          "secret" in answer ? [] : [...answer.chose, ...(answer.said ? [answer.said] : [])],
        )
      : [];
  return (
    <p className="conversation-pending-first" role="status">
      <span className="conversation-pending-first-words">
        {capitalized(answeredBy ?? "An agent")} answered first
        {gave.length > 0 ? `: ${gave.join(", ")}` : ""}. Yours wasn't sent.
      </span>
      <Button onClick={close}>Close</Button>
    </p>
  );
}

/** A request as a window says it draws it. */
const shownAsk = (request: ConversationRequest): ShownAsk =>
  request.kind === "confirmation"
    ? { kind: "confirmation", id: request.request.id }
    : {
        owner: request.owner,
        kind: request.kind,
        id: request.kind === "approval" ? request.approval.id : request.question.id,
      };

function Shown({ request, panel }: { request: ConversationRequest; panel: HTMLElement | null }) {
  useAskShown(shownAsk(request), panel);
  return null;
}

function Pending({
  ask,
  count,
  calls,
  folder,
  first,
  drafts,
  box,
  onOpenLink,
}: {
  ask: PendingAsk;
  onOpenLink(url: string): void | Promise<void>;
  count: number;
  calls: ReadonlyMap<string, ToolEntry>;
  folder: string | undefined;
  drafts: Map<string, QuestionDraft>;
  box: AnswerBox | undefined;
  /** An agent answered it first: it is held, and says so. */
  first?: { answered: AskedEntry; close(): void };
}) {
  const { request, whose } = ask;
  const act = usePersonAct();
  // Each waits a moment as it shows, so a press meant for the one before can't
  // answer it; and while its computer is away, what is typed in it stays and
  // its answers wait for it to be back, the card still there if it still asks.
  const away = useComputerAway();
  const armed = useArmed(true) && !away;
  const [problem, setProblem] = useState<Problem>();
  const send = async (action: Parameters<typeof act>[1]) => {
    setProblem(undefined);
    const result = await act(request.owner, action);
    if (!result.ok) setProblem(result.problem);
    return result.ok;
  };
  const body =
    request.kind === "approval" ? (
      <ApprovalPending
        approval={request.approval}
        conversation={request.owner}
        folder={folder}
        step={request.approval.call === undefined ? undefined : calls.get(request.approval.call)}
        whose={whose}
        count={count}
        armed={armed}
        answer={(option, note) =>
          send({ op: "answer", approval: request.approval.id, option, ...(note ? { note } : {}) })
        }
      />
    ) : request.kind === "question" ? (
      <>
        <QuestionForm
          question={request.question}
          conversation={request.owner}
          whose={whose}
          count={count}
          reply={async (reply) => {
            const taken = await send({ op: "reply", question: request.question.id, reply });
            // Answered, its card settles: what the person had typed goes with it.
            if (taken) drafts.delete(request.question.id);
            return taken;
          }}
          armed={armed && !first}
          settled={first !== undefined}
          kept={drafts}
          box={first ? undefined : box}
          takesFocus
        />
        {first && <AnsweredFirst {...first} />}
      </>
    ) : (
      <ConfirmationPending
        request={request.request}
        count={count}
        armed={armed}
        onOpenLink={onOpenLink}
        box={box}
      />
    );
  return (
    <>
      {body}
      {problem && <p role="alert">{problemLine(problem)}</p>}
    </>
  );
}

/** A request Matter holds that the agent's call raised: who asks, then the
 * request as the waiting card shows it. The answer goes to main as the
 * waiting card's does. */
function ConfirmationPending({
  request,
  count,
  armed,
  onOpenLink,
  box,
}: {
  request: Extract<ConversationRequest, { kind: "confirmation" }>["request"];
  count: number;
  /** The message box under it, where the keys go once it is answered. */
  box?: AnswerBox | undefined;
  armed: boolean;
  onOpenLink(url: string): void | Promise<void>;
}) {
  const icon = useContext(ConversationHostContext)?.quarks?.icon(
    request.requester.installation ?? "",
  );
  const { answerRequest } = useControls();
  return (
    <>
      <Head
        icon={
          request.requester.id === MATTER_REQUESTER.id ? (
            <MatterSign />
          ) : (
            icon && <QuarkIcon url={icon} />
          )
        }
        title={request.title}
        // Asked in this conversation: who asks needs no saying here.
        whose={request.permission ? undefined : requestedBy(request)}
        count={count}
      />
      <ConfirmationForm
        request={request}
        answer={async (resolution) => {
          const answered = await answerRequest(resolution);
          // Answered, the keys go back to the message box, not the page.
          if (answered.ok && request.permission) box?.focus();
          return answered;
        }}
        armed={armed}
        openLink={onOpenLink}
      />
    </>
  );
}
