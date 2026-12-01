import { escapeTakenAt, useEscapeLayer } from "./escape-core.ts";

// The kit's part of Escape's one stack (`escape-core.ts`): what a quark's
// code uses, with nothing of what only Matter's own page does with it.

/** Puts a layer's close on the stack while it is mounted and `enabled`; the newest is the
 *  topmost. Turning `enabled` off withdraws it without unmounting, so a closed menu, or a dialog
 *  that may not close right now, leaves Escape to the layer beneath. `within`, when it gives an
 *  element, holds the layer to Escapes pressed inside it. */
export function useEscapeToClose(
  onClose: () => void,
  enabled = true,
  within?: () => Element | null,
): void {
  useEscapeLayer(onClose, enabled, within);
}

/** Whether an open layer takes an Escape pressed at `target`. */
export const escapeTaken = (target: EventTarget | null): boolean => escapeTakenAt(target);
