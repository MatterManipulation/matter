import { useContext, useEffect, useId, useMemo, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { useOnScreen } from "../on-screen.ts";
import { GluonCard } from "./GluonCard.tsx";
import { GluonHostContext, useGluonShowings } from "./host.ts";
import { WaitsContext } from "./waits.ts";

export interface GluonRowsProps {
  gluons: readonly GluonRef[];
  /** Its accessible name. */
  label: string;
  /** Each item opens as a card with its owner's box under it; without it,
   * each is a chip whose peek opens at a press. */
  previews?: boolean;
  /** Installation of the quark whose icon the step above already shows: its
   * items omit their own icon tile. */
  shownQuark?: string;
}

/**
 * Gluons drawn on their own, as a message or a call's answer carries them:
 * chips side by side, or open cards each taking the row, live as they are
 * now whenever they are read, with nothing to remove or drag. They watch
 * only while on screen, so a long conversation asks its owners only about
 * what the person sees, and keep what they last showed meanwhile. Open
 * ones, the newest items, watch off screen too, so an answer arriving below
 * says when it waits; a list whose item last waited goes on watching off
 * screen, so its conversation hears when it is answered elsewhere. While one
 * waits, the list tells its conversation so.
 */
export function GluonRows({ gluons, label, previews = false, shownQuark }: GluonRowsProps) {
  const host = useContext(GluonHostContext);
  const tell = useContext(WaitsContext);
  const id = useId();
  const [list, setList] = useState<HTMLUListElement | null>(null);
  const onScreen = useOnScreen(list);
  const [waited, setWaited] = useState(false);
  const showings = useGluonShowings(gluons, previews || onScreen || waited);
  const waiting = useMemo(
    () =>
      gluons.map(gluonKey).filter((key) => {
        const showing = showings.get(key);
        return showing?.state === "live" && showing.needsYou;
      }),
    [gluons, showings],
  );
  if (waited !== waiting.length > 0) setWaited(waiting.length > 0);
  useEffect(() => {
    if (!tell) return;
    tell(id, list && waiting.length ? { waiting, onScreen, element: list } : undefined);
  }, [tell, id, list, waiting, onScreen]);
  useEffect(() => (tell ? () => tell(id, undefined) : undefined), [tell, id]);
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
    <ul ref={setList} className="matter-gluons matter-gluon-chips" aria-label={label}>
      {gluons.map((gluon) => {
        const key = gluonKey(gluon);
        return (
          <GluonCard
            key={key}
            gluon={gluon}
            showing={showings.get(key) ?? { state: "opening" }}
            open={previews}
            icon={gluon.quark.installation !== shownQuark}
          />
        );
      })}
    </ul>
  );
}
