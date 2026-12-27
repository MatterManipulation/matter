import { useContext, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { Icon } from "../icons.tsx";
import { ModalBackdrop } from "../Modal.tsx";
import { useOnScreen } from "../on-screen.ts";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { BesideContext } from "./beside.ts";
import { GluonChip } from "./GluonChip.tsx";
import { useHeldItem } from "./held-item.tsx";
import { GluonHostContext, type GluonShowing, useGluonShowings } from "./host.ts";

const OPENING: GluonShowing = { state: "opening" };

/**
 * A held item opened large over its conversation, as a picture opens: a sheet
 * through `ModalBackdrop` so Escape, the page's Back and a press outside close
 * it and return focus. Its head carries the item's chip as a label and its
 * quiet ways (Beside where given, Open in its quark, Close), over the owner's
 * live view filling the rest.
 */
export function GluonLarge({ gluon, onClose }: { gluon: GluonRef; onClose(): void }) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const showing = useGluonShowings([gluon], useOnScreen(panel)).get(gluonKey(gluon)) ?? OPENING;
  const item = useHeldItem(gluon, showing, true);
  if (!host) return null;
  const { title } = item;
  return (
    <ModalBackdrop onClose={onClose}>
      <div
        ref={setPanel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="matter-conversation conversation-gluon-large"
      >
        <header className="conversation-gluon-large-head">
          <div className="conversation-gluon-large-chip">
            <GluonChip gluon={gluon} item={item} />
          </div>
          <span className="conversation-gluon-large-ways">
            {beside && (
              <Tooltip label="Open beside">
                <Button
                  size="sm"
                  aria-label={`Open ${title} beside`}
                  icon={<Icon name="endPanel" />}
                  onClick={() => {
                    beside.open(gluon);
                    onClose();
                  }}
                />
              </Tooltip>
            )}
            <Tooltip label={`Open in ${gluon.quark.title}`}>
              <Button
                size="sm"
                aria-label={`Open ${title} in ${gluon.quark.title}`}
                icon={<Icon name="ownWindow" />}
                onClick={() => {
                  host.open(gluon);
                  onClose();
                }}
              />
            </Tooltip>
            <Tooltip label="Close">
              <Button
                size="sm"
                data-modal-initial-focus=""
                aria-label={`Close ${title}`}
                icon={<Icon name="close" />}
                onClick={onClose}
              />
            </Tooltip>
          </span>
        </header>
        <div className="conversation-gluon-large-view">
          <host.Box gluon={gluon} fill />
        </div>
      </div>
    </ModalBackdrop>
  );
}
