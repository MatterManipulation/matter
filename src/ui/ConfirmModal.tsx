import { type ReactNode, useContext, useId, useState } from "react";
import { useArmed } from "./conversation/ApprovalOptions.tsx";
import { ConversationHostContext } from "./conversation/host.ts";
import {
  Circle,
  doing,
  fitsFoot,
  further,
  HandCardFoot,
  HandCardMeans,
  HandCardThing,
} from "./hand-card.tsx";
import { ModalBackdrop, ModalPanel } from "./Modal.tsx";
import { Button } from "./primitives.tsx";
import { QuarkScopeContext } from "./scope.tsx";
import { useSheets } from "./sheet.tsx";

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
  const off = confirmDisabled || !typedEnough;
  const quark = useContext(QuarkScopeContext);
  const quarks = useContext(ConversationHostContext)?.quarks;
  const icon = quark ? quarks?.icon(quark.installation) : undefined;
  const hue = quark ? quarks?.hue?.(quark.installation) : undefined;
  // It may rise with its yes under the finger that opened it (Save, tapped twice).
  const armed = useArmed(true);
  // In the hand it is the sheet with the foot of the phone's cards: a few words
  // of what it takes stand there, more of them over it.
  if (useSheets()) {
    const few = typeof body === "string" && fitsFoot(body) ? body : undefined;
    return (
      <ModalBackdrop onClose={cancel} dismissible={!cancelDisabled} label={`Close ${title}`}>
        <ModalPanel className="hand-card-sheet" width="medium" aria-labelledby={headingId}>
          <div className="hand-card-ask">
            <HandCardThing>
              {few === undefined && body && <div className="hand-card-body">{body}</div>}
              {typeToConfirm && (
                <label className="hand-card-field">
                  <span className="hand-card-label">
                    Type <code>{typeToConfirm}</code> to confirm
                  </span>
                  <input
                    className="matter-field"
                    type="text"
                    autoComplete="off"
                    enterKeyHint="done"
                    data-modal-initial-focus=""
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </label>
              )}
            </HandCardThing>
            <HandCardMeans yes={further(confirmLabel)} no={further(cancelLabel)} />
            <HandCardFoot
              asker={icon ? { kind: "quark", icon, ...(hue ? { hue } : {}) } : { kind: "matter" }}
              wants="none"
              title={title}
              titleId={headingId}
              whole
              says={few}
            >
              <Circle
                icon="close"
                label={cancelLabel}
                first={!typeToConfirm}
                dim={cancelDisabled}
                onPress={cancel}
              />
              <Circle
                {...doing(confirmLabel, destructive)}
                dim={off}
                held={!armed}
                onPress={onConfirm}
              />
            </HandCardFoot>
          </div>
        </ModalPanel>
      </ModalBackdrop>
    );
  }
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
            disabled={off}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
