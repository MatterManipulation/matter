// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerModelEffort.tsx
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentChoice } from "../../sdk/agent-state.ts";
import { type Problem, problemLine, problemOf } from "../../sdk/errors.ts";
import { Icon } from "../icons.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { ConversationStarted } from "./host.ts";
import { Chevron } from "./marks.tsx";
import type { ConversationOption } from "./types.ts";

/** An option that is only on or off shows as a switch, named for what it turns on. */
export function isToggle(option: Pick<ConversationOption, "values">): boolean {
  const values = option.values.map((value) => value.value).sort();
  return values.length === 2 && values[0] === "off" && values[1] === "on";
}

/** What a control's change says: its name, the value it changes to, and how
 * that change stands. */
export interface Said {
  label: string;
  value: string;
  choice: AgentChoice;
}

/** The line under the message box where the box's controls say what their
 * changes are doing or why one was refused, apart from the controls: each
 * tells it, by its label, what it has to say now (`say`, none for nothing),
 * until it goes (`forget`). Elsewhere a control says it beside itself. */
export const FeedbackLine = createContext<{
  say(label: string, said: Said | undefined): void;
  forget(label: string): void;
} | null>(null);

const sameSaid = (a: Said | undefined, b: Said | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

/** The box's line as its controls tell it, in the order they first did,
 * which is the order they sit in. */
export function useFeedbackLine() {
  const [told, setTold] = useState<ReadonlyMap<string, Said | undefined>>(new Map());
  const say = useCallback(
    (label: string, said: Said | undefined) =>
      setTold((before) =>
        before.has(label) && sameSaid(before.get(label), said)
          ? before
          : new Map(before).set(label, said),
      ),
    [],
  );
  const forget = useCallback(
    (label: string) =>
      setTold((before) => {
        if (!before.has(label)) return before;
        const after = new Map(before);
        after.delete(label);
        return after;
      }),
    [],
  );
  const said = [...told.values()].filter((each) => each !== undefined);
  return { said, say, forget };
}

/** A choice that waits for the running turn's end, as the box says it,
 * and a helper's row the mode its next turn takes. */
export const fromItsNextTurn = (value: string) => `${value} from its next turn`;

/** How the changes stand, each kind said once for all the values it holds
 * ("Haiku 5.5 · Low when the agent starts"), named for the controls it is
 * about; a refusal in its own words. */
function feedbackLines(
  said: readonly Said[],
): { key: string; text: string; about: string; refused?: true }[] {
  const kind = (key: string, holds: (choice: AgentChoice) => boolean, words: string) => {
    const these = said.filter(({ choice }) => holds(choice));
    if (these.length === 0) return [];
    const about = these.length === 1 ? `${these[0]?.label} change` : "Changes";
    return [{ key, text: words.replace("%", these.map((each) => each.value).join(" · ")), about }];
  };
  return [
    ...said.flatMap(({ label, choice }) =>
      choice.state === "failed"
        ? [
            {
              key: `refused ${label}`,
              text: problemLine(choice.problem),
              about: `${label} choice`,
              refused: true as const,
            },
          ]
        : [],
    ),
    ...kind("applying", (choice) => choice.state === "applying", "%: applying…"),
    ...kind(
      "turn",
      (choice) => choice.state === "pending" && choice.when === "turn",
      fromItsNextTurn("%"),
    ),
    ...kind(
      "connection",
      (choice) => choice.state === "pending" && choice.when === "connection",
      "% when the agent starts",
    ),
  ];
}

/** The box's line drawn: a status for each kind of change, an alert for each refusal. */
export function FeedbackLineView({ said }: { said: readonly Said[] }) {
  return feedbackLines(said).map(({ key, text, about, refused }) =>
    refused ? (
      <span key={key} className="conversation-choice-problem" role="alert" aria-label={about}>
        {text}
      </span>
    ) : (
      <span key={key} className="conversation-choice-status" role="status" aria-label={about}>
        {text}
      </span>
    ),
  );
}

type LocalChoice = {
  value: string;
  before: { value: string; choice: AgentChoice | undefined };
} & ({ state: "sending" | "sent" } | { state: "failed"; problem: Problem });

/** IPC can acknowledge receipt before agent news arrives; keep the pick until that news.
 * A `run` that answers `false` says the pick won't come as news (a later
 * one replaced it): it is let go of, and what is shown is the agent's. */
export function useChoice(
  value: string,
  choice: AgentChoice | undefined,
  run: (value: string) => unknown,
) {
  const [local, setLocal] = useState<LocalChoice>();
  const changing = useRef(false);
  const acknowledged =
    local &&
    (choice !== local.before.choice || value !== local.before.value) &&
    (choice?.value === local.value || (!choice && value === local.value));
  useEffect(() => {
    if (acknowledged) setLocal(undefined);
  }, [acknowledged]);
  const selected = acknowledged ? undefined : local;
  const shown: AgentChoice | undefined = !selected
    ? choice
    : selected.state === "failed"
      ? { state: "failed", value: selected.value, problem: selected.problem }
      : { state: "applying", value: selected.value };
  return {
    choice: shown,
    sending: selected?.state === "sending",
    pick: async (next: string) => {
      if (changing.current) return;
      changing.current = true;
      const request: LocalChoice = { value: next, before: { value, choice }, state: "sending" };
      setLocal(request);
      try {
        const kept = await run(next);
        setLocal((current) =>
          current !== request
            ? current
            : kept === false || (next === value && !choice)
              ? undefined
              : { ...request, state: "sent" },
        );
      } catch (error) {
        setLocal((current) =>
          current === request
            ? { ...request, state: "failed", problem: problemOf(error) }
            : current,
        );
      } finally {
        changing.current = false;
      }
    },
  };
}

export function Choice({
  label,
  value,
  values,
  choice: remoteChoice,
  disabled,
  needed = false,
  icon,
  action,
  into,
  onPick,
}: {
  label: string;
  value: string;
  values: readonly { value: string; name: string; description?: string }[];
  choice?: AgentChoice;
  disabled: boolean;
  /** The saved value is gone: this one needs a pick before anything is sent. */
  needed?: boolean;
  /** Its sign before its value, which alone shows where the box's foot is narrow. */
  icon?: ReactNode;
  /** What the menu leads to beyond its values, as its last item. */
  action?: MenuAction | undefined;
  /** Where its button draws when another part holds it, as the agent
   * picker's foot does, or nowhere while that part is shut: how its change
   * goes is said all the same. */
  into?: HTMLElement | null;
  onPick(value: string): void | Promise<void>;
}) {
  const local = useChoice(value, remoteChoice, onPick);
  const choice = local.choice;
  disabled ||= local.sending || remoteChoice?.state === "applying";
  const { open, setOpen, wrap, trigger, close, onKeyDown } = usePopoverMenu(disabled);
  const shown = choice?.value ?? value;
  const current = values.find((entry) => entry.value === shown)?.name ?? shown;
  const control = (
    <span ref={wrap} className="matter-conversation conversation-choice">
      <button
        ref={trigger}
        type="button"
        className="conversation-switch"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={icon ? `${label}: ${current}` : undefined}
        data-needed={needed ? "" : undefined}
        data-applying={choice?.state === "applying" ? "" : undefined}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {icon}
        <span className="conversation-switch-value">{current}</span>
        <Chevron direction="down" />
      </button>
      {into === undefined && <Feedback label={label} value={current} choice={choice} />}
      {open && (
        <div
          className="matter-menu conversation-menu"
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
        >
          {values.map((entry) => (
            <button
              key={entry.value}
              type="button"
              role="menuitemradio"
              aria-checked={entry.value === shown}
              className="matter-menu-item"
              onClick={() => {
                close();
                if (entry.value !== shown || choice?.state === "failed")
                  void local.pick(entry.value);
              }}
            >
              <span className="matter-menu-check" aria-hidden="true">
                {entry.value === shown && <Icon name="check" />}
              </span>
              <span className="matter-menu-name">{entry.name}</span>
              {entry.description && (
                <span className="matter-menu-description">{entry.description}</span>
              )}
            </button>
          ))}
          {action && <ActionItem action={action} onPicked={close} />}
        </div>
      )}
    </span>
  );
  if (into === undefined) return control;
  return (
    <>
      {into && createPortal(control, into)}
      <Feedback label={label} value={current} choice={choice} />
    </>
  );
}

/** Where a menu leads beyond its values. */
interface MenuAction {
  name: string;
  run(): void;
}

/** A menu's last item, which leads elsewhere: it closes the menu first, so
 * the focus is back on the menu's button for what opens to return to. */
function ActionItem({ action, onPicked }: { action: MenuAction; onPicked(): void }) {
  return (
    <>
      <hr className="conversation-menu-rule" />
      <button
        type="button"
        role="menuitem"
        className="matter-menu-item conversation-menu-action"
        onClick={() => {
          onPicked();
          action.run();
        }}
      >
        <span className="matter-menu-check" aria-hidden="true" />
        <span className="matter-menu-name">{action.name}</span>
      </button>
    </>
  );
}

/** A control's feedback: told to its box's line; inline elsewhere. */
export function Feedback(props: {
  label: string;
  value: string;
  choice?: AgentChoice | undefined;
}) {
  const line = useContext(FeedbackLine);
  const started = useContext(ConversationStarted);
  const { label, value, choice } = props;
  // Equal words leave the line as it was.
  useEffect(() => {
    line?.say(
      label,
      choice && saysSomething(choice, started) ? { label, value, choice } : undefined,
    );
  }, [line, label, value, choice, started]);
  useEffect(() => () => line?.forget(label), [line, label]);
  if (line) return null;
  return <ChoiceFeedback {...props} />;
}

/** Whether a choice has anything to say: before the first message, the
 * first connect is when it applies, which needs no words. */
const saysSomething = (choice: AgentChoice, started: boolean) =>
  !(choice.state === "pending" && choice.when === "connection" && !started);

export function ChoiceFeedback({
  label,
  value = label,
  choice,
}: {
  label: string;
  value?: string;
  choice?: AgentChoice;
}) {
  const started = useContext(ConversationStarted);
  if (!choice || !saysSomething(choice, started)) return null;
  if (choice.state === "failed")
    return (
      <span className="conversation-choice-problem" role="alert" aria-label={`${label} choice`}>
        {problemLine(choice.problem)}
      </span>
    );
  return (
    <span className="conversation-choice-status" role="status" aria-label={`${label} change`}>
      {choice.state === "applying"
        ? `${value}: applying…`
        : choice.when === "turn"
          ? `${value} from its next turn`
          : `${value} when the agent starts`}
    </span>
  );
}
