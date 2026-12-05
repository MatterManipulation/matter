import { useContext, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { BesideContext } from "./beside.ts";
import { GluonQuarkIcon, HeldItemWays, useHeldItem } from "./held-item.tsx";
import { GluonHostContext } from "./host.ts";
import type { GluonShowing } from "./showing.ts";

/**
 * A held item in a conversation: one card. Its head is Matter's, the same
 * for every quark's item: the quark's mark, the item's name and state in
 * its owner's words now, and two quiet ways, beside the conversation and
 * into its quark. A press on the head opens it beside. Under the head, when
 * `preview`, the owner says what the name doesn't (`framed`); an owner with
 * nothing more to say leaves the card one line. Without it, where
 * `previewOnAsk` (an older answer's cards), a chevron shows the preview on
 * request. While the item
 * is beside the conversation its preview stays folded, so nothing is drawn
 * twice.
 */
export function GluonCard({
  gluon,
  showing: heard,
  preview,
  previewOnAsk = false,
}: {
  gluon: GluonRef;
  showing: GluonShowing;
  preview: boolean;
  previewOnAsk?: boolean;
}) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const besideNow = beside?.shown === gluonKey(gluon);
  // An older card's preview, shown at the person's press.
  const [asked, setAsked] = useState(false);
  const item = useHeldItem(gluon, heard, (preview || asked) && !besideNow);
  if (!host) return null;
  const { showing, title, status, needsYou, drawable, shown } = item;
  const open = () => (beside ? beside.open(gluon) : host.open(gluon));
  return (
    <li
      className="matter-gluon matter-gluon-card"
      data-state={showing.state}
      data-needs-you={needsYou || undefined}
      data-beside={besideNow || undefined}
    >
      <div className="matter-gluon-row">
        <button
          type="button"
          className="matter-gluon-main"
          aria-disabled={!drawable || undefined}
          onClick={() => {
            if (drawable) open();
          }}
        >
          {needsYou ? (
            <span className="matter-gluon-mark" role="img" aria-label="Needs you" />
          ) : (
            <GluonQuarkIcon quark={gluon.quark} />
          )}
          <span className="matter-gluon-title">{title}</span>
          <span className="matter-gluon-status">{status}</span>
        </button>
        <span className="matter-gluon-ways">
          {drawable && previewOnAsk && !preview && !besideNow && (
            <Tooltip label={asked ? "Hide preview" : "Show preview"}>
              <Button
                size="xs"
                className="matter-gluon-way"
                aria-label={`${asked ? "Hide" : "Show"} the preview of ${title}`}
                aria-expanded={asked}
                icon={<Icon name={asked ? "chevronUp" : "chevronDown"} />}
                onClick={() => setAsked(!asked)}
              />
            </Tooltip>
          )}
          {drawable && beside && (
            <Tooltip label="Open beside">
              <Button
                size="xs"
                className="matter-gluon-way"
                aria-label={`Open ${title} beside`}
                aria-pressed={besideNow}
                icon={<Icon name="endPanel" />}
                onClick={() => beside.open(gluon)}
              />
            </Tooltip>
          )}
          {drawable && (
            <Tooltip label={`Open in ${gluon.quark.title}`}>
              <Button
                size="xs"
                className="matter-gluon-way"
                aria-label={`Open ${title} in ${gluon.quark.title}`}
                icon={<Icon name="ownWindow" />}
                onClick={() => host.open(gluon)}
              />
            </Tooltip>
          )}
        </span>
      </div>
      <HeldItemWays gluon={gluon} item={item} />
      {shown && (
        <div className="matter-gluon-card-body">
          <host.Box gluon={gluon} />
        </div>
      )}
    </li>
  );
}
