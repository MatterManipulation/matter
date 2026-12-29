import { useContext, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { BesideContext } from "./beside.ts";
import { GluonChip } from "./GluonChip.tsx";
import { GluonPeek } from "./GluonPeek.tsx";
import { GluonWays } from "./GluonWays.tsx";
import { HeldItemWays, useHeldItem } from "./held-item.tsx";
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
  // Matter keeps where the focus was, to give it back as beside or large closes.
  const handOff = () => {
    const held = place.current;
    if (held?.contains(document.activeElement)) held.focus({ preventScroll: true });
  };
  if (card)
    return (
      <li ref={place} tabIndex={holds} className="matter-gluon-item" data-open {...marks}>
        <div className="matter-gluon-card">
          <div className="matter-gluon-card-head">
            <GluonChip gluon={gluon} item={item} icon={icon} />
            {item.drawable && (
              <span className="matter-gluon-ways">
                <GluonWays
                  gluon={gluon}
                  title={item.title}
                  size="xs"
                  className="matter-gluon-way"
                  beside={
                    beside &&
                    (() => {
                      handOff();
                      beside.open(gluon);
                    })
                  }
                  large={
                    large &&
                    (() => {
                      handOff();
                      large.open(gluon);
                    })
                  }
                  open={() => host.open(gluon)}
                />
              </span>
            )}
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
