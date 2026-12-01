// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import type { KeyboardEvent } from "react";
import type { QuestionDraft, QuestionField } from "../../sdk/agent-questions.ts";
import { Icon } from "../icons.tsx";
import { MenuField } from "../menu.tsx";
import { TextField } from "../primitives.tsx";
import { useFinger } from "./use-finger.ts";

type Value = QuestionDraft[string];

/** One row of a question's list: an option, or a yes or a no. */
export interface Row {
  value: string;
  title: string;
  description?: string;
}

/** Keys 1 to 9 answer by number; a row past them has none. */
const KEYED = 9;

/** A question's rows, which the arrows move between and the focus lands on. */
export const ROW = "[data-question-row]";

/**
 * A question's options as rows, as T3 Code draws them: a radio, or a check
 * box where several may be picked, at the start; the name over what it means;
 * the key that picks it at the end. The picked are at full strength, the rest
 * a step quieter. A row takes no press while `held`; `sent` is the one on its
 * way.
 */
export function Rows({
  rows,
  picked,
  many,
  held,
  sent,
  settled,
  labelledBy,
  describedBy,
  onPress,
}: {
  rows: readonly Row[];
  picked: readonly string[];
  many: boolean;
  held: boolean;
  sent: string | undefined;
  settled: boolean;
  labelledBy: string | undefined;
  describedBy: string | undefined;
  onPress(index: number): void;
}) {
  return (
    <fieldset className="question-rows" aria-labelledby={labelledBy} aria-describedby={describedBy}>
      {rows.map((row, index) => {
        const on = picked.includes(row.value);
        return (
          <button
            key={row.value}
            type="button"
            className="question-row"
            data-question-row=""
            disabled={settled}
            aria-disabled={held || undefined}
            aria-pressed={on}
            aria-busy={sent === row.value || undefined}
            onClick={() => onPress(index)}
            onPointerEnter={(event) => {
              // Where the keys are on these rows, they follow the pointer, so
              // one row reads as where the person is, never two.
              const row = event.currentTarget;
              const on = document.activeElement;
              if (on !== row && on?.matches(ROW) && row.parentElement?.contains(on))
                row.focus({ preventScroll: true });
            }}
          >
            <span className={many ? "question-check" : "question-radio"} aria-hidden="true">
              {many && on && <Icon name="check" />}
            </span>
            <span className="question-row-words">
              <span className="question-row-name">{row.title}</span>
              {row.description && row.description !== row.title && (
                <span className="question-row-about">{row.description}</span>
              )}
            </span>
            {index < KEYED && !settled && (
              <span className="question-key" aria-hidden="true">
                {index + 1}
              </span>
            )}
          </button>
        );
      })}
    </fieldset>
  );
}

/** Moves the focus to the row `by` away from the one holding it, from the
 * first or last when none does; true when a row took it. */
export function stepRows(within: HTMLElement, from: EventTarget, by: 1 | -1): boolean {
  const rows = [...within.querySelectorAll<HTMLElement>(ROW)];
  if (!rows.length) return false;
  const at = rows.indexOf(from as HTMLElement);
  const next = at < 0 ? (by > 0 ? 0 : rows.length - 1) : at + by;
  const row = rows[Math.min(Math.max(next, 0), rows.length - 1)];
  row?.focus();
  return row !== undefined;
}

/** Where the person answers in their own words where no message box takes
 * them: under the waiting card's rows, and a helper's view's. */
export function OwnWordsField({
  field,
  words,
  disabled,
  onChange,
}: {
  field: QuestionField;
  words: string;
  disabled: boolean;
  onChange(words: string): void;
}) {
  const finger = useFinger();
  return (
    <TextField
      size="sm"
      className="question-own"
      type={field.secret ? "password" : "text"}
      value={words}
      disabled={disabled}
      placeholder="Or answer in your own words"
      // A phone's Return sends nothing here (`enterSends`): it says it is done.
      enterKeyHint={finger ? "done" : "send"}
      aria-label={`Your own answer: ${field.title}`}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const INPUT_TYPE = { email: "email", uri: "url", date: "date", "date-time": "text" } as const;

/** A single choice of more options than a card lists, as a menu. */
export function Menu({
  field,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  field: Extract<QuestionField, { kind: "choice" }>;
  value: Value | undefined;
  disabled: boolean;
  describedBy: string | undefined;
  onChange(value: string): void;
}) {
  const chosen = typeof value === "string" ? value : "";
  return (
    <MenuField
      label={field.title}
      aria-describedby={describedBy}
      size="sm"
      value={chosen}
      disabled={disabled}
      options={[
        ...(!field.required
          ? [{ value: "", label: "None" }]
          : chosen === ""
            ? [{ value: "", label: "Choose one", disabled: true }]
            : []),
        ...field.options.map((option) => ({ value: option.value, label: option.title })),
      ]}
      onChange={onChange}
    />
  );
}

/** A field the person types into; Enter in it is the card's Next or Send. */
export function Typed({
  field,
  value,
  invalid,
  disabled,
  describedBy,
  onChange,
  onKeyDown,
}: {
  field: Extract<QuestionField, { kind: "text" | "number" }>;
  value: Value | undefined;
  invalid: boolean;
  disabled: boolean;
  describedBy: string | undefined;
  onChange(value: string): void;
  onKeyDown?(event: KeyboardEvent<HTMLInputElement>): void;
}) {
  const finger = useFinger();
  const limits =
    field.kind === "number"
      ? {
          type: "number",
          step: field.integer ? 1 : "any",
          ...(field.minimum !== undefined ? { min: field.minimum } : {}),
          ...(field.maximum !== undefined ? { max: field.maximum } : {}),
        }
      : {
          type: field.secret ? "password" : field.format ? INPUT_TYPE[field.format] : "text",
          ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
        };
  return (
    <TextField
      size="sm"
      className="question-typed"
      aria-label={field.title}
      aria-describedby={describedBy}
      value={typeof value === "string" ? value : ""}
      invalid={invalid}
      disabled={disabled}
      {...limits}
      enterKeyHint={finger ? "done" : "send"}
      onChange={(event) => onChange(event.target.value)}
      {...(onKeyDown ? { onKeyDown } : {})}
    />
  );
}
