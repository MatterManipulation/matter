import type { ComponentProps, CSSProperties, HTMLAttributes, ReactElement, ReactNode } from "react";
import { cloneElement, useContext, useId, useImperativeHandle, useRef } from "react";
import { sentence } from "../sdk/problems.ts";
import { ComputerLogContext } from "./computer-log.ts";
import { useEscapeToClose } from "./escape-stack.ts";
import { Icon } from "./icons.tsx";
import { QuarkScopeContext } from "./scope.tsx";
import { Tooltip } from "./Tooltip.tsx";
import { useCompact } from "./use-compact.ts";
import { WaitingLine } from "./waiting.tsx";

type ButtonProps = Omit<ComponentProps<"button">, "type"> & {
  variant?: "primary" | "ghost" | "danger" | "link";
  size?: "xs" | "sm";
  active?: boolean;
  fill?: boolean;
  /** "button" unless given, so a button in a form never submits it by accident. */
  type?: "button" | "submit" | "reset";
  /** Its action runs: it says so, looks disabled and ignores presses, and
   * keeps its focus, which a disabled button would lose. */
  busy?: boolean;
  /** A glyph before its label; with no label, the button is a square of
   * its size, and its `aria-label` names it. */
  icon?: ReactNode;
};

export function Button(props: ButtonProps) {
  const {
    variant,
    size,
    active,
    fill,
    className,
    type = "button",
    busy,
    onClick,
    icon,
    children,
    ...rest
  } = props;
  const iconOnly = icon !== undefined && (children === undefined || children === null);
  return (
    <button
      {...rest}
      data-icon-only={iconOnly ? "" : undefined}
      aria-busy={busy || rest["aria-busy"]}
      aria-disabled={busy || rest["aria-disabled"]}
      onClick={(event) => {
        // A busy submit button submits nothing either.
        if (busy) event.preventDefault();
        else onClick?.(event);
      }}
      type={type}
      data-variant={variant}
      data-size={size}
      data-active={active ? "" : undefined}
      data-fill={fill ? "" : undefined}
      className={className ? `matter-button ${className}` : "matter-button"}
    >
      {icon !== undefined && <span className="matter-button-icon">{icon}</span>}
      {children}
    </button>
  );
}

function fieldClass(className: string | undefined): string {
  return className ? `matter-field ${className}` : "matter-field";
}

export function TextField({
  mono,
  invalid,
  size,
  bg,
  className,
  ...rest
}: Omit<ComponentProps<"input">, "size"> & {
  mono?: boolean;
  invalid?: boolean;
  size?: "sm" | "md";
  bg?: "surface";
}) {
  return (
    <input
      {...rest}
      className={fieldClass(className)}
      data-mono={mono ? "" : undefined}
      aria-invalid={invalid || rest["aria-invalid"]}
      data-invalid={invalid ? "" : undefined}
      data-size={size === "md" ? undefined : size}
      data-bg={bg}
    />
  );
}

export function TextAreaField({
  mono,
  invalid,
  noResize,
  className,
  ...rest
}: ComponentProps<"textarea"> & {
  mono?: boolean;
  invalid?: boolean;
  noResize?: boolean;
}) {
  return (
    <textarea
      {...rest}
      className={fieldClass(className)}
      data-mono={mono ? "" : undefined}
      aria-invalid={invalid || rest["aria-invalid"]}
      data-invalid={invalid ? "" : undefined}
      data-no-resize={noResize ? "" : undefined}
    />
  );
}

/**
 * The one search box: a magnifier, the field, and a clear button once
 * something is typed. Escape empties it before anything else hears the key;
 * empty, the key goes on, as to close what holds it. `label` names it, for
 * assistive technology; `placeholder` defaults to it.
 */
export function SearchField({
  ref,
  label,
  placeholder = label,
  value,
  onValue,
  onKeyDown,
  className,
  variant,
  ...rest
}: Omit<
  ComponentProps<"input">,
  "type" | "value" | "onChange" | "placeholder" | "aria-label" | "size"
> & {
  label: string;
  placeholder?: string;
  value: string;
  onValue(value: string): void;
  /** `quiet`, at a sidebar's head: the magnifier and the word with no box,
   * a tint under the pointer, the field's box once it has the focus or text. */
  variant?: "quiet";
}) {
  const field = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => field.current as HTMLInputElement, []);
  // On a phone Back empties it, as Escape in it does.
  const compact = useCompact();
  useEscapeToClose(
    () => onValue(""),
    compact && value !== "" && !rest.disabled && !rest.readOnly,
    () => field.current,
  );
  return (
    <div
      className={className ? `matter-search ${className}` : "matter-search"}
      data-variant={variant}
      data-filled={value ? "" : undefined}
    >
      <Icon name="search" />
      <input
        // What is searched for is no prose: no spelling underline under it.
        spellCheck={false}
        {...rest}
        ref={field}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onValue(event.target.value)}
        onKeyDown={(event) => {
          // Escape that ends a composition is the input method's, not the field's.
          const composing = event.nativeEvent.isComposing || event.keyCode === 229;
          const fixed = event.currentTarget.readOnly;
          if (event.key !== "Escape" || !value || composing || fixed) return onKeyDown?.(event);
          event.preventDefault();
          event.stopPropagation();
          onValue("");
        }}
      />
      {value && !rest.disabled && !rest.readOnly && (
        <Tooltip label="Clear">
          <button
            type="button"
            className="matter-search-clear"
            aria-label={`Clear ${label}`}
            // The field keeps the focus, so what it holds open stays open.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onValue("");
              field.current?.focus();
            }}
          >
            <Icon name="close" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** A number on a track: a range input in the field's look. */
export function RangeField({ className, ...rest }: Omit<ComponentProps<"input">, "type">) {
  return (
    <input
      {...rest}
      type="range"
      className={className ? `matter-range ${className}` : "matter-range"}
    />
  );
}

/** A label over its one control, tied to it by the control's own ID, or by one made here. */
export function FieldRow(props: {
  label: string;
  children: ReactElement<{ id?: string }>;
  hint?: ReactNode;
}) {
  const madeId = useId();
  const control = props.children;
  const id = control.props.id ?? madeId;
  return (
    <div className="matter-field-row">
      <label className="matter-field-label" htmlFor={id}>
        {props.label}
      </label>
      {cloneElement(control, { id })}
      {props.hint ? <div className="matter-field-hint">{props.hint}</div> : null}
    </div>
  );
}

export function Pill({
  variant,
  size,
  uppercase,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  variant?: "accent" | "success" | "danger" | "warn" | "ghost";
  size?: "xs" | "sm" | "md";
  uppercase?: boolean;
}) {
  return (
    <span
      {...rest}
      className={className ? `matter-pill ${className}` : "matter-pill"}
      data-variant={variant}
      data-size={size === "sm" ? undefined : size}
      data-uppercase={uppercase ? "" : undefined}
    />
  );
}

export function StatusDot({
  tone,
  glow,
  pulse,
  size,
  title,
  style,
  className,
}: {
  tone?: "ok" | "warn" | "danger";
  glow?: boolean;
  pulse?: boolean;
  size?: "sm";
  title?: string;
  style?: CSSProperties;
  /** A class of the quark's own, to place it in its layout. */
  className?: string;
}) {
  return (
    <span
      className={className ? `matter-status-dot ${className}` : "matter-status-dot"}
      data-tone={tone}
      data-glow={glow || undefined}
      data-pulse={pulse || undefined}
      data-size={size}
      style={style}
      // With a title it says something, to a screen reader as well; without one it is decoration.
      {...(title ? { role: "img", "aria-label": title, title } : { "aria-hidden": true })}
    />
  );
}

/** A single choice from a short list, shown as adjacent buttons. */
// const: options written as literals keep them, so `value` and `onChange` take that union.
export function Segmented<const Value extends string>({
  label,
  value,
  options,
  disabled,
  className,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  disabled?: boolean;
  /** The quark's own class beside Matter's, which its stylesheet styles. */
  className?: string;
  onChange(value: Value): void;
}) {
  const name = useId();
  return (
    <fieldset
      className={className ? `matter-segmented ${className}` : "matter-segmented"}
      aria-label={label}
      disabled={disabled}
    >
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

/** On or off, at once. `busy` while a change it started is on its way: it
 * keeps the focus it was pressed with, as a disabled button would lose it
 * to the page at the next frame, and a second press does nothing. */
export function Switch({
  label,
  checked,
  disabled,
  busy,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="matter-switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={busy || undefined}
      disabled={disabled}
      onClick={() => {
        if (!busy) onChange(!checked);
      }}
    />
  );
}

/** A failure where it happened: what went wrong, then what to do about it, as
 * a coded failure carries them. One nobody declared (`UNEXPECTED`), drawn for
 * a computer the person isn't at, names that computer, with Show the log,
 * which shows the log there that holds its cause: in a quark's scope, the
 * quark's own; else Matter's (`ComputerLogContext`). */
export function ProblemNotice({
  problem,
  className,
}: {
  /** Nothing is drawn while it is undefined. */
  problem:
    | { code?: string | undefined; message: string; guidance?: string | undefined }
    | undefined;
  className?: string;
}) {
  const there = useContext(ComputerLogContext);
  const quark = useContext(QuarkScopeContext);
  if (!problem) return null;
  const elsewhere = there !== null && problem.code === "UNEXPECTED" ? there : undefined;
  const message = elsewhere ? elsewhere.said : problem.message;
  return (
    <p className={["matter-problem", className].filter(Boolean).join(" ")} role="alert">
      {problem.guidance ? sentence(message) : message}
      {problem.guidance && <span className="matter-problem-guidance"> {problem.guidance}</span>}
      {elsewhere && (
        <>
          {" "}
          <Button size="xs" variant="link" onClick={() => elsewhere.show(quark?.id ?? null)}>
            Show the log
          </Button>
        </>
      )}
    </p>
  );
}

/** A short line where a list's content goes: why it is empty or muted, a
 * failure, or, as `loading`, Matter waiting for it (`WaitingLine`). */
export function ListState({
  children,
  tone,
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  tone?: "muted" | "danger" | "loading";
}) {
  if (tone === "loading")
    return (
      <WaitingLine {...rest} {...(className ? { className } : {})}>
        {children}
      </WaitingLine>
    );
  return (
    <div
      {...rest}
      className={["matter-list-state", className].filter(Boolean).join(" ")}
      data-tone={tone}
    >
      {children}
    </div>
  );
}
