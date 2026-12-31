import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Circle,
  declineOf,
  doing,
  freshPressOnly,
  HandCardNote,
  HandCardRow,
  HandCardThing,
  noEnter,
  PermissionFacts,
  type RequestAnswered,
  RequestFacts,
  useRequestAnswer,
} from "@matter/ui/host";
import { type ReactNode, useId, useState } from "react";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  postureOf,
} from "../../sdk/confirmations.ts";
import { problemOf } from "../../sdk/errors.ts";
import { Icon } from "../../ui/icons.tsx";
import { deviceAtom } from "../shell/registry.tsx";

/**
 * A request Matter holds, on the phone's card or, the person's own, on its
 * sheet: what it states and what only the person types over the foot, whose
 * circles are its no and its yes. A third answer is a row over them.
 */
export function HandRequest({
  request,
  armed,
  on,
  heading,
  answer,
  foot,
}: {
  request: ConfirmationRequest;
  armed: boolean;
  on: ReactNode;
  /** What is asked, where the foot has no room for it. */
  heading: string | undefined;
  answer(resolution: ConfirmationResolution): Promise<RequestAnswered>;
  foot(circles: ReactNode): ReactNode;
}) {
  const its = useRequestAnswer({ request, answer, armed });
  const { sending, away, ready, careful, troubles, send } = its;
  const { permission, input, typeToConfirm, alternative } = request;
  const staysOn = useId();
  // The person's own can be let go at once.
  const mayDecline = armed || postureOf(request.caller) === "person";
  // Matter's card turning an action on takes a fresh Enter; what is dangerous, none.
  const enter = permission ? freshPressOnly : noEnter(careful);
  // Waiting its moment, ✓ isn't dim: it is once what it needs is missing.
  const lacks = armed && !ready;
  return (
    <div className="matter-conversation hand-card-ask" {...its.capture}>
      <HandCardThing>
        {on}
        {heading && <p className="hand-card-heading">{heading}</p>}
        <div className="hand-card-facts">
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
          {permission && (
            <p className="confirm-remembered">
              Keep off is remembered: agents can't ask for this again.
            </p>
          )}
        </div>
        {input && (
          <TypedValue
            input={input}
            value={its.value}
            disabled={sending}
            onProblem={(cause) => its.setProblem(problemOf(cause))}
          />
        )}
        {typeToConfirm && (
          <label className="hand-card-field">
            <span className="hand-card-label">
              Type <code>{typeToConfirm}</code> to confirm
            </span>
            <input
              className="matter-field"
              value={its.typed[0]}
              autoComplete="off"
              enterKeyHint="done"
              onChange={(event) => its.typed[1](event.target.value)}
            />
          </label>
        )}
      </HandCardThing>
      {/* Turned on, it may do what was asked too: only its answer says so. */}
      {permission && request.confirmLabel !== "Turn on" && (
        <HandCardNote>✓ {request.confirmLabel}</HandCardNote>
      )}
      {troubles.map(({ said, role }) => (
        <HandCardNote key={said} trouble={role}>
          {said}
        </HandCardNote>
      ))}
      {alternative && (
        <HandCardRow
          held={!ready}
          onKeyDown={noEnter(careful)}
          onPress={() => void send("confirmed", { alternative: true })}
        >
          {alternative.label}
        </HandCardRow>
      )}
      {foot(
        <>
          <Circle
            icon="close"
            label={declineOf(request)}
            first
            dim={sending || away}
            held={!mayDecline}
            onKeyDown={permission ? enter : undefined}
            onPress={() => void send("cancelled")}
          />
          <Circle
            {...doing(request.confirmLabel, request.danger)}
            dim={sending || away || lacks}
            held={!armed}
            onKeyDown={enter}
            onPress={() => {
              if (ready) void send("confirmed");
            }}
          />
        </>,
      )}
    </div>
  );
}

/** What only the person can type, a secret hidden, and where to find it. */
function TypedValue({
  input,
  value: [value, setValue],
  disabled,
  onProblem,
}: {
  input: NonNullable<ConfirmationRequest["input"]>;
  value: readonly [string, (value: string) => void];
  disabled: boolean;
  onProblem(cause: unknown): void;
}) {
  const [shown, setShown] = useState(false);
  const device = useAtomValue(deviceAtom);
  const masked = input.secret === true;
  const { source } = input;
  return (
    <>
      {input.placeholder && <p className="hand-card-quiet">{input.label}</p>}
      <div className="hand-card-field" data-masked={masked || undefined}>
        <input
          className="matter-field"
          aria-label={input.label}
          type={masked && !shown ? "password" : "text"}
          autoComplete={masked ? "off" : "one-time-code"}
          spellCheck={masked ? false : undefined}
          placeholder={input.placeholder ?? input.label}
          value={value}
          enterKeyHint="done"
          disabled={disabled}
          onChange={(event) => setValue(event.target.value)}
        />
        {masked && (
          <button
            type="button"
            className="hand-card-reveal"
            aria-label="Show"
            aria-pressed={shown}
            onClick={() => setShown(!shown)}
          >
            <Icon name={shown ? "hide" : "show"} />
          </button>
        )}
      </div>
      {source && (
        <a
          className="hand-card-source"
          href={source.url}
          onClick={(event) => {
            event.preventDefault();
            void Promise.resolve()
              .then(() => device?.openExternal(source.url))
              .catch(onProblem);
          }}
        >
          {source.label} <span className="hand-card-host">{new URL(source.url).host}</span>
        </a>
      )}
    </>
  );
}
