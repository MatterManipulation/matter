import { useContext, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { Icon } from "../icons.tsx";
import { Button } from "../primitives.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { BesideContext } from "./beside.ts";
import { GluonChip } from "./GluonChip.tsx";
import { GluonPeek } from "./GluonPeek.tsx";
import { type HeldItem, HeldItemWays, useHeldItem } from "./held-item.tsx";
import { GluonHostContext } from "./host.ts";
import { LargeContext } from "./large.ts";
import type { GluonShowing } from "./showing.ts";

/**
 * A held item in a conversation. Closed, it is a chip: a press opens its
 * peek where the person is. `open` (the latest answer's items, the newest
 * ended task's) makes it one card: the chip as its label, its ways at the
 * top right and the owner's box under it. While the item shows beside or
 * large, it is a chip drawn pressed whose press shows it there again, so its
 * box is drawn in one place only. An open card's item takes the focus from a
 * way pressed in it, if the focus was there, before it shows beside or large: the card becomes a chip
 * and the way goes, but the item stays, so closing there brings the person
 * back to it.
 */
export function GluonCard({
  gluon,
  showing: heard,
  open,
  icon = true,
}: {
  gluon: GluonRef;
  showing: GluonShowing;
  open: boolean;
  /** Whether to draw the quark's icon tile before the item's name. */
  icon?: boolean;
}) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const large = useContext(LargeContext);
  const key = gluonKey(gluon);
  const largeNow = large?.shown === key;
  const besideNow = beside?.shown === key;
  const elsewhere = largeNow || besideNow;
  const card = open && !elsewhere;
  const [peeking, setPeeking] = useState(false);
  // A peek left behind as its item opened elsewhere or as a card never comes back by itself.
  if (peeking && (card || elsewhere)) setPeeking(false);
  const chip = useRef<HTMLSpanElement>(null);
  const place = useRef<HTMLLIElement>(null);
  const holds = open ? -1 : undefined;
  const item = useHeldItem(gluon, heard, card || peeking);
  if (!host) return null;
  const marks = {
    "data-state": item.showing.state,
    "data-needs-you": item.needsYou || undefined,
  };
  if (card)
    return (
      <li ref={place} tabIndex={holds} className="matter-gluon-item" data-open {...marks}>
        <div className="matter-gluon-card">
          <div className="matter-gluon-card-head">
            <GluonChip gluon={gluon} item={item} icon={icon} />
            <CardWays
              gluon={gluon}
              item={item}
              handOff={() => {
                const held = place.current;
                if (held?.contains(document.activeElement)) held.focus({ preventScroll: true });
              }}
            />
          </div>
          <HeldItemWays gluon={gluon} item={item} />
          {item.shown && (
            <div className="matter-gluon-card-body">
              <host.Box gluon={gluon} />
            </div>
          )}
        </div>
      </li>
    );
  return (
    <li ref={place} tabIndex={holds} className="matter-gluon-item" {...marks}>
      <GluonChip
        ref={chip}
        gluon={gluon}
        item={item}
        icon={icon}
        pressed={peeking || elsewhere}
        expanded={elsewhere ? undefined : peeking}
        onPress={() => {
          if (largeNow) large.open(gluon);
          else if (besideNow) beside.open(gluon);
          else setPeeking(!peeking);
        }}
      />
      {peeking && (
        <GluonPeek gluon={gluon} item={item} anchor={chip} onClose={() => setPeeking(false)} />
      )}
    </li>
  );
}

/** An open card's ways, quiet at its top right: beside, large and into its
 * quark, each only where it can be done. Beside and large `handOff` the focus
 * first, if it is in the card: Matter keeps where it was to give it back
 * when they close. */
function CardWays({
  gluon,
  item,
  handOff,
}: {
  gluon: GluonRef;
  item: HeldItem;
  handOff: () => void;
}) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const large = useContext(LargeContext);
  if (!host || !item.drawable) return null;
  const { title } = item;
  return (
    <span className="matter-gluon-ways">
      {beside && (
        <Tooltip label="Open beside">
          <Button
            size="xs"
            className="matter-gluon-way"
            aria-label={`Open ${title} beside`}
            icon={<Icon name="endPanel" />}
            onClick={() => {
              handOff();
              beside.open(gluon);
            }}
          />
        </Tooltip>
      )}
      {large && (
        <Tooltip label="Open large">
          <Button
            size="xs"
            className="matter-gluon-way"
            aria-label={`Open ${title} large`}
            icon={<Icon name="focus" />}
            onClick={() => {
              handOff();
              large.open(gluon);
            }}
          />
        </Tooltip>
      )}
      <Tooltip label={`Open in ${gluon.quark.title}`}>
        <Button
          size="xs"
          className="matter-gluon-way"
          aria-label={`Open ${title} in ${gluon.quark.title}`}
          icon={<Icon name="ownWindow" />}
          onClick={() => host.open(gluon)}
        />
      </Tooltip>
    </span>
  );
}
