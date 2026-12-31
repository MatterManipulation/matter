import {
  type Asker,
  ComputerAwayContext,
  fitsFoot,
  HandCardFoot,
  type QuestionReply,
  type RequestAnswered,
  useArmed,
  type Wants,
} from "@matter/ui/host";
import { type ReactNode, type Ref, useContext, useId } from "react";
import { namedPlace } from "../../sdk/agent-label.ts";
import {
  agentFrom,
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
  postureOf,
} from "../../sdk/confirmations.ts";
import { type AgentItem, conversationOf, type WaitingItem } from "../waiting.ts";
import { useAskers } from "./askers.ts";
import { HandApproval } from "./HandApproval.tsx";
import { HandCard } from "./HandCard.tsx";
import { HandQuestion, type StepBack } from "./HandQuestion.tsx";
import { HandRequest } from "./HandRequest.tsx";

/** How each kind of item is answered, through its own owner. */
export interface Answers {
  answer(
    item: Extract<WaitingItem, { kind: "confirmation" }>,
    resolution: ConfirmationResolution,
  ): Promise<RequestAnswered>;
  approve(item: Extract<AgentItem, { kind: "approval" }>, option: string): Promise<boolean>;
  reply(item: Extract<AgentItem, { kind: "question" }>, reply: QuestionReply): Promise<boolean>;
}

/** The IDs a card is named by: its name, and what it says under it. */
interface Named {
  readonly titleId: string;
  readonly saysId: string;
}
const useNamed = (): Named & { readonly moreId: string } => {
  const id = useId();
  return { titleId: `${id}-title`, saysId: `${id}-says`, moreId: `${id}-more` };
};

/**
 * What waits for the person's answer, on the phone's card: who asks and two
 * circles at its foot, the exact thing over them. A press on the
 * conversation's name goes there, where every other answer is.
 */
export function HandWaiting({
  ref,
  item,
  behind,
  on,
  inert,
  settled,
  stepBack,
  onOpen,
  opens,
  onAway,
  answers,
}: {
  ref: Ref<HTMLElement>;
  item: WaitingItem;
  /** How many more wait. */
  behind: number;
  /** The computer that asks, while there are several. */
  on: string | undefined;
  /** A sheet the person opened lies over it. */
  inert: boolean;
  /** Whether a moment has passed since such a sheet closed. */
  settled: boolean;
  stepBack: StepBack;
  onOpen: (() => void) | undefined;
  /** Whether that is the conversation itself, not its quark's list. */
  opens: boolean;
  onAway(): void;
  answers: Answers;
}) {
  const { titleId, saysId, moreId } = useNamed();
  return (
    <HandCard
      ref={ref}
      role="dialog"
      aria-labelledby={`${titleId} ${saysId}`}
      aria-describedby={behind > 0 ? moreId : undefined}
      inert={inert}
      data-settling={settled ? undefined : ""}
      behind={behind}
      onAway={onAway}
    >
      {behind > 0 && (
        <span id={moreId} className="matter-sr-only">
          {behind} more waiting
        </span>
      )}
      <Asked
        key={item.id}
        item={item}
        on={on}
        named={{ titleId, saysId }}
        stepBack={stepBack}
        onOpen={onOpen}
        opens={opens}
        answers={answers}
      />
    </HandCard>
  );
}

/**
 * One item, keyed by its ID, over its foot: on the card, and, the person's own
 * request, on its sheet. Its answers take no press for a moment after it came,
 * by itself, from home or as the one before was answered: ✓ stands where the
 * message box has Send.
 */
export function Asked({
  item,
  on,
  named: { titleId, saysId },
  stepBack,
  onOpen,
  opens = false,
  answers: { answer, approve, reply },
}: {
  item: WaitingItem;
  on: string | undefined;
  named: Named;
  stepBack: StepBack;
  onOpen?: (() => void) | undefined;
  opens?: boolean;
  answers: Answers;
}) {
  // Its computer away, what is typed stays and its answers wait for it.
  const away = useContext(ComputerAwayContext);
  const armed = useArmed(true) && !away;
  const askers = useAskers(item.computer);
  const computer = on && <p className="hand-card-quiet">On {on}</p>;
  const foot = (
    who: { asker: Asker; wants: Wants; title: string; whole?: boolean },
    says: string | undefined,
    circles: ReactNode,
  ) => (
    <HandCardFoot {...who} titleId={titleId} says={says} saysId={saysId} onOpen={onOpen}>
      {circles}
    </HandCardFoot>
  );
  if (item.kind === "confirmation") {
    const { request } = item;
    const { says, stated, heading, ...who } = whoAsks(request, askers);
    return (
      <HandRequest
        request={stated}
        armed={armed}
        on={computer}
        heading={heading}
        answer={(resolution) => answer(item, resolution)}
        foot={(circles) => foot(who, says, circles)}
      />
    );
  }
  const conversation = conversationOf(item.owner);
  const who = {
    asker: askers.agentOf(conversation),
    title: conversationName(item.owner),
  };
  return item.kind === "approval" ? (
    <HandApproval
      approval={item.approval}
      conversation={conversation}
      armed={armed}
      opens={opens}
      on={computer}
      answer={(option) => approve(item, option)}
      foot={(says, circles) => foot({ ...who, wants: "permission" }, says, circles)}
    />
  ) : (
    <HandQuestion
      question={item.question}
      conversation={conversation}
      armed={armed}
      on={computer}
      reply={(next) => reply(item, next)}
      stepBack={stepBack}
      foot={(says, circles) => foot({ ...who, wants: "answer" }, says, circles)}
    />
  );
}

/** An agent's conversation, by the name home has for it. */
const conversationName = (owner: AgentItem["owner"]): string =>
  owner.kind === "matter-agent"
    ? "Matter"
    : owner.kind === "quark"
      ? (namedPlace(owner.quark.title, owner.place) ?? owner.name)
      : owner.name;

/** Who asks for a request, as the foot says it: in a conversation, its name
 * over what is asked; in none, what is asked over who does. The person's own
 * asks nobody: its few words of what it takes stand there, and not over it too
 * (`stated`, what the card still states). */
function whoAsks(
  request: ConfirmationRequest,
  askers: ReturnType<typeof useAskers>,
): {
  asker: Asker;
  wants: Wants;
  title: string;
  whole?: boolean;
  says: string;
  /** What is asked, where the foot has no room for it. */
  heading?: string | undefined;
  stated: ConfirmationRequest;
} {
  const { caller, requester, title, summary } = request;
  const posture = postureOf(caller);
  const wants: Wants = posture === "agent" ? "permission" : "none";
  const own = requester.id === MATTER_REQUESTER.id;
  if (caller?.kind === "matter-agent" || caller?.kind === "quark-agent") {
    // Whose act it is, where it isn't Matter's: the ring says only whose agent asks.
    const asks = own ? title : `${requester.title}: ${title}`;
    return {
      asker: askers.agentOf(
        caller.kind === "quark-agent" ? caller.conversation : { kind: "matter" },
      ),
      wants,
      title:
        caller.kind === "quark-agent"
          ? (askers.nameOf(caller.conversation) ?? caller.name)
          : "Matter",
      says: fitsFoot(asks) ? asks : "Asks for permission",
      heading: fitsFoot(asks) ? undefined : asks,
      stated: request,
    };
  }
  const asker = askers.quarkOf(requester.installation);
  if (posture === "person" && summary && fitsFoot(summary)) {
    const { summary: _said, ...stated } = request;
    return { asker, wants, title, whole: true, says: summary, stated };
  }
  const agent =
    caller?.kind === "outside"
      ? "an agent outside Matter"
      : caller?.kind === "computer"
        ? agentFrom(caller.name)
        : undefined;
  // Matter's card turning an action on names who asks in words of its own.
  const says = request.permission
    ? request.permission.askedBy
    : !agent
      ? requester.title
      : own
        ? `${agent.charAt(0).toUpperCase()}${agent.slice(1)} asks`
        : `${requester.title} asks, for ${agent}`;
  return { asker, wants, title, whole: true, says, stated: request };
}
