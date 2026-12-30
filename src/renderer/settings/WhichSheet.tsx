import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { HandRow } from "@matter/ui/host";
import { type ReactNode, useId } from "react";

/** One way to do what the sheet is for. */
interface Way {
  readonly icon: ReactNode;
  readonly name: string;
  /** Why it can't be done now: it is off, saying so. */
  readonly off?: string | undefined;
  onSelect(): void;
}

/** In the hand, what the bar's one act asks first where there is more than
 * one way to do it: which. */
export function WhichSheet({
  title,
  ways,
  onClose,
}: {
  title: string;
  ways: readonly Way[];
  onClose(): void;
}) {
  const heading = useId();
  return (
    <ModalBackdrop label={`Close ${title}`} onClose={onClose}>
      <ModalPanel width="medium" className="settings-which" aria-labelledby={heading}>
        <h2 id={heading} className="matter-confirm-title">
          {title}
        </h2>
        <div className="matter-hand-rows">
          {ways.map((way) => (
            <HandRow
              key={way.name}
              icon={way.icon}
              name={way.name}
              line={way.off}
              disabled={way.off !== undefined}
              onClick={() => {
                onClose();
                way.onSelect();
              }}
            />
          ))}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
