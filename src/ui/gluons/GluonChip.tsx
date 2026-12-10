import type { ReactNode, Ref } from "react";
import type { GluonRef } from "../../sdk/gluons.ts";
import { GluonQuarkIcon, type HeldItem } from "./held-item.tsx";

export interface GluonChipProps {
  gluon: GluonRef;
  /** The item as `useHeldItem` reads it now. */
  item: HeldItem;
  /** Whether to draw the quark's icon tile before the name (default true).
   * Omitted when the step row above already shows that quark's icon. */
  icon?: boolean;
  /** A press on it. Without one it is a label, as at the head of an open card. */
  onPress?: () => void;
  /** Drawn held down: its peek is open, or the item shows beside or large.
   * Where it opens no peek (`expanded` not given), its button says so too. */
  pressed?: boolean;
  /** Whether the peek it opens is open; none where it opens no peek. */
  expanded?: boolean;
  /** After its words, inside the chip: the message box's Remove. */
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
}

/**
 * A held item in a conversation, small: its quark's mark in a tile (when
 * `icon` is true), its name and its state in its owner's words now. It says
 * only what the item says: where it stands (`data-state`) and whether it
 * waits for the person (`data-needs-you`), falling back to "Waits for you"
 * when a waiting item gives no status of its own.
 */
export function GluonChip({
  gluon,
  item,
  icon = true,
  onPress,
  pressed,
  expanded,
  children,
  ref,
}: GluonChipProps) {
  const status = item.status || (item.needsYou ? "Waits for you" : "");
  const face = (
    <>
      {icon && (
        <span className="matter-gluon-chip-mark">
          <GluonQuarkIcon quark={gluon.quark} />
        </span>
      )}
      <span className="matter-gluon-chip-title" title={item.title}>
        {item.title}
      </span>
      {status && (
        <span className="matter-gluon-chip-status" title={status}>
          {status}
        </span>
      )}
    </>
  );
  return (
    <span
      ref={ref}
      className="matter-gluon-chip"
      data-state={item.showing.state}
      data-needs-you={item.needsYou || undefined}
      data-pressed={pressed || undefined}
      data-no-icon={!icon || undefined}
    >
      {onPress ? (
        <button
          type="button"
          className="matter-gluon-chip-main"
          aria-expanded={expanded}
          aria-pressed={expanded === undefined ? pressed : undefined}
          onClick={onPress}
        >
          {face}
        </button>
      ) : (
        <span className="matter-gluon-chip-main">{face}</span>
      )}
      {children}
    </span>
  );
}
