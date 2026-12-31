import { useAtomValue } from "@effect/atom-react/Hooks";
import { ModalBackdrop, ModalPanel, relativeTime, useNow } from "@matter/ui";
import {
  ApprovalPending,
  ApprovalTitle,
  ComputerAwayContext,
  ConfirmationForm,
  onLayers,
  QuestionForm,
  type QuestionReply,
  questionCardTitle,
  type RequestAnswered,
  ROW,
  type ShownAsk,
  showField,
  useArmed,
  useEscapeLayer,
  useSheets,
  within,
} from "@matter/ui/host";
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { ApprovalView, QuestionView } from "../agent/view.ts";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  postureOf,
} from "../sdk/confirmations.js";
import type { ConversationAddress } from "../sdk/conversations.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import { focusBack } from "../ui/focus-back.ts";
import { connectionOf } from "./connections.ts";
import { MarkCardHead } from "./MarkCardHead.tsx";
import { leaveToMark } from "./motion.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import {
  type AgentItem,
  answeredIn,
  chosenItem,
  conversationOf,
  lineWho,
  shownAskOf,
  type WaitingItem,
} from "./waiting.ts";

/** Where the person types, which nothing takes the keys from. */
const TYPING = "input, textarea, [contenteditable='true']";
/** Matter's open bar, which lies over the card (Nucleus.tsx). */
const BAR = "[data-matter-bar]";
/** What the person opens over the card in the hand (sheet.css): a sheet, or a
 * dialog they can put away; none in a window under home, which hides them. */
const SHEETS =
  ":root[data-hand] :is(.matter-sheets, .matter-modal-backdrop:not([data-held])):not([data-leaving], [hidden] *, .matter-workspace[data-home] *)";
/** Whether a sheet lies over `card` that isn't its own, as its "…" is. */
const underSheet = (card: HTMLElement | null) =>
  [...document.querySelectorAll(SHEETS)].some((sheet) => !card || !within(card, sheet));
/** Tells `heard` as a sheet may have come or gone, or a dialog gone to work. */
const onSheets = (heard: () => void) => {
  const stop = onLayers(heard);
  const work = new MutationObserver(heard);
  work.observe(document.body, { subtree: true, attributeFilter: ["data-held"] });
  return () => {
    stop();
    work.disconnect();
  };
};

/**
 * What waits for the person's answer, on the small bar: one item in full, a
 * person's own confirmation first, otherwise oldest first. Its one head says
 * what is asked, who asks and since when, how many more wait ("N more" opens
 * the bar, which lists them), Open, which goes to the conversation it is asked
 * in, and ×, which puts the card away: the items keep waiting, under Needs
 * you. Each answer goes to the item's own owner (main's queue over trusted
 * IPC, or Matter's agent), and answering one shows the next oldest.
 * Agent work leaves the window usable. A person's own confirmation holds
 * the window with the shared modal scrim, focus and Escape handling; in the
 * hand it is the one sheet, as every confirm of theirs is. There a sheet the
 * person opens lies over the card, which is out of reach until it is gone.
 * Nothing typed lands in an agent's card by accident: what a conversation out
 * of sight asks takes no focus, nor does anything while the person types.
 * With the focus on the item, Enter moves into it (a question's first option,
 * or its field), Left and Right step between items, stopping at the ends, and
 * a dangerous action never takes Enter.
 */
export function WaitingDialog({
  items,
  answer,
  approve,
  reply,
  onLater,
  go,
  shows,
  pick,
  onMore,
  computerOf = () => undefined,
  scope = (_computer, part) => part,
}: {
  items: readonly WaitingItem[];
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
  /** Whether a window in sight shows the conversation on its computer: there
   * Open has nowhere to go. */
  shows(conversation: ShownConversation, computer: string): boolean;
  /** A computer's name, while the card has several to tell apart; none with one. */
  computerOf?(computer: string): string | undefined;
  /** A request the person picked outside the dialog, from a notification. */
  pick?: { id: string | null } | null;
  /** Puts the card away and lists what waits, in the bar. */
  onMore(): void;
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
  /** The person's own request they put away in the hand, whose cancel is on
   * its way: its sheet is gone, and back should the cancel not be taken. */
  const [leaving, setLeaving] = useState<string>();
  const detail = useRef<HTMLElement>(null);
  const card = useRef<HTMLElement>(null);
  const titleId = useId();
  const covered = useSyncExternalStore(onSheets, () => underSheet(card.current));
  /** Whether the person is answering here: the focus was last in the card, and
   * went only with a button that waits for its answer or goes with its question. */
  const answering = useRef(false);
  const item =
    items.find((item) => item.kind === "confirmation" && item.request.caller?.kind === "person") ??
    chosenItem(items, chosen, kept);
  const shownNow = item?.id ?? null;
  // The pick over (`useWaiting`), the choice is what shows or none: one that isn't
  // on the card now comes to it later as any other does.
  if (!pick && chosen !== null && chosen !== shownNow) setChosen(null);
  useEffect(() => setKept(shownNow), [shownNow]);
  // The person's own request is theirs to answer now: Escape cancels it.
  const started =
    item?.kind === "confirmation" && postureOf(item.request.caller) === "person"
      ? item.request.id
      : undefined;
  const later = () => leaveToMark(card.current, onLater);
  // Its computer away, nothing of it is answered, a cancel of the person's
  // own included: the card's way out is to be put away, by Escape too.
  const held = useAtomValue(connectionsAtom);
  const itemAway = item !== undefined && connectionOf(held, item.computer)?.state.kind === "away";
  // What a conversation out of sight asks: Open goes there.
  const asked = !item || started ? undefined : answeredIn(item);
  const where = asked && item && !shows(asked, item.computer) ? asked : undefined;
  // One that came while Matter's bar or a sheet is open lies under it: Escape is that one's.
  useEscapeLayer(later, item !== undefined && (!started || itemAway), () =>
    !started && (document.querySelector(BAR) || underSheet(card.current)) ? card.current : null,
  );
  // The item shown changed (the one before was answered, or the card just
  // opened): a focus left on nothing goes to the item, but not one the person
  // types with, one in Matter's open bar or a sheet over it, nor for what they weren't looking at
  // and didn't pick, unless they were answering here.
  const shownId = item?.id;
  const picked = shownId !== undefined && shownId === chosen;
  const elsewhere = where !== undefined && !picked;
  useEffect(() => {
    const active = document.activeElement;
    if (started || !shownId || card.current?.contains(active)) return;
    if (active?.closest(BAR) || underSheet(card.current)) return;
    if (elsewhere && !(answering.current && active === document.body)) return;
    if (!picked && active?.matches(TYPING)) return;
    detail.current?.focus();
  }, [shownId, started, elsewhere, picked]);
  useEffect(() => {
    if (!sheets) return;
    const resized = () => {
      if (card.current) showField(card.current);
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, [sheets]);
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
  const unpicked = !picked;
  const at = items.indexOf(item);
  /** Shows the item `by` away, oldest first, stopping at the ends. */
  const step = (by: number) => {
    const to = items[Math.min(Math.max(at + by, 0), items.length - 1)];
    if (to && to !== item) setChosen(to.id);
  };
  // Keys on the item itself; a field or a button keeps its own.
  const keys = (event: KeyboardEvent) => {
    if (event.target !== detail.current) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "Enter") {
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
  // Who asks and, while there are several, whose computer it is; then the
  // conversation, which gives way first.
  const on = computerOf(item.computer);
  const { who, conversation } = lineWho(item);
  const asker = [who, on].filter(Boolean).join(" · ");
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
        <ModalPanel className="matter-confirm-modal" width="medium" aria-labelledby={titleId}>
          <div className="matter-sheet-head">
            <h2 id={titleId} className="matter-sheet-name">
              {item.request.title}
            </h2>
            <span className="matter-sheet-detail">
              {[asker, conversation].filter(Boolean).join(" · ")}
            </span>
          </div>
          <ConfirmationDetail
            key={item.id}
            request={item.request}
            held={unpicked}
            answer={(resolution) => answer(item, resolution)}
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
      inert={!started && covered}
      className="mark-card waiting-card matter-glass"
      data-matter-overlay=""
      onFocus={() => {
        answering.current = true;
      }}
      onBlur={(event) => {
        answering.current = event.target.matches(":disabled");
      }}
    >
      <section
        ref={detail}
        className="waiting-detail"
        tabIndex={-1}
        aria-labelledby={titleId}
        onKeyDown={keys}
      >
        <MarkCardHead
          titleId={titleId}
          asks
          title={<ItemTitle item={item} />}
          who={asker}
          about={conversation}
          when={relativeTime(item.askedAt, now)}
          // The person's own confirmation is answered before anything else.
          {...(started
            ? {}
            : {
                more: items.length - 1,
                onMore,
                onOpen: where && (() => go(where, item.computer, shownAskOf(item))),
              })}
          onAway={!started || itemAway ? later : undefined}
        />
        {item.kind === "confirmation" ? (
          <ConfirmationDetail
            key={item.id}
            request={item.request}
            held={unpicked}
            answer={(resolution) => answer(item, resolution)}
          />
        ) : item.kind === "approval" ? (
          <ApprovalDetail
            key={item.id}
            titledBy={titleId}
            approval={item.approval}
            conversation={conversationOf(item.owner)}
            held={unpicked}
            answer={(option, note) => approve(item, option, note)}
          />
        ) : (
          <QuestionDetail
            key={item.id}
            titledBy={titleId}
            question={item.question}
            conversation={conversationOf(item.owner)}
            held={unpicked}
            reply={(next) => reply(item, next)}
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

/** What an item asks, as its card's title. */
function ItemTitle({ item }: { item: WaitingItem }) {
  if (item.kind === "approval") return <ApprovalTitle approval={item.approval} />;
  return item.kind === "question" ? questionCardTitle(item.question).title : item.request.title;
}

/** A request main holds, in the form a conversation draws it with too. */
function ConfirmationDetail({
  request,
  held,
  answer,
}: {
  request: ConfirmationRequest;
  held: boolean;
  answer(resolution: ConfirmationResolution): Promise<RequestAnswered>;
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
    <ConfirmationForm request={request} answer={answer} armed={armed} carded openLink={openLink} />
  );
}

/** An approval an agent holds, in the words its conversation's card says it
 * (`ApprovalPending`, the one owner of them): the exact thing, its arguments
 * under Details, and the engine's own options. The card in the Conversation
 * follows its answer. */
function ApprovalDetail({
  titledBy,
  approval,
  conversation,
  held,
  answer,
}: {
  titledBy: string;
  approval: ApprovalView;
  conversation: ConversationAddress;
  held: boolean;
  answer(option: string, note?: string): Promise<boolean>;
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
        titledBy={titledBy}
      />
    </div>
  );
}

/** A question an agent asks: its fields, Decline and Send; the card in the
 * Conversation follows its reply. */
function QuestionDetail({
  titledBy,
  question,
  conversation,
  held,
  reply,
}: {
  titledBy: string;
  question: QuestionView;
  conversation: ConversationAddress;
  held: boolean;
  reply(reply: QuestionReply): Promise<boolean>;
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
      titledBy={titledBy}
    />
  );
}
