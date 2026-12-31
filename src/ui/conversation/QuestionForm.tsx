// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  answerFrom,
  ownWords,
  picksOf,
  type QuestionAnswer,
  type QuestionDraft,
  type QuestionField,
  questionTitle,
} from "../../sdk/agent-questions.ts";
import { unfitFields } from "../../sdk/agent-questions-schema.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { escapeTaken } from "../escape-stack.ts";
import { useFingerAnswer } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import type { AnswerBox } from "./answer-box.ts";
import { enterSends, NO_KEYS } from "./composing.ts";
import { useConversationComputer } from "./host.ts";
import { answerWords, lostLine, useLostAnswer } from "./lost-answers.ts";
import { Menu, OwnWordsField, ROW, type Row, Rows, stepRows, Typed } from "./QuestionFields.tsx";
import { questionCardTitle } from "./question-card-title.ts";
import { dropQuestionDraft, useQuestionDraft } from "./question-drafts.ts";
import type { ConversationQuestion as QuestionView } from "./types.ts";
import { useFinger } from "./use-finger.ts";

export { ROW };

export type QuestionReply = { action: "accept"; content: QuestionAnswer } | { action: "decline" };

type Choice = Extract<QuestionField, { kind: "choice" | "choices" }>;
type Value = QuestionDraft[string];

/** A single choice lists its options up to this many, and is a menu past it. */
const LISTED_OPTIONS = 6;

/** The beat between a press and its answer going, so the pick is seen. */
export const PRESS_BEAT_MS = 200;

const YES_NO: readonly Row[] = [
  { value: "yes", title: "Yes" },
  { value: "no", title: "No" },
];

/** Where a field's rows are, so a number pressed there picks in that field. */
const FIELD = "data-question-field";

const listed = (field: QuestionField): field is Choice =>
  field.kind === "choices" || (field.kind === "choice" && field.options.length <= LISTED_OPTIONS);

/** Whether pressing an option is the whole answer: the question asks one
 * thing, a single choice it lists, with none chosen for the person already. */
const sendsOnPress = (fields: readonly QuestionField[]): boolean => {
  const [only, ...more] = fields;
  return more.length === 0 && only?.kind === "choice" && listed(only) && only.default === undefined;
};

/** What a field says as its name and as its question: its header over its
 * words, or its words alone; a form's field is named by its title. */
function wordsOf(field: QuestionField, form: boolean) {
  const named = field.description !== undefined || form;
  return {
    name: named ? field.title : undefined,
    asked: field.description ?? (form ? undefined : field.title),
  };
}

/** The person's own words where the field takes them, typed or not. */
const ownOf = (field: QuestionField, value: Value | undefined): string | undefined =>
  "own" in field && field.own ? (ownWords(value) ?? "") : undefined;

/** One reply at a time, held while the card arms (`armed`): what is on its
 * way to the agent, and whether the last one didn't reach it. */
function useReplies(reply: (reply: QuestionReply) => Promise<boolean>, armed: boolean) {
  const [sending, setSending] = useState<QuestionReply>();
  const [failed, setFailed] = useState(false);
  // A second press can land before `sending` holds the card.
  const replying = useRef(false);
  const touch = useFingerAnswer();
  const send = async (next: QuestionReply) => {
    if (replying.current || !armed) return;
    replying.current = true;
    const went = touch.press();
    setSending(next);
    setFailed(false);
    // One that went with its computer's socket says so, kept above the card (`sendAnswer`).
    if (await reply(next).catch(() => false)) return went();
    replying.current = false;
    setSending(undefined);
    setFailed(true);
  };
  return { sending, failed, send, capture: touch.capture };
}

/**
 * A question an agent asks, wherever it shows:
 * over a conversation's message box, in the waiting card, and settled, held
 * with what the person had. A head with the question's short name, a fold
 * and × to decline; each field's question; its options as rows with a key
 * each, or its own field. Where pressing an option is the whole answer
 * (`sendsOnPress`), a press or its number sends it after a beat; otherwise
 * Send goes once the answer fits (`answerSchema`, which the agent process
 * checks again) and answers at least one field. The person's own words to a
 * card of one question go in the message box where one is lent (`box`), in
 * a field of the card's own otherwise. One reply goes at a time and comes
 * back, saying so, when it didn't reach the agent. `armed` false holds what
 * sends, as a card that just appeared does. On a card with a title of its own
 * (`titledBy`) it has no head: Decline stands beside Send, and what the title
 * says whole isn't said again.
 */
export function QuestionForm({
  question,
  reply,
  armed = true,
  titledBy,
  whose,
  count = 1,
  settled = false,
  box,
  takesFocus = false,
  conversation,
}: {
  question: QuestionView;
  /** The conversation whose agent asks it, on the computer it is drawn for:
   * an answer lost on the way there says so (`sendAnswer`), and the question
   * drawn again has what the person had chosen or typed (`useQuestionDraft`). */
  conversation?: ConversationAddress | undefined;
  reply(reply: QuestionReply): Promise<boolean>;
  armed?: boolean;
  /** The ID of the card's title (`questionCardTitle`), where it has one. */
  titledBy?: string;
  /** Who asks, where it isn't the conversation's own agent: a subagent. */
  whose?: string | undefined;
  /** How many wait, this one first. */
  count?: number;
  /** Answered elsewhere: it shows what the person had, with nothing to send. */
  settled?: boolean;
  box?: AnswerBox | undefined;
  /** As it arrives, the person's keys come to it, unless they were writing:
   * a message in the box, or anything outside its conversation. */
  takesFocus?: boolean;
}) {
  const { fields } = question;
  const form = useRef<HTMLFormElement>(null);
  const finger = useFinger();
  const computer = useConversationComputer();
  const ask = conversation && ({ owner: conversation, kind: "question", id: question.id } as const);
  const [draft, setDraft] = useQuestionDraft(computer, ask, fields);
  const [folded, setFolded] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const { sending, failed, send, capture } = useReplies(async (next) => {
    const taken = await reply(next);
    if (taken && ask) dropQuestionDraft(computer, ask);
    return taken;
  }, armed);
  const lost = useLostAnswer(computer, ask);
  const lostSent =
    lost?.sent.kind === "question"
      ? lost.sent.reply.action === "accept"
        ? answerWords(lost.sent.reply.content, fields) || undefined
        : "no answer"
      : undefined;
  const beat = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(beat.current), []);
  const answer = answerFrom(fields, draft);
  const unfit = unfitFields(fields, answer);
  // An answer that fits, to at least one field where the card has any: an
  // engine may require none of what it asks, and an empty reply says nothing.
  const ready = unfit.size === 0 && (fields.length === 0 || Object.keys(answer).length > 0);
  const pressSends = sendsOnPress(fields);
  const held = sending !== undefined || !armed || settled;
  const isForm = question.message !== undefined;
  const single = fields.length === 1 ? fields[0] : undefined;
  // A lone question with no short name says its words in the head's row,
  // beside who asks and ×, rather than under a row with nothing to say.
  const lifted =
    single && !wordsOf(single, isForm).name ? wordsOf(single, isForm).asked : undefined;
  const liftedId = useId();
  /** The card's title already says it: the form's message, or a lone field's words. */
  const titled = titledBy !== undefined && questionCardTitle(question).whole;
  const saidIn = titledBy === undefined ? lifted !== undefined && liftedId : titled && titledBy;
  // The box takes the own words of a card that asks one thing, never a
  // secret's: the box shows what is typed.
  const ownSingle = single ? ownOf(single, draft[single.key]) : undefined;
  const boxed = single?.secret ? undefined : ownSingle;
  const lent = box !== undefined && boxed !== undefined;
  const answering = lent && box.answers;

  // A press waiting its beat goes only with the answer as it was pressed:
  // any change, or the card held or settled, lets it go.
  useEffect(() => {
    if (held) clearTimeout(beat.current);
  }, [held]);
  const change = (key: string, value: Value) => {
    clearTimeout(beat.current);
    setDraft(key, value);
    setTouched((current) => new Set(current).add(key));
  };
  const submit = () => {
    if (held) return;
    if (ready) return void send({ action: "accept", content: answer });
    setTouched(new Set(unfit));
  };
  const press = (field: QuestionField, index: number) => {
    if (held) return;
    if (field.kind === "boolean") return change(field.key, index === 0);
    if (!listed(field)) return;
    const option = field.options[index];
    if (!option) return;
    const picked = picksOf(draft[field.key]);
    if (field.kind === "choices") {
      const next = picked.includes(option.value)
        ? picked.filter((each) => each !== option.value)
        : [...picked, option.value];
      return change(
        field.key,
        field.own ? { picked: next, own: ownWords(draft[field.key]) ?? "" } : next,
      );
    }
    if (!pressSends) return change(field.key, picked.includes(option.value) ? "" : option.value);
    // A press is the answer: it shows picked a beat, then goes.
    change(field.key, option.value);
    beat.current = setTimeout(
      () => void send({ action: "accept", content: { [field.key]: option.value } }),
      PRESS_BEAT_MS,
    );
  };
  const writeOwn = (field: QuestionField, text: string) => {
    if (field.kind === "choices")
      change(field.key, { picked: picksOf(draft[field.key]), own: text });
    else change(field.key, text === "" ? "" : { own: text });
  };

  // The box takes this question's own words while its own message is empty.
  const offer = box?.offer;
  const writeLatest = useEffectEvent((text: string) => {
    if (single) writeOwn(single, text);
  });
  const submitLatest = useEffectEvent(submit);
  useLayoutEffect(() => {
    if (!offer || boxed === undefined || settled) return;
    offer({ words: boxed, write: (text) => writeLatest(text), send: () => submitLatest() });
    return () => offer(undefined);
  }, [offer, boxed, settled]);

  // Arrived with the box empty, or nothing else holding the keys: they come here.
  const arrival = useRef(takesFocus && box?.answers !== false);
  useLayoutEffect(() => {
    if (!arrival.current) return;
    arrival.current = false;
    const active = document.activeElement;
    const here = form.current?.closest(".conversation, .conversation-subagent-view");
    if (active && active !== document.body && !here?.contains(active)) return;
    form.current?.querySelector<HTMLElement>(`${ROW}, input, textarea`)?.focus();
  }, []);

  const keys = (event: KeyboardEvent<HTMLFormElement>) => {
    // An Enter or Escape that ends a composition is the input method's.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable]:not([contenteditable='false'])")) {
      // Return in a typed answer sends the form only where Enter sends (`enterSends`):
      // under a finger the thumb's Return sends nothing, and Send does.
      if (event.key === "Enter" && !enterSends(NO_KEYS, "", "enter", finger))
        event.preventDefault();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Folded, the card still declines; only its rows are out of reach.
    if (event.key === "Escape") {
      if (escapeTaken(target) || held) return;
      event.preventDefault();
      return void send({ action: "decline" });
    }
    if (folded || settled) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && form.current) {
      if (stepRows(form.current, target, event.key === "ArrowDown" ? 1 : -1))
        event.preventDefault();
      return;
    }
    // A number picks in the question whose rows hold the focus.
    const at = target.closest(`[${FIELD}]`)?.getAttribute(FIELD);
    const field = fields.find((each) => each.key === at);
    if (/^[1-9]$/.test(event.key) && field && (listed(field) || field.kind === "boolean")) {
      event.preventDefault();
      return press(field, Number(event.key) - 1);
    }
    // A letter is the start of their own words: it goes to the box.
    if (answering && event.key.length === 1 && event.key.trim() !== "") box?.focus();
  };

  // A press answers a lone single choice, unless its own words are typed in
  // the card; anything else is sent with Send.
  const typedHere = ownSingle !== undefined && !lent && ownSingle.trim() !== "";
  const sends = !pressSends || typedHere;
  const footed = !settled && (sends || titledBy !== undefined);
  return (
    <form
      ref={form}
      className="matter-conversation question-form"
      data-folded={folded || undefined}
      {...capture}
      onKeyDown={keys}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {titledBy === undefined && (
        <Head
          name={single ? wordsOf(single, isForm).name : undefined}
          asked={questionTitle(question)}
          lifted={lifted === undefined ? undefined : { words: lifted, id: liftedId }}
          folded={folded}
          settled={settled}
          held={held}
          whose={whose}
          count={count}
          onFold={() => setFolded(!folded)}
          onDecline={() => void send({ action: "decline" })}
        />
      )}
      {!folded && (
        <div className="question-body">
          {question.message && !titled && <p className="question-message">{question.message}</p>}
          {fields.map((field) => (
            <Field
              key={field.key}
              field={field}
              isForm={isForm}
              named={field !== single || (titledBy !== undefined && isForm)}
              askedIn={field === single && !(titled && isForm) && saidIn ? saidIn : undefined}
              value={draft[field.key]}
              invalid={touched.has(field.key) && unfit.has(field.key)}
              held={held}
              sending={sending}
              settled={settled}
              own={lent ? undefined : ownOf(field, draft[field.key])}
              onPress={(index) => press(field, index)}
              onChange={(value) => change(field.key, value)}
              onOwn={(text) => writeOwn(field, text)}
            />
          ))}
        </div>
      )}
      {/* Outside the questions, which scroll where the card has no room. */}
      {!folded && footed && (
        <div className="question-actions">
          {titledBy !== undefined && (
            <Button size="sm" disabled={held} onClick={() => void send({ action: "decline" })}>
              Decline
            </Button>
          )}
          {sends && (
            <Button
              size="sm"
              type="submit"
              variant="primary"
              busy={sending?.action === "accept"}
              disabled={sending === undefined && (held || !ready)}
            >
              {sending?.action === "accept" ? "Sending…" : "Send"}
            </Button>
          )}
        </div>
      )}
      {lost && sending === undefined ? (
        <p className="confirm-note-status" data-error="true" role="status">
          {lostLine(lost, lostSent)}
        </p>
      ) : (
        failed && (
          <p className="confirm-note-status" data-error="true" role="alert">
            The answer didn't reach the agent.
          </p>
        )
      )}
    </form>
  );
}

/** The panel's head, one row: the question's short name
 * (folded, its words beside it), or a lone question's own words where it has
 * no name (`lifted`); a fold; who asks and how many wait; and × to decline. */
function Head({
  name,
  asked,
  lifted,
  folded,
  settled,
  held,
  whose,
  count,
  onFold,
  onDecline,
}: {
  name: string | undefined;
  asked: string;
  lifted: { words: string; id: string } | undefined;
  folded: boolean;
  settled: boolean;
  held: boolean;
  whose: string | undefined;
  count: number;
  onFold(): void;
  onDecline(): void;
}) {
  const open = lifted !== undefined && !folded;
  return (
    <div className="question-head" data-lifted={open || undefined}>
      {open && (
        <p id={lifted.id} className="question-ask question-lifted">
          {lifted.words}
        </p>
      )}
      <button
        type="button"
        className="question-fold"
        data-alone={open || undefined}
        aria-expanded={!folded}
        title={folded ? "Show the question" : "Hide the question"}
        onClick={onFold}
      >
        {name && <span className="question-name">{name}</span>}
        {folded && <span className="question-folded">{asked.split("\n")[0]}</span>}
        <Icon name={folded ? "chevronUp" : "chevronDown"} className="question-fold-mark" />
      </button>
      {whose && (
        <span className="question-whose" title={whose}>
          {whose}
        </span>
      )}
      {count > 1 && <span className="question-count">1 of {count}</span>}
      {!settled && (
        <Tooltip label="Decline">
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="close" />}
            disabled={held}
            onClick={onDecline}
          />
        </Tooltip>
      )}
    </div>
  );
}

/** One field of the card: its name where the head doesn't carry it, its
 * question, and what it asks with: rows where it lists its options or is a
 * yes or no, a menu past six options, or a field to type in; and a field
 * for the person's own words where no message box takes them. */
function Field({
  field,
  isForm,
  named,
  askedIn,
  value,
  invalid,
  held,
  sending,
  settled,
  own,
  onPress,
  onChange,
  onOwn,
}: {
  field: QuestionField;
  isForm: boolean;
  /** Whether its name is its own to show: the head carries a lone field's. */
  named: boolean;
  /** Where the head says its question, which it then doesn't say again. */
  askedIn: string | undefined;
  value: Value | undefined;
  invalid: boolean;
  held: boolean;
  sending: QuestionReply | undefined;
  settled: boolean;
  own: string | undefined;
  onPress(index: number): void;
  onChange(value: Value): void;
  onOwn(text: string): void;
}) {
  const words = wordsOf(field, isForm);
  const nameId = useId();
  const askedId = useId();
  const name = words.name;
  const labelledBy = name ? nameId : (askedIn ?? (words.asked ? askedId : undefined));
  const describedBy = name && words.asked ? (askedIn ?? askedId) : undefined;
  const sent = sending?.action === "accept" ? picksOf(sending.content[field.key])[0] : undefined;
  const shared = { held, sent, settled, labelledBy, describedBy, onPress };
  const control =
    field.kind === "boolean" ? (
      <Rows {...shared} rows={YES_NO} many={false} picked={value === true ? ["yes"] : ["no"]} />
    ) : field.kind === "choice" && !listed(field) ? (
      <Menu
        field={field}
        value={value}
        disabled={held}
        describedBy={describedBy}
        onChange={onChange}
      />
    ) : field.kind === "choice" || field.kind === "choices" ? (
      <Rows
        {...shared}
        rows={field.options}
        many={field.kind === "choices"}
        picked={picksOf(value)}
      />
    ) : (
      <Typed
        field={field}
        value={value}
        invalid={invalid}
        disabled={held}
        describedBy={describedBy}
        onChange={onChange}
      />
    );
  return (
    <div className="question-field" {...{ [FIELD]: field.key }} data-invalid={invalid || undefined}>
      {/* A lone field's name is the head's; it still names the rows, unseen here. */}
      {name && (
        <span id={nameId} className="question-label" hidden={!named}>
          {name}
        </span>
      )}
      {words.asked && !askedIn && (
        <p id={askedId} className="question-ask">
          {words.asked}
        </p>
      )}
      {control}
      {own !== undefined && (
        <OwnWordsField
          field={field}
          words={own}
          disabled={sending !== undefined || settled}
          onChange={onOwn}
        />
      )}
    </div>
  );
}
