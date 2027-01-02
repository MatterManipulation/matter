import { TextField } from "@matter/ui";
import {
  Circle,
  fitsFoot,
  HandCardNote,
  HandCardThing,
  ownOf,
  type QuestionReply,
  Typed,
  useArmed,
  useComputerAway,
  useQuestionAnswer,
} from "@matter/ui/host";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import type { QuestionView } from "../../agent/view.ts";
import { picksOf, type QuestionField, questionTitle } from "../../sdk/agent-questions.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { Icon } from "../../ui/icons.tsx";

/** One step back inside a card, before Back puts it away; none at its start. */
export type StepBack = RefObject<(() => void) | null>;

const YES_NO = [
  { value: "yes", title: "Yes" },
  { value: "no", title: "No" },
];

/** The words of a question's card: what its foot says, and what stands over
 * its field. One short question is said in the foot alone. */
function wordsOf({ message, fields }: QuestionView, at: number) {
  const field = fields[at];
  const several = fields.length > 1;
  const asked = questionTitle({ ...(message ? { message } : {}), fields });
  const inFoot = !several && fitsFoot(asked);
  const heading = several
    ? message
      ? field?.title
      : (field?.description ?? field?.title)
    : inFoot
      ? undefined
      : asked;
  return {
    says: several ? `Question ${at + 1} of ${fields.length}` : inFoot ? asked : "Asks a question",
    // A form's own words, over each of its fields.
    form: several ? message : undefined,
    heading,
    // A form's field is named by its title, and may say more under it.
    label: !several && message ? field?.title : undefined,
    more: message ? field?.description : undefined,
  };
}

/**
 * A question an agent asks, on the phone's card: its choices as plain rows,
 * one question at a time. A press on the one choice there is to make is the
 * answer, or goes on to the next question; ✓ does where several may be picked,
 * for a yes or no beside other questions, for words, and past one that may stay
 * empty. Back goes to the question before (`stepBack`), what was chosen staying.
 */
export function HandQuestion({
  question,
  conversation,
  armed,
  on,
  reply,
  stepBack,
  foot,
}: {
  question: QuestionView;
  conversation: ConversationAddress;
  armed: boolean;
  on: ReactNode;
  reply(reply: QuestionReply): Promise<boolean>;
  stepBack: StepBack;
  foot(says: string, circles: ReactNode): ReactNode;
}) {
  const { fields } = question;
  const [at, setAt] = useState(0);
  // Each question waits its moment too: ✓ is where the last one's was.
  const settled = useArmed(true, String(at));
  const its = useQuestionAnswer({ question, conversation, reply, armed: armed && settled });
  const { draft, held, sending, send, answer, unfit, ready, trouble } = its;
  const away = useComputerAway();
  const field = fields[at];
  const last = at >= fields.length - 1;
  const heading = useId();
  /** The field whose own words the person asked to type. */
  const [owning, setOwning] = useState<string>();
  /** The choice pressed, until its beat has passed. */
  const [pressed, setPressed] = useState<string>();
  const go = (to: number) => {
    setPressed(undefined);
    setAt(to);
  };
  useEffect(() => {
    if (at === 0) return;
    stepBack.current = () => {
      setPressed(undefined);
      setAt(at - 1);
    };
    return () => {
      stepBack.current = null;
    };
  }, [at, stepBack]);
  const words = wordsOf(question, at);
  const value = field && draft[field.key];
  const own = field && ownOf(field, value);
  const typesOwn = field !== undefined && (owning === field.key || Boolean(own));
  /** Pressing a row is the whole answer to this question. */
  const byPress = field?.kind === "choice" || (field?.kind === "boolean" && fields.length === 1);
  const answered = field !== undefined && Object.hasOwn(answer, field.key);
  const empty = field !== undefined && !answered && !unfit.has(field.key);
  // One left empty can go on, but an answer says something somewhere.
  const goesOn = field === undefined ? ready : !unfit.has(field.key) && (!last || ready);
  const shows = !byPress || typesOwn || (empty && goesOn) || (answered && field.kind === "choice");
  const next = () => {
    if (held || !goesOn) return;
    if (last) return void send({ action: "accept", content: answer });
    go(at + 1);
  };
  const press = (row: string) => {
    if (held || !field) return;
    if (field.kind === "choices") return its.change(field.key, its.toggled(field, row));
    if (field.kind === "boolean" && !byPress) return its.change(field.key, row === "yes");
    const chosen = field.kind === "boolean" ? row === "yes" : row;
    // It shows picked a beat, then goes.
    setOwning(undefined);
    setPressed(row);
    its.change(field.key, chosen);
    its.afterBeat(() =>
      last
        ? void send({ action: "accept", content: { ...answer, [field.key]: chosen } })
        : go(at + 1),
    );
  };
  return (
    <div className="matter-conversation hand-card-ask" {...its.capture}>
      <HandCardThing key={at}>
        {on}
        {words.form && <p className="hand-card-quiet">{words.form}</p>}
        {words.heading && (
          <p id={heading} className="hand-card-heading">
            {words.heading}
          </p>
        )}
        {words.label && <p className="hand-card-quiet">{words.label}</p>}
        {words.more && <p className="hand-card-quiet">{words.more}</p>}
        {empty && goesOn && <p className="hand-card-quiet">You can leave this empty.</p>}
        {field &&
          (field.kind === "text" || field.kind === "number" ? (
            <div className="hand-card-field">
              <Typed
                field={field}
                value={value}
                invalid={its.touched.has(field.key) && unfit.has(field.key)}
                disabled={sending !== undefined}
                describedBy={words.heading ? heading : undefined}
                onChange={(typed) => its.change(field.key, typed)}
              />
            </div>
          ) : (
            <fieldset className="hand-card-choices" aria-label={words.heading ?? words.says}>
              {(field.kind === "boolean" ? YES_NO : field.options).map((option) => (
                <Choice
                  key={option.value}
                  option={option}
                  many={field.kind === "choices"}
                  picked={
                    field.kind === "boolean"
                      ? byPress
                        ? pressed === option.value
                        : (value === true) === (option.value === "yes")
                      : picksOf(value).includes(option.value)
                  }
                  held={held}
                  onPress={() => press(option.value)}
                />
              ))}
              {own !== undefined &&
                (typesOwn ? (
                  <OwnWords
                    field={field}
                    words={own}
                    asked={owning === field.key}
                    disabled={sending !== undefined}
                    onFocus={() => setOwning(field.key)}
                    onChange={(typed) => its.writeOwn(field, typed)}
                  />
                ) : (
                  <button
                    type="button"
                    className="hand-card-choice"
                    data-own=""
                    onClick={() => setOwning(field.key)}
                  >
                    Something else…
                  </button>
                ))}
            </fieldset>
          ))}
      </HandCardThing>
      {trouble && <HandCardNote trouble={trouble.role}>{trouble.said}</HandCardNote>}
      {foot(
        words.says,
        <>
          <Circle
            icon="close"
            label="Decline"
            dim={sending !== undefined || away}
            held={held}
            onPress={() => void send({ action: "decline" })}
          />
          {shows && (
            <Circle
              icon="check"
              tone="yes"
              label={last ? "Send" : "Next"}
              dim={sending !== undefined || away || !goesOn}
              held={held}
              onPress={next}
            />
          )}
        </>,
      )}
    </div>
  );
}

/** One choice, a plain row: a box where several may be picked. */
function Choice({
  option,
  many,
  picked,
  held,
  onPress,
}: {
  option: { value: string; title: string; description?: string };
  many: boolean;
  picked: boolean;
  held: boolean;
  onPress(): void;
}) {
  return (
    <button
      type="button"
      className="hand-card-choice"
      aria-pressed={picked}
      aria-disabled={held || undefined}
      onClick={onPress}
    >
      {many && (
        <span className="hand-card-box" aria-hidden="true">
          {picked && <Icon name="check" />}
        </span>
      )}
      <span className="hand-card-choice-words">
        {option.title}
        {option.description && option.description !== option.title && (
          <small>{option.description}</small>
        )}
      </span>
      {!many && picked && <Icon name="check" className="hand-card-picked" />}
    </button>
  );
}

/** "Something else…", opened in its row: the person's own words. */
function OwnWords({
  field,
  words,
  asked,
  disabled,
  onFocus,
  onChange,
}: {
  field: QuestionField;
  words: string;
  /** The person opened it: they type there next. Words kept from before take no focus. */
  asked: boolean;
  disabled: boolean;
  /** Typed in, it stays their field though they empty it. */
  onFocus(): void;
  onChange(words: string): void;
}) {
  const typed = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (asked) typed.current?.focus();
  }, [asked]);
  return (
    <div className="hand-card-field">
      <TextField
        ref={typed}
        type={field.secret ? "password" : "text"}
        value={words}
        disabled={disabled}
        enterKeyHint="done"
        placeholder="In your own words"
        aria-label={`Your own answer: ${field.title}`}
        onFocus={onFocus}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
