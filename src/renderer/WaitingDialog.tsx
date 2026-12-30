import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  ModalBackdrop,
  ModalPanel,
  relativeTime,
  Tooltip,
  useEscapeToClose,
  useNow,
} from "@matter/ui";
import { ComputerAwayContext, type ShownAsk, useSheets } from "@matter/ui/host";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ApprovalView, QuestionView } from "../agent/view.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
  postureOf,
} from "../sdk/confirmations.js";
import type { ConversationAddress } from "../sdk/conversations.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import { firstLine } from "../sdk/turn-answer.ts";
import { ApprovalPending } from "../ui/conversation/ApprovalCard.tsx";
import { useArmed } from "../ui/conversation/ApprovalOptions.tsx";
import { askedWhat } from "../ui/conversation/asked-what.ts";
import { ConfirmationForm, type RequestAnswered } from "../ui/conversation/ConfirmationForm.tsx";
import { MatterSign, StepIcon } from "../ui/conversation/marks.tsx";
import { QuestionForm, type QuestionReply, ROW } from "../ui/conversation/QuestionForm.tsx";
import { stepOf } from "../ui/conversation/tool-steps.ts";
import { focusBack } from "../ui/focus-back.ts";
import { Icon } from "../ui/icons.tsx";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { connectionOf } from "./connections.ts";
import { MarkCardRow } from "./MarkCardRow.tsx";
import { leaveToMark } from "./motion.ts";
import { NotificationCard } from "./NotificationCard.tsx";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import {
  type AgentItem,
  answeredIn,
  chosenItem,
  conversationOf,
  lineWho,
  shownAskOf,
  type WaitingItem,
  whoAsks,
} from "./waiting.ts";

/**
 * Everything waiting for the person, on one glass card hanging from Matter's
 * mark, `top` pixels down: one item in full, a person’s own confirmation
 * first, otherwise oldest first. When more than one
 * waits, the line that says who asks ends with where this one is ("1 of 2"),
 * which a screen reader hears as it changes, and Previous and Next; nothing
 * else names the others. Each answer goes to the item's own owner (main's
 * queue over trusted IPC, or Matter's agent), and answering one shows the
 * next oldest. Later or Escape puts the card away; the items keep waiting.
 * Agent work leaves the window usable. A person's own confirmation holds
 * the window with the shared modal scrim, focus and Escape handling; in the
 * hand it is the one sheet, as every confirm of theirs is.
 * Nothing typed lands in an agent's card by accident:
 * it opens with the focus on the item, Enter there moves into the item (a
 * question's first option, or its field), Left and Right there or on the
 * arrows step between items (never in a field), stopping at the ends, and a
 * dangerous action never takes Enter.
 */
export function WaitingDialog({
  items,
  iconOf,
  answer,
  approve,
  reply,
  onLater,
  go,
  shows,
  pick,
  top,
  atHome = false,
  beside = null,
  computerOf = () => undefined,
  scope = (_computer, part) => part,
}: {
  items: readonly WaitingItem[];
  /** A quark's glyph, by its ID on its computer. */
  iconOf(computer: string, quarkId: string): string | undefined;
  /** Draws a card in its computer's scope: what it reads and changes (an
   * allowed action, the agent's mode, its quark's tools) is that computer's,
   * whichever window is in front. */
  scope?(computer: string, part: ReactNode): ReactNode;
  /** A request's answer, to the computer whose Matter holds it. */
  answer(
    item: Extract<WaitingItem, { kind: "confirmation" }>,
    resolution: ConfirmationResolution,
  ): Promise<RequestAnswered>;
  /** An agent's ask, answered through its own owner. */
  approve(
    item: Extract<AgentItem, { kind: "approval" }>,
    option: string,
    note?: string,
  ): Promise<boolean>;
  reply(item: Extract<AgentItem, { kind: "question" }>, reply: QuestionReply): Promise<boolean>;
  onLater(): void;
  /** Takes the person to a conversation on its computer, where its panel
   * answers what it asks, `ask` in front. */
  go(conversation: ShownConversation, computer: string, ask: ShownAsk): void;
  /** Whether a window of the conversation's own on its computer is in sight
   * (Matter's conversation, or one of its quark's): there what it asks is
   * answered in the window, or here in full while a dialog covers it or it is hidden. */
  shows(conversation: ShownConversation, computer: string): boolean;
  /** A computer's name, while the card has several to tell apart; none with one. */
  computerOf?(computer: string): string | undefined;
  /** A request the person picked outside the dialog, from a notification. */
  pick?: { id: string | null } | null;
  top: number;
  /** Home shows in the hand, whose own line for it hides the one beside the mark. */
  atHome?: boolean;
  /** The row's budgeted chip host; full cards still hang below the mark. */
  beside?: HTMLElement | null;
}) {
  /** The item the person picked, by its ID; the oldest shows otherwise. */
  const [chosen, setChosen] = useState<string | null>(null);
  /** The item shown last: the card keeps to its computer while it waits
   * (`chosenItem`), though another computer's older ask arrives. */
  const [kept, setKept] = useState<string | null>(null);
  // One notification for several opens on the oldest.
  useEffect(() => {
    if (pick) setChosen(pick.id);
  }, [pick]);
  const now = useNow();
  const sheets = useSheets();
  const heading = useId();
  /** The person's own request they put away in the hand, whose cancel is on
   * its way: its sheet is gone, and back should the cancel not be taken. */
  const [leaving, setLeaving] = useState<string>();
  const detail = useRef<HTMLElement>(null);
  const card = useRef<HTMLElement>(null);
  const item =
    items.find((item) => item.kind === "confirmation" && item.request.caller?.kind === "person") ??
    chosenItem(items, chosen, kept);
  const shownNow = item?.id ?? null;
  useEffect(() => setKept(shownNow), [shownNow]);
  // The person's own request is theirs to answer now: Escape cancels it.
  const started =
    item?.kind === "confirmation" && postureOf(item.request.caller) === "person"
      ? item.request.id
      : undefined;
  // Put away, the card goes back into the mark it hung from.
  const later = () => leaveToMark(card.current, onLater);
  // Its computer away, nothing of it is answered, a cancel of the person's
  // own included: the card's way out is to be put away, by Escape too.
  const held = useAtomValue(connectionsAtom);
  const itemAway = item !== undefined && connectionOf(held, item.computer)?.state.kind === "away";
  // What a conversation out of sight asks is one line here: whose it is and
  // what it asks, and a press that goes there, where its panel answers it.
  const asked = item && !started ? answeredIn(item) : undefined;
  const where = item && asked && !shows(asked, item.computer) ? asked : undefined;
  const hidden = where !== undefined && atHome && Boolean(beside);
  useEscapeToClose(later, item !== undefined && (!started || itemAway) && !hidden);
  // The item shown changed (the one before was answered, or the card just
  // opened): a focus left on nothing goes to the item.
  const shownId = item?.id;
  // Matter's card turning an action on leaves keys where the person types:
  // none they meant for their words can reach its answers.
  const turnsOn = item?.kind === "confirmation" && item.request.permission !== undefined;
  useEffect(() => {
    if (!started && shownId && !card.current?.contains(document.activeElement)) {
      if (turnsOn && document.activeElement?.matches("input, textarea, [contenteditable='true']"))
        return;
      detail.current?.focus();
    }
  }, [shownId, started, turnsOn]);
  // Put away or answered last, the focus it took goes back where it was.
  useLayoutEffect(() => {
    if (started) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const shown = card.current;
    return () => {
      if (shown?.contains(document.activeElement) || document.activeElement === document.body)
        focusBack(opener);
    };
  }, [started]);
  if (!item) return null;
  /** Shown without the person picking it: its answers wait a moment, so a
   * click meant for the item before can't answer this one. */
  const unpicked = item.id !== chosen;
  const at = items.indexOf(item);
  /** Shows the item `by` away, oldest first, stopping at the ends. */
  const step = (by: number) => {
    const to = items[Math.min(Math.max(at + by, 0), items.length - 1)];
    if (to && to !== item) setChosen(to.id);
  };
  // Keys on the item itself or its arrows; a field keeps its own.
  const keys = (event: KeyboardEvent) => {
    const onItem = event.target === detail.current;
    const onArrows = event.target instanceof Element && event.target.closest(".waiting-steps");
    if (!onItem && !onArrows) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    } else if (onItem && event.key === "Enter") {
      event.preventDefault();
      // Into its field; Matter's card turning an action on, onto Keep off,
      // the answer it starts on.
      const inside = detail.current;
      const turnsOn = item.kind === "confirmation" && item.request.permission !== undefined;
      (
        inside?.querySelector<HTMLElement>(`${ROW}, input, textarea`) ??
        (turnsOn ? inside?.querySelector<HTMLElement>("[data-modal-initial-focus]") : null)
      )?.focus();
    }
  };
  const steps =
    !started && items.length > 1 ? (
      <span className="waiting-steps">
        <span className="waiting-position" role="status">
          {at + 1} of {items.length}
        </span>
        <Tooltip label="Previous request">
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="chevronLeft" />}
            aria-disabled={at === 0}
            onClick={() => step(-1)}
          />
        </Tooltip>
        <Tooltip label="Next request">
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="chevronRight" />}
            aria-disabled={at === items.length - 1}
            onClick={() => step(1)}
          />
        </Tooltip>
      </span>
    ) : null;
  // Whose computer it is, while there are several.
  const on = computerOf(item.computer);
  const iconHere = (quarkId: string) => iconOf(item.computer, quarkId);
  if (item.kind === "confirmation" && item.request.notification) {
    const { request } = item;
    return scope(
      item.computer,
      <NotificationCard
        ref={card}
        from={on ? `${request.title} · ${on}` : request.title}
        title={item.request.notification.title}
        body={item.request.notification.body}
        iconUrl={iconHere(request.requester.id)}
        top={top}
        label={request.title}
        steps={steps}
        actions={
          <ConfirmationDetail
            key={item.id}
            request={request}
            held={unpicked}
            answer={(resolution) => answer(item, resolution)}
            onLater={later}
          />
        }
      />,
    );
  }
  if (where) {
    const { who, conversation } = lineWho(item);
    const what = item.kind === "approval" ? askedWhat(item.approval, undefined) : undefined;
    // A quark's own line for its call is the exact thing here, as it is the panel's title.
    const exact = firstLine(
      what?.exact ?? what?.named ?? (what?.aside ? what.title : undefined) ?? askOf(item),
    );
    const ask =
      item.kind === "approval" && item.approval.toolKind === "edit"
        ? (exact.split(/[\\/]/).at(-1) ?? exact)
        : exact;
    // A request's label names the agent it asks for, as its card's line does.
    const named = item.kind === "confirmation" && conversation ? `${who} · ${conversation}` : who;
    const label = `${named} asks: ${ask}`;
    const title = (
      <>
        <span>{who}</span>
        {on && <span>· {on}</span>}
        {conversation && <span title={conversation}>· {conversation}</span>}
      </>
    );
    const body =
      item.kind === "approval" && item.approval.toolKind === "execute" ? <code>{ask}</code> : ask;
    const laterButton = (
      <Tooltip label="Later">
        <Button
          size="sm"
          variant="ghost"
          className="waiting-line-later"
          icon={<Icon name="close" />}
          onClick={later}
        />
      </Tooltip>
    );
    const words = (
      <span className="waiting-line-text">
        <span className="waiting-line-who">{title}</span>
        <span className="waiting-line-ask" title={exact}>
          {body}
        </span>
      </span>
    );
    return scope(
      item.computer,
      createPortal(
        <section
          ref={card}
          role="dialog"
          aria-label={label}
          className="waiting-card waiting-line matter-glass"
          data-matter-overlay=""
          style={{ "--waiting-top": `${top}px` } as CSSProperties}
        >
          {beside ? (
            <button
              type="button"
              className="waiting-line-open"
              aria-label="Open"
              title={label}
              onClick={() => go(where, item.computer, shownAskOf(item))}
            >
              <LineIcon item={item} iconOf={iconHere} />
              {words}
            </button>
          ) : (
            <MarkCardRow
              icon={<LineIcon item={item} iconOf={iconHere} />}
              title={title}
              body={body}
            >
              {steps}
              <Button
                size="sm"
                variant="primary"
                onClick={() => go(where, item.computer, shownAskOf(item))}
              >
                Open
              </Button>
              {laterButton}
            </MarkCardRow>
          )}
          {beside && steps}
          {beside && laterButton}
        </section>,
        beside ?? document.body,
      ),
    );
  }
  // Who asks, then its computer, then the conversation, which gives way first:
  // the computer's name is never cut, and nothing is said twice.
  const [who, about] = whoAsks(item);
  const asker = [who, on, about].filter(Boolean).join(" · ");
  if (sheets && started && item.kind === "confirmation") {
    if (leaving === started && !itemAway) return null;
    const cancel = () => {
      setLeaving(started);
      const back = () => setLeaving(undefined);
      answer(item, { id: started, decision: "cancelled" }).then(({ ok }) => {
        if (!ok) back();
      }, back);
    };
    return scope(
      item.computer,
      <ModalBackdrop onClose={itemAway ? later : cancel} label={`Close ${item.request.title}`}>
        <ModalPanel className="matter-confirm-modal" width="medium" aria-labelledby={heading}>
          <ConfirmationDetail
            key={item.id}
            request={item.request}
            head={
              <div className="matter-sheet-head">
                <h2 id={heading} className="matter-sheet-name">
                  {item.request.title}
                </h2>
                <span className="matter-sheet-detail">{asker}</span>
              </div>
            }
            held={unpicked}
            answer={(resolution) => answer(item, resolution)}
            onLater={later}
          />
        </ModalPanel>
      </ModalBackdrop>,
    );
  }
  const drawn = (
    <section
      ref={card}
      role="dialog"
      aria-label="Waiting for you"
      aria-modal={started ? true : undefined}
      className="waiting-card matter-glass"
      data-matter-overlay=""
      style={{ "--waiting-top": `${top}px` } as CSSProperties}
    >
      <section
        ref={detail}
        className="waiting-detail"
        tabIndex={-1}
        aria-label={askOf(item)}
        onKeyDown={keys}
      >
        <div className="waiting-who">
          <Glyph item={item} iconOf={iconHere} />
          <span className="waiting-asker" title={asker}>
            {/* Who asks and its computer wrap between their words, never after a dot. */}
            <span className="waiting-asker-head">
              <span className="waiting-asker-who">{who}</span>
              {on && (
                <span className="waiting-asker-on">
                  {" "}
                  ·{"\u00a0"}
                  {on}
                </span>
              )}
            </span>
            {about && (
              <span className="waiting-asker-about">
                {" "}
                ·{"\u00a0"}
                {about}
              </span>
            )}
          </span>
          <span className="waiting-when">{relativeTime(item.askedAt, now)}</span>
          {steps}
        </div>
        {item.kind === "confirmation" ? (
          <ConfirmationDetail
            key={item.id}
            request={item.request}
            held={unpicked}
            answer={(resolution) => answer(item, resolution)}
            onLater={later}
          />
        ) : item.kind === "approval" ? (
          <ApprovalDetail
            key={item.id}
            approval={item.approval}
            conversation={conversationOf(item.owner)}
            held={unpicked}
            answer={(option, note) => approve(item, option, note)}
            onLater={later}
          />
        ) : (
          <QuestionDetail
            key={item.id}
            question={item.question}
            conversation={conversationOf(item.owner)}
            held={unpicked}
            reply={(next) => reply(item, next)}
            onLater={later}
          />
        )}
      </section>
    </section>
  );
  return scope(
    item.computer,
    started ? (
      <ModalBackdrop
        onClose={() =>
          itemAway
            ? later()
            : item.kind === "confirmation" &&
              void answer(item, { id: started, decision: "cancelled" })
        }
      >
        {drawn}
      </ModalBackdrop>
    ) : (
      createPortal(drawn, document.body)
    ),
  );
}

/** Whose a line is: its quark's icon, or Matter's sign for Matter's agent. */
function LineIcon({
  item,
  iconOf,
}: {
  item: WaitingItem;
  iconOf(quarkId: string): string | undefined;
}) {
  if (item.kind === "confirmation") {
    if (item.request.requester.id === MATTER_REQUESTER.id) return <MatterSign />;
    const url = iconOf(item.request.requester.id);
    return url ? <QuarkIcon url={url} /> : <Icon name="question" label="Waiting for you" />;
  }
  const url = item.owner.kind === "quark" ? iconOf(item.owner.quark.id) : undefined;
  if (url) return <QuarkIcon url={url} />;
  return <MatterSign />;
}

function askOf(item: WaitingItem): string {
  if (item.kind === "approval") return stepOf(item.approval).label;
  return item.kind === "question" ? questionTitle(item.question) : item.request.title;
}

function Glyph({
  item,
  iconOf,
}: {
  item: WaitingItem;
  iconOf(quarkId: string): string | undefined;
}) {
  if (item.kind === "approval")
    return (
      <span className="waiting-glyph" aria-hidden="true">
        <StepIcon owner={stepOf(item.approval).owner} kind={item.approval.toolKind} />
      </span>
    );
  if (item.kind === "question")
    return (
      <span className="waiting-glyph" aria-hidden="true">
        <Icon name="question" />
      </span>
    );
  const { id } = item.request.requester;
  if (id === MATTER_REQUESTER.id) return <MatterSign />;
  const url = iconOf(id);
  return url ? <QuarkIcon url={url} /> : <span className="waiting-glyph" aria-hidden="true" />;
}

/** A request main holds: its title over the form a conversation draws it
 * with too, and Later when it can wait. */
function ConfirmationDetail({
  request,
  head = !request.notification && <h2 className="waiting-title">{request.title}</h2>,
  held,
  answer,
  onLater,
}: {
  request: ConfirmationRequest;
  /** What says its title: a sheet's own head, or the card's line. */
  head?: ReactNode;
  held: boolean;
  answer(resolution: ConfirmationResolution): Promise<RequestAnswered>;
  onLater(): void;
}) {
  // Its computer away: what is typed stays, and its answers wait for it.
  const away = useContext(ComputerAwayContext);
  const armed = useArmed(held) && !away;
  // Matter's card turning an action on starts on Keep off, never its yes,
  // once its answers take a press, while the focus is still on the card.
  useEffect(() => {
    if (!armed || !request.permission) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.classList.contains("waiting-detail"))
      active.querySelector<HTMLElement>("[data-modal-initial-focus]")?.focus();
  }, [armed, request.permission]);
  // Its source opens where the device opens links.
  const device = useAtomValue(deviceAtom);
  const openLink = (url: string) => device?.openExternal(url);
  return (
    <>
      {head}
      <ConfirmationForm
        request={request}
        answer={answer}
        armed={armed}
        actions={
          // Matter's card turning an action on has its two answers alone:
          // put aside, it is as every waiting card is, by Escape.
          postureOf(request.caller) !== "person" &&
          !request.permission && (
            <Button size="sm" variant="ghost" onClick={onLater}>
              Later
            </Button>
          )
        }
        openLink={openLink}
      />
    </>
  );
}

/** An approval an agent holds, in the words its conversation's card says it
 * (`ApprovalPending`, the one owner of them): what it does over the exact
 * thing, its arguments under Details, the engine's own options, and Later.
 * The card in the Conversation follows its answer. */
function ApprovalDetail({
  approval,
  conversation,
  held,
  answer,
  onLater,
}: {
  approval: ApprovalView;
  conversation: ConversationAddress;
  held: boolean;
  answer(option: string, note?: string): Promise<boolean>;
  onLater(): void;
}) {
  // Its computer away: what is typed stays, and its answers wait for it.
  const away = useContext(ComputerAwayContext);
  const armed = useArmed(held) && !away;
  return (
    <div className="matter-conversation conversation-pending-body">
      <ApprovalPending
        approval={approval}
        conversation={conversation}
        step={undefined}
        whose={undefined}
        count={1}
        armed={armed}
        answer={answer}
        folder={undefined}
        later={
          <Button size="sm" variant="ghost" onClick={onLater}>
            Later
          </Button>
        }
      />
    </div>
  );
}

/** A question Matter's agent asks: its fields, Later to put it away, Decline
 * and Send; the card in the Conversation follows its reply. */
function QuestionDetail({
  question,
  conversation,
  held,
  reply,
  onLater,
}: {
  question: QuestionView;
  conversation: ConversationAddress;
  held: boolean;
  reply(reply: QuestionReply): Promise<boolean>;
  onLater(): void;
}) {
  // Its computer away: what is typed stays, and its answers wait for it.
  const away = useContext(ComputerAwayContext);
  const armed = useArmed(held) && !away;
  return (
    <QuestionForm
      question={question}
      conversation={conversation}
      reply={reply}
      armed={armed}
      actions={
        <Button size="sm" variant="ghost" onClick={onLater}>
          Later
        </Button>
      }
    />
  );
}
