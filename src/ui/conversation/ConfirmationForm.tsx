import { type KeyboardEvent, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CONFIRMATION_NOTE_MAX,
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
  type PermissionCard,
  postureOf,
  takesNote,
} from "../../sdk/confirmations.ts";
import { type Problem, problemLine, problemOf } from "../../sdk/errors.ts";
import { useFingerAnswer } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { noEnter } from "./ApprovalOptions.tsx";
import { useComputerAway } from "./away.ts";
import { enterSends, NO_KEYS } from "./composing.ts";
import { Diff, keyed } from "./Diff.tsx";
import { ConversationHostContext, useConversationComputer } from "./host.ts";
import { lostLine, useLostAnswer } from "./lost-answers.ts";
import { useAnswerNote } from "./question-drafts.ts";
import { COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";
import { useFinger } from "./use-finger.ts";

/** How main took an answer: `ok` false when the request had already ended,
 * with why when something else stopped it. */
export type RequestAnswered = { ok: true } | { ok: false; problem?: Problem };

/**
 * A request Matter holds for the person, as the waiting card and the
 * conversation that asked both show it: what it states, what only the person
 * types, a note for the agent when one can go, and the answer, which goes to
 * main through `answer`. One answer goes at a time; one main didn't take says
 * why and leaves the request as it was. `armed` false holds the answers, as a
 * card that just appeared does. On a card of its own (`carded`), whose row
 * holds the answers too, a note is behind "…" at their end.
 */
export function ConfirmationForm({
  request,
  answer,
  armed,
  carded = false,
  openLink,
}: {
  request: ConfirmationRequest;
  answer(resolution: ConfirmationResolution): Promise<RequestAnswered>;
  armed: boolean;
  /** Opens a source's link in the person's browser, as the page in front of them opens links. */
  openLink(url: string): void | Promise<void>;
  carded?: boolean;
}) {
  const finger = useFinger();
  const touch = useFingerAnswer();
  const computer = useConversationComputer();
  const ask = { kind: "confirmation", id: request.id } as const;
  const [note, setNote, answerTaken] = useAnswerNote(computer, ask);
  const [noting, setNoting] = useState<"kept" | "asked" | false>(false);
  // One kept from before the card went, or typed on another form of it, shows
  // here too, as an answer sends it; it takes no focus by itself.
  if (note !== "" && !noting) setNoting("kept");
  const noteField = useRef<HTMLTextAreaElement>(null);
  // The field appears because the person asked for it: they type there next.
  useEffect(() => {
    if (noting === "asked") noteField.current?.focus();
  }, [noting]);
  const [inputValue, setInputValue] = useState("");
  const [shown, setShown] = useState(false);
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem | "ended" | "unreached">();
  // A second click or key can land before `sending` disables the buttons.
  const answering = useRef(false);
  const inputId = useId();
  // The pattern crosses the bridge: one that doesn't compile leaves the
  // request unapprovable, which fails closed.
  const pattern = useMemo(() => {
    if (!request.input?.pattern) return null;
    try {
      return new RegExp(request.input.pattern);
    } catch {
      return "invalid" as const;
    }
  }, [request.input?.pattern]);
  // Sent verbatim: a password may begin or end with a space.
  const inputSatisfied =
    !request.input ||
    (pattern !== "invalid" &&
      inputValue.length > 0 &&
      (pattern === null || pattern.test(inputValue)));
  // Exactly as asked: the name of what is at stake, character for character.
  const typedSatisfied = !request.typeToConfirm || typed === request.typeToConfirm;
  const ready = armed && !sending && inputSatisfied && typedSatisfied;
  // Its computer away, nothing it holds is answered, a cancel included: what
  // is typed stays, and its way out is the card's own ×.
  const away = useComputerAway();
  const send = async (decision: "confirmed" | "cancelled", alternative?: true) => {
    if (answering.current || away) return;
    answering.current = true;
    const went = touch.press();
    const kept = note.trim();
    setSending(true);
    setProblem(undefined);
    // Done only once main has taken it: the request leaves then.
    const answered = await answer({
      id: request.id,
      decision,
      ...(alternative ? { alternative } : {}),
      ...(decision === "cancelled" && kept ? { note: kept } : {}),
      ...(decision === "confirmed" && inputValue ? { inputValue } : {}),
    }).catch((): "unreached" => "unreached");
    answering.current = false;
    setSending(false);
    if (answered === "unreached") setProblem("unreached");
    else if (!answered.ok) setProblem(answered.problem ?? "ended");
    else {
      answerTaken();
      went();
    }
  };
  // An answer its computer went away with: it says so while the request
  // still waits there, and goes again only at a press.
  const lost = useLostAnswer(computer, ask);
  const lostSent =
    lost?.sent.kind === "confirmation"
      ? lost.sent.resolution.decision === "confirmed"
        ? lost.sent.resolution.alternative
          ? request.alternative?.label
          : request.confirmLabel
        : (request.declineLabel ?? (postureOf(request.caller) === "person" ? "Cancel" : "Decline"))
      : undefined;
  const said =
    lost && typeof problem === "object" && problem.code === COMPUTER_DIDNT_ANSWER
      ? undefined
      : problem;
  const declineLabel = note.trim()
    ? `${request.declineLabel ?? "Decline"} with note`
    : (request.declineLabel ?? (postureOf(request.caller) === "person" ? "Cancel" : "Decline"));
  // Enter answers only what the person meant to answer with it.
  const careful = request.danger === true || request.deliberate === true;
  const { permission } = request;
  // On Matter's card turning an action on, a focused answer takes Enter as it
  // takes Space: the card takes no focus by itself, so a key reaches an
  // answer only once the person moved to it, and only a fresh press does: a
  // key held since before it got there never answers it.
  const enterOn = permission ? freshPressOnly : noEnter(careful);
  const named = useId();
  const remembered = `${named}-remembered`;
  const staysOn = `${named}-stays-on`;
  const masked = request.input?.secret === true;
  return (
    <form
      className="matter-conversation confirm-form"
      data-turns-on={permission ? "" : undefined}
      {...touch.capture}
      onSubmit={(event) => {
        event.preventDefault();
        // Enter in its one field answers (its buttons never submit), never a
        // dangerous or deliberate one, nor under a finger (`enterSends`),
        // where the button answers.
        if (ready && !careful && enterSends(NO_KEYS, inputValue, "enter", finger))
          void send("confirmed");
      }}
    >
      <div className="confirm-rows">
        {permission ? (
          <PermissionFacts
            permission={permission}
            title={request.title}
            summary={request.summary}
            staysOn={staysOn}
          />
        ) : (
          <RequestFacts request={request} />
        )}
        {request.input && (
          <div className="confirm-note">
            <label htmlFor={inputId} className="confirm-note-label">
              {request.input.label}
            </label>
            <span className="confirm-input">
              <input
                id={inputId}
                className="confirm-note-input"
                type={masked && !shown ? "password" : "text"}
                autoComplete={masked ? "off" : "one-time-code"}
                spellCheck={masked ? false : undefined}
                placeholder={request.input.placeholder ?? ""}
                value={inputValue}
                enterKeyHint={careful || finger ? "done" : "send"}
                disabled={sending}
                onChange={(event) => setInputValue(event.target.value)}
              />
              {masked && (
                <Tooltip label="Show">
                  <button
                    type="button"
                    className="confirm-input-reveal"
                    aria-pressed={shown}
                    onClick={() => setShown(!shown)}
                  >
                    <Icon name={shown ? "hide" : "show"} />
                  </button>
                </Tooltip>
              )}
            </span>
            {request.input.source && (
              <a
                className="confirm-input-source"
                href={request.input.source.url}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.click();
                  }
                }}
                onClick={(event) => {
                  event.preventDefault();
                  const source = request.input?.source;
                  if (source)
                    void Promise.resolve()
                      .then(() => openLink(source.url))
                      .catch((error: unknown) => setProblem(problemOf(error)));
                }}
              >
                {request.input.source.label}
                <span>{new URL(request.input.source.url).host}</span>
                <Icon name="ownWindow" />
              </a>
            )}
          </div>
        )}
        {takesNote(request) &&
          (noting ? (
            <label className="confirm-note">
              <span className="confirm-note-label">Note for the agent</span>
              <textarea
                ref={noteField}
                className="confirm-note-input"
                rows={2}
                maxLength={CONFIRMATION_NOTE_MAX}
                placeholder="What to do instead"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          ) : (
            !carded && (
              <button type="button" className="confirm-add-note" onClick={() => setNoting("asked")}>
                Add a note for the agent
              </button>
            )
          ))}
        {request.typeToConfirm && (
          <label className="confirm-note">
            <span className="confirm-note-label">
              Type <code className="matter-confirm-type-code">{request.typeToConfirm}</code> to
              confirm
            </span>
            <input
              className="matter-field matter-confirm-type-input"
              value={typed}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        )}
        {sending ? <p className="confirm-note-status">Sending your answer…</p> : null}
        {lost && !sending ? (
          <p className="confirm-note-status" data-error="true" role="status">
            {lostLine(lost, lostSent)}
          </p>
        ) : null}
        {said ? (
          <p className="confirm-note-status" data-error="true" role="alert">
            {said === "ended"
              ? "This request had already ended."
              : said === "unreached"
                ? "The answer didn't reach Matter."
                : problemLine(said)}
          </p>
        ) : null}
      </div>
      <div className="confirm-answers">
        {permission && (
          <span className="confirm-answers-aside confirm-remembered" id={remembered}>
            Keep off is remembered: agents can't ask for this again.
          </span>
        )}
        <Button
          size="sm"
          onClick={() => void send("cancelled")}
          disabled={sending || away || (!armed && postureOf(request.caller) !== "person")}
          data-modal-initial-focus=""
          aria-describedby={permission ? remembered : undefined}
          onKeyDown={permission ? enterOn : undefined}
        >
          {declineLabel}
        </Button>
        {request.alternative && (
          <Button
            size="sm"
            disabled={!ready}
            onKeyDown={noEnter(careful)}
            onClick={() => void send("confirmed", true)}
          >
            {request.alternative.label}
          </Button>
        )}
        <Button
          size="sm"
          variant={request.danger ? "danger" : "primary"}
          className="matter-confirm-action"
          data-destructive={request.danger || undefined}
          disabled={!ready}
          onKeyDown={enterOn}
          aria-describedby={permission ? staysOn : undefined}
          onClick={() => void send("confirmed")}
        >
          {request.confirmLabel}
        </Button>
        {carded && !noting && takesNote(request) && (
          <Tooltip label="Add a note for the agent">
            <button
              type="button"
              className="matter-menu-button conversation-approval-more"
              onClick={() => setNoting("asked")}
            >
              <Icon name="more" />
            </button>
          </Tooltip>
        )}
      </div>
    </form>
  );
}

/** What a request states: a summary, its labelled rows, any details under
 * their heading, and the change it would make, as diffs. */
function RequestFacts({ request }: { request: ConfirmationRequest }) {
  const details = request.details?.items.length ? request.details : undefined;
  const { sourceIcon } = useContext(ConversationHostContext) ?? {};
  // Matter's word for what it reads: never a quark's.
  const reads = request.requester.id === MATTER_REQUESTER.id ? request.reads : undefined;
  return (
    <>
      {sourceIcon && reads?.length ? (
        <div className="confirm-reads" aria-hidden="true">
          {reads.map((source) => (
            <span key={source}>{sourceIcon(source)}</span>
          ))}
        </div>
      ) : null}
      {/* A quark's first notification, which it asks to be let show. */}
      {request.notification ? (
        <p className="confirm-rows-summary confirm-sample">
          <strong>{request.notification.title}</strong> {request.notification.body}
        </p>
      ) : null}
      {request.summary ? <p className="confirm-rows-summary">{request.summary}</p> : null}
      <dl className="confirm-facts">
        {request.rows.map(({ label, value, warn }) => (
          <div className="confirm-row" key={label} data-warn={warn || undefined}>
            <dt className="confirm-row-label">{label}</dt>
            <Tooltip label={value}>
              <dd className="confirm-row-value">{value}</dd>
            </Tooltip>
          </div>
        ))}
      </dl>
      {details ? (
        <section className="confirm-details">
          {details.label ? <span className="confirm-details-label">{details.label}</span> : null}
          <div className="confirm-details-list">
            {keyed(details.items, (item) => item.title ?? item.body).map(({ key, item }) => (
              <article className="confirm-details-item" key={key}>
                {item.title ? <h4 className="confirm-details-title">{item.title}</h4> : null}
                {item.code ? (
                  <pre className="confirm-details-code">{item.body}</pre>
                ) : (
                  <p className="confirm-details-body">{item.body}</p>
                )}
              </article>
            ))}
          </div>
        </section>
      ) : null}
      {request.diffs?.length ? (
        <section className="confirm-diffs">
          {keyed(request.diffs, (diff) => diff.path).map(({ key, item }) => (
            <Diff key={key} diff={item} />
          ))}
        </section>
      ) : null}
    </>
  );
}

/** Matter's card turning an allowed action on, as the person reads it: the
 * call in one line (its tool's title, then what it is given, by key), what of
 * it the card doesn't list, a path it is given whole under it, its values
 * under Details, closed, then every tool the switch covers, from the installed
 * manifest, marked where the quark asks the person itself. Its title is said
 * once it shows, for whoever hears the page. */
function PermissionFacts({
  permission,
  title,
  summary,
  staysOn,
}: {
  permission: PermissionCard;
  title: string;
  summary: string | undefined;
  staysOn: string;
}) {
  const [open, setOpen] = useState(false);
  const [heard, setHeard] = useState("");
  // Said once it is in the page: a live region speaks what changes in it.
  useEffect(() => setHeard(title), [title]);
  const { call, covers, quark, asks } = permission;
  const shown = call.fields.filter((field) => !field.masked && field.value.trim());
  // Where a file goes is never cut: it has a line of its own.
  const paths = shown.filter((field) => field.path);
  const values = shown
    .filter((field) => !field.path)
    .slice(0, 3)
    .map((field) => `${field.name ? `${field.name}: ` : ""}${firstLine(field.value)}`);
  const line = [call.title, ...values].join(" · ");
  const heading = useId();
  return (
    <>
      <p className="matter-sr-only" aria-live="polite">
        {heard}
      </p>
      <p className="confirm-call">
        <Tooltip label={line}>
          <span className="confirm-call-line">{line}</span>
        </Tooltip>
        {call.fields.length ? (
          <button
            type="button"
            className="confirm-details-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            Details <Icon name={open ? "chevronDown" : "chevronRight"} />
          </button>
        ) : null}
      </p>
      {summary ? <p className="confirm-asks-first">{summary}</p> : null}
      {keyed(paths, (field) => field.name).map(({ key, item }) => (
        <p className="confirm-call-path" key={key}>
          <span className="confirm-call-path-name">{item.name}:</span> {item.value}
        </p>
      ))}
      {asks ? <p className="confirm-asks-first">{quark} still asks you first.</p> : null}
      {call.fields.length ? (
        open ? (
          <dl className="confirm-fields">
            {keyed(call.fields, (field) => field.name).map(
              ({ key, item: { name, value, masked } }) => (
                <div className="confirm-field" key={key}>
                  <dt className="confirm-field-name">{name || "Input"}</dt>
                  <dd className="confirm-field-value" data-masked={masked || undefined}>
                    {value}
                  </dd>
                </div>
              ),
            )}
          </dl>
        ) : null
      ) : null}
      <section className="confirm-stays-on" aria-labelledby={heading}>
        <h4 className="matter-sr-only" id={heading}>
          What stays on
        </h4>
        <p className="confirm-stays-on-lead" id={staysOn}>
          Until you turn it off in Settings, agents can use these without asking:
        </p>
        <ul className="confirm-stays-on-list">
          {keyed(covers, (tool) => tool.title).map(({ key, item }) => (
            <li className="confirm-stays-on-tool" key={key}>
              <span className="confirm-stays-on-title">{item.title}</span>
              {item.asks ? <span className="confirm-stays-on-asks">asks first</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** Keeps a held Enter or Space, repeating, from pressing what it lands on. */
const freshPressOnly = (event: KeyboardEvent) => {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
};

/** A value's first line, as the call's one line shows it. */
const firstLine = (value: string) => value.split("\n", 1)[0] ?? "";
