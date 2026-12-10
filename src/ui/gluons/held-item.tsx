import { useContext, useState, useSyncExternalStore } from "react";
import type { GluonRef } from "../../sdk/gluons.ts";
import { standingWords } from "../../sdk/quark-standing.ts";
import { QuarkIcon } from "../QuarkIcon.tsx";
import { GluonHostContext } from "./host.ts";
import type { GluonShowing } from "./showing.ts";

type Live = Extract<GluonShowing, { state: "live" }>;

const OPENING: GluonShowing = { state: "opening" };

/**
 * One held item as Matter draws it anywhere, a list's row or a
 * conversation's card: where it stands, its name and state in its owner's
 * words now, and whether the owner's box shows under it while `open`. What
 * it said while live it keeps through its quark starting again, so a
 * restart moves nothing; a box drawn for the live item stays when the item
 * goes or fails, so what the person was doing in it isn't lost, and one
 * that went before it was ever drawn live never opens.
 */
export function useHeldItem(gluon: GluonRef, heard: GluonShowing, open: boolean) {
  // The failure Try again answered: it shows asking until its watch says more.
  const [retried, setRetried] = useState<GluonShowing>();
  // The owner's box was drawn for the item while it was live, and is open still.
  const [held, setHeld] = useState(false);
  const [said, setSaid] = useState<Live>();
  const showing: GluonShowing = retried === heard ? OPENING : heard;
  const waits = showing.state === "waiting" || showing.state === "opening";
  const live = showing.state === "live" ? showing : waits ? said : undefined;
  if (live !== said) setSaid(live);
  // The box waits through its quark's restart in its place, as a window does.
  const drawable = showing.state === "live" || waits;
  const shown = open && (drawable || (held && stays(showing)));
  const holding = open && (showing.state === "live" || (held && shown));
  if (holding !== held) setHeld(holding);
  return {
    showing,
    title: live?.title ?? gluon.title,
    // An open box says the wait itself; a closed one says it.
    status:
      showing.state === "waiting" && !shown
        ? showing.text
        : live || waits
          ? (live?.status ?? "")
          : statusOf(showing, gluon),
    needsYou: showing.state === "live" && showing.needsYou,
    drawable,
    shown,
    /** Has the owner describe it again, after a failure. */
    retried: () => setRetried(showing),
    retryFailed: () => setRetried(undefined),
  };
}

/** One held item as `useHeldItem` reads it. */
export type HeldItem = ReturnType<typeof useHeldItem>;

/** What the person can do about an item that isn't live: the failure's way
 * out under its words, Try again, or Turn on its quark. */
export function HeldItemWays({
  gluon,
  item,
}: {
  gluon: GluonRef;
  item: ReturnType<typeof useHeldItem>;
}) {
  const host = useContext(GluonHostContext);
  const [turning, setTurning] = useState(false);
  const { showing } = item;
  if (!host) return null;
  return (
    <>
      {(showing.state === "failed" || showing.state === "unwatched") && showing.guidance && (
        <p className="matter-gluon-guidance">{showing.guidance}</p>
      )}
      {showing.state === "failed" && (
        <button
          type="button"
          className="matter-gluon-action"
          onClick={() => {
            item.retried();
            void host.retry(gluon).catch(item.retryFailed);
          }}
        >
          Try again
        </button>
      )}
      {showing.state === "off" && (
        <button
          type="button"
          className="matter-gluon-action"
          disabled={turning}
          onClick={() => {
            setTurning(true);
            void host
              .turnOn(gluon.quark)
              .catch(() => {})
              .finally(() => setTurning(false));
          }}
        >
          {turning ? `Turning on ${gluon.quark.title}…` : "Turn on"}
        </button>
      )}
    </>
  );
}

/** The line after an item's name: the owner's words, or why there are none. */
function statusOf(showing: GluonShowing, gluon: GluonRef): string {
  switch (showing.state) {
    case "opening":
      return "";
    case "live":
      return showing.status ?? "";
    case "gone":
      return `No longer in ${gluon.quark.title}`;
    case "failed":
    case "unwatched":
      return showing.message;
    case "off":
      return standingWords.off(gluon.quark.title);
    case "removed":
      return `${gluon.quark.title} was removed`;
    case "waiting":
    case "down":
      return showing.text;
    default:
      return showing satisfies never;
  }
}

/** Whether a box drawn for its live item stays drawn as it comes to say
 * this: its owner still runs, and can show what became of the item. */
function stays(showing: GluonShowing): boolean {
  switch (showing.state) {
    case "gone":
    case "failed":
    case "unwatched":
      return true;
    case "live":
    case "opening":
    case "off":
    case "removed":
    case "waiting":
    case "down":
      return false;
    default:
      return showing satisfies never;
  }
}

const NO_ICONS = () => () => {};

/** `quark`'s icon as the host has it now, drawn again when it changes: a
 * quark updated or turned off shows its new one wherever it already shows. */
export function GluonQuarkIcon({ quark }: { quark: GluonRef["quark"] }) {
  const host = useContext(GluonHostContext);
  const url = useSyncExternalStore(host?.onIcons ?? NO_ICONS, () => host?.iconOf(quark));
  return url ? <QuarkIcon url={url} /> : null;
}
