import { useContext, useEffect, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { GluonQuarkIcon } from "../gluons/held-item.tsx";
import { GluonHostContext, useGluonShowings } from "../gluons/host.ts";
import { Icon } from "../icons.tsx";
import { useOnScreen } from "../on-screen.ts";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";

/**
 * A held item beside its conversation, where a side question shows: its row
 * in its owner's words over the owner's view, which fills the panel, with
 * the way to its window and Close. Once its owner says a newer item
 * supersedes it (`newer`), `onNewer` gets that item's ID, at once, whatever
 * the person is doing in the view; the panel's owner follows it only to an
 * item it hasn't shown since it opened.
 */
export function HeldBeside({
  gluon,
  onClose,
  onNewer,
}: {
  gluon: GluonRef;
  onClose(): void;
  onNewer(id: string): void;
}) {
  const host = useContext(GluonHostContext);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const showing = useGluonShowings([gluon], useOnScreen(panel)).get(gluonKey(gluon));
  const live = showing?.state === "live" ? showing : undefined;
  const title = live?.title ?? gluon.title;
  const newer = live?.newer;
  useEffect(() => {
    if (newer !== undefined && newer !== gluon.id) onNewer(newer);
  }, [newer, gluon.id, onNewer]);
  if (!host) return null;
  return (
    <aside ref={setPanel} className="matter-conversation conversation-side" aria-label={title}>
      <header className="conversation-side-header conversation-held-header">
        <GluonQuarkIcon quark={gluon.quark} />
        <span className="conversation-held-title">{title}</span>
        {live?.status && <span className="conversation-held-status">{live.status}</span>}
        <Tooltip label={`Open in ${gluon.quark.title}`}>
          <Button
            size="sm"
            className="conversation-held-open"
            icon={
              // A box with an arrow out of it: its own window.
              <Icon name="ownWindow" />
            }
            onClick={() => host.open(gluon)}
          />
        </Tooltip>
        <Tooltip label="Close">
          <button
            type="button"
            className="conversation-side-close"
            aria-label={`Close ${title}`}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </Tooltip>
      </header>
      <div className="conversation-held-view">
        <host.Box gluon={gluon} fill />
      </div>
    </aside>
  );
}
