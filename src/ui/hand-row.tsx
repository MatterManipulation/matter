import { type ComponentProps, type ReactNode, useId } from "react";
import { Icon } from "./icons.tsx";

type HandRowProps = Omit<ComponentProps<"button">, "name" | "type" | "children" | "value"> & {
  /** Its glyph, 20 px, before its name. */
  icon?: ReactNode;
  name: ReactNode;
  /** One short line under the name. */
  line?: ReactNode;
  /** What must be read whole under it: why it failed, or what it needs. */
  note?: ReactNode;
  /** A failure of what was asked of it, under the row: it may hold an act of its own. */
  problem?: ReactNode;
  /** Its value now, at its end. */
  value?: ReactNode;
  /** It needs the person: a dot at its end, saying this aloud. */
  needs?: string | undefined;
  /** A press goes to a page of its own: a chevron ends it. */
  goes?: boolean;
  /** A control of its own at the row's end, as a switch, beside the press. */
  end?: ReactNode;
};

/**
 * A row in the hand, from edge to edge: one press target, for a place it goes
 * to (`goes`) or for a thing whose acts it opens (an `ActionMenu`'s `button`
 * spread on it). With neither it is only read. A press named for what it does
 * (`aria-label`) is described by the rest. The desk draws its own rows.
 */
export function HandRow({
  icon,
  name,
  line,
  note,
  problem,
  value,
  needs,
  goes = false,
  end,
  className,
  ...press
}: HandRowProps) {
  const pressed = press.onClick !== undefined;
  const id = useId();
  const says = { line: `${id}line`, note: `${id}note`, value: `${id}value`, needs: `${id}needs` };
  const described = [
    line && says.line,
    note && says.note,
    value && says.value,
    needs && says.needs,
  ].filter(Boolean);
  const words = (
    <>
      {icon && (
        <span className="matter-hand-row-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="matter-hand-row-words">
        <span className="matter-hand-row-name">{name}</span>
        {line && (
          <span className="matter-hand-row-line" id={says.line}>
            {line}
          </span>
        )}
        {note && (
          <span className="matter-hand-row-note" id={says.note}>
            {note}
          </span>
        )}
      </span>
      {value && (
        <span className="matter-hand-row-value" id={says.value}>
          {value}
        </span>
      )}
      {needs && (
        <span className="matter-hand-row-dot" id={says.needs} role="img" aria-label={needs} />
      )}
      {goes && <Icon name="chevronRight" className="matter-hand-row-chevron" />}
    </>
  );
  return (
    <div className={className ? `matter-hand-row ${className}` : "matter-hand-row"}>
      {pressed ? (
        <button
          {...press}
          {...(press["aria-label"] && described.length > 0
            ? { "aria-describedby": described.join(" ") }
            : {})}
          type="button"
          className="matter-hand-row-press"
        >
          {words}
        </button>
      ) : (
        <span className="matter-hand-row-press">{words}</span>
      )}
      {end}
      {problem && <div className="matter-hand-row-problem">{problem}</div>}
    </div>
  );
}
