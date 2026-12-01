import { type ReactNode, useId, useState } from "react";
import { ModalBackdrop, ModalPanel } from "./Modal.tsx";
import { Button } from "./primitives.tsx";

type Props = {
  title: string;
  body: ReactNode;
  /** The red confirm button, for actions that delete or rewrite local state. */
  destructive?: boolean;
  confirmLabel: string;
  onConfirm: () => void;
  /** Holds confirm disabled for a gate other than typing, such as a preview still loading or a
   *  drift that must block the action. Cancel stays available unless `cancelDisabled` says not. */
  confirmDisabled?: boolean;
  /** A string the person types, exactly, before confirm enables. */
  typeToConfirm?: string | undefined;
  /** "Cancel" unless given. */
  cancelLabel?: string;
  onCancel: () => void;
  /** No cancel at all, by button, Escape or a click outside, and Escape passes to the dialog
   *  beneath: for while an answer is in flight, when a second cancel would answer twice. */
  cancelDisabled?: boolean;
};

export function ConfirmModal({
  title,
  body,
  destructive,
  confirmLabel,
  onConfirm,
  confirmDisabled,
  typeToConfirm,
  cancelLabel = "Cancel",
  onCancel,
  cancelDisabled,
}: Props) {
  const headingId = useId();
  const [typed, setTyped] = useState("");
  const cancel = () => {
    if (!cancelDisabled) onCancel();
  };
  // Typed exactly: the name of what is at stake, character for character.
  const typedEnough = !typeToConfirm || typed === typeToConfirm;
  return (
    <ModalBackdrop onClose={cancel} dismissible={!cancelDisabled} label={`Close ${title}`}>
      <ModalPanel className="matter-confirm-modal" width="medium" aria-labelledby={headingId}>
        {/* Two lines at most, all of it on hover, so it and the answers fit any window. */}
        <h2 className="matter-confirm-title" id={headingId} title={title}>
          {title}
        </h2>
        {/* What scrolls when the window is short: the body, and the name to type with it. */}
        <div className="matter-confirm-body">
          {body}
          {typeToConfirm ? (
            <label className="matter-confirm-type-wrap">
              <span className="matter-confirm-type-hint">
                Type <code className="matter-confirm-type-code">{typeToConfirm}</code> to confirm:
              </span>
              <input
                className="matter-field matter-confirm-type-input"
                type="text"
                autoComplete="off"
                data-modal-initial-focus=""
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
          ) : null}
        </div>
        <div className="matter-confirm-actions">
          <Button
            disabled={cancelDisabled}
            onClick={cancel}
            data-modal-initial-focus={typeToConfirm ? undefined : ""}
          >
            {cancelLabel}
          </Button>
          <Button
            className="matter-confirm-action"
            variant={destructive ? "danger" : "primary"}
            data-destructive={destructive || undefined}
            disabled={confirmDisabled || !typedEnough}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
