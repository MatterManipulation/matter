import { useContext, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { useOnScreen } from "../on-screen.ts";
import { GluonCard } from "./GluonCard.tsx";
import { GluonHostContext, useGluonShowings } from "./host.ts";

export interface GluonRowsProps {
  gluons: readonly GluonRef[];
  /** Its accessible name. */
  label: string;
  /** Each card shows its owner's preview under its head; without it, one line each. */
  previews?: boolean;
  /** Without `previews`, each card's chevron shows its preview at a press,
   * as an older answer's cards do. */
  previewOnAsk?: boolean;
}

/**
 * Gluons drawn on their own, as a message or a call's answer carries them:
 * a card each, live as they are now whenever they are read, with nothing to
 * remove or drag. They watch only while on screen, so a long conversation
 * asks its owners only about what the person sees, and keep what they last
 * showed meanwhile.
 */
export function GluonRows({
  gluons,
  label,
  previews = false,
  previewOnAsk = false,
}: GluonRowsProps) {
  const host = useContext(GluonHostContext);
  const [list, setList] = useState<HTMLUListElement | null>(null);
  const showings = useGluonShowings(gluons, useOnScreen(list));
  // Outside Matter's page, as in a quark's own tests, they read by their titles.
  if (!host)
    return (
      <ul className="matter-gluon-rows" aria-label={label}>
        {gluons.map((gluon) => (
          <li key={gluonKey(gluon)}>{gluon.title}</li>
        ))}
      </ul>
    );
  return (
    <ul ref={setList} className="matter-gluons matter-gluon-cards" aria-label={label}>
      {gluons.map((gluon) => {
        const key = gluonKey(gluon);
        return (
          <GluonCard
            key={key}
            gluon={gluon}
            showing={showings.get(key) ?? { state: "opening" }}
            preview={previews}
            previewOnAsk={previewOnAsk}
          />
        );
      })}
    </ul>
  );
}
