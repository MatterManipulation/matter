type Props = { label: string; onClose: () => void; dismissible?: boolean };

/**
 * The click-outside area of a dialog: a `<button>` filling its positioned wrapper, so the click
 * handler sits on an element a11y rules accept; the dialog beside it stacks above it. Escape
 * belongs to the modal root, where stacked dialogs share one order, and this button stays out of
 * the tab order: it stands for a pointer gesture, not a second close control.
 */
export default function DialogBackdrop({ label, onClose, dismissible = true }: Props) {
  return (
    <button
      className="matter-dialog-backdrop-btn"
      type="button"
      tabIndex={-1}
      aria-label={label}
      disabled={!dismissible}
      onClick={onClose}
    />
  );
}
