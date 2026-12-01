import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, ModalBackdrop, ModalPanel, ProblemNotice } from "@matter/ui";
import { type ReactNode, useEffect, useEffectEvent, useId, useState } from "react";
import type { DesktopBridge } from "../../../sdk/desktop.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import { connectionsAtom } from "../../shell/registry.tsx";
import { PairingCode } from "../PairingCode.tsx";
import { useCopy } from "./copy.tsx";

/** What the code's place holds once its link is over: an address of nothing. */
const ENDED_CODE = "matter:ended";

/**
 * A pairing sheet, drawn only once the page's own computer (`here`), whose
 * tools would take a picture or read of this window, has said it guards
 * them (`devices.sheet`), whichever computer's link the sheet holds; told
 * again only after the sheet has left the page. A page with no computer of
 * its own, a phone's, is pictured by no computer's tools: it draws at once.
 */
export function Guarded({
  children,
  onRefused,
}: {
  children: ReactNode;
  onRefused(why: Problem): void;
}) {
  const own = useAtomValue(connectionsAtom).here?.matter.devices;
  const [guarded, setGuarded] = useState(own === undefined);
  const refuse = useEffectEvent(onRefused);
  useEffect(() => {
    if (!own) return;
    const sheet = crypto.randomUUID();
    let gone = false;
    const shown = own.sheet(sheet, true);
    shown.then(
      () => gone || setGuarded(true),
      (cause: unknown) => gone || refuse(problemOf(cause)),
    );
    // In order after its showing: a late answer never leaves it guarded.
    return () => {
      gone = true;
      void shown
        .catch(() => {})
        .then(() => own.sheet(sheet, false))
        .catch((cause: unknown) => {
          console.error("Matter couldn't tell its server a pairing sheet closed:", cause);
        });
    };
  }, [own]);
  return guarded ? children : null;
}

/** Hides this page's own link once nothing of it shows: there is nowhere
 * left to say a failure, so it goes to the page's log; the link stops
 * showing as the page's connection ends all the same. */
export const hideOwn = (devices: DesktopBridge["devices"]) =>
  void devices.hideLink().catch((cause: unknown) => {
    console.error("Matter couldn't hide the link of a page that closed:", cause);
  });

/** The person's link, still good with no sheet of this page showing it,
 * whichever page made it: one quiet line with its time left by main's
 * clock (`until`) and End it, gone at its five minutes. End it waits for
 * main: the line goes as main says the link ended, and a refusal says why
 * under it. */
export function LinkLeft({ until, end }: { until: number; end(): Promise<void> }) {
  const left = until - useSeconds();
  const [ending, setEnding] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  if (left <= 0) return null;
  const endIt = () => {
    setEnding(true);
    setProblem(undefined);
    end()
      .catch((cause: unknown) => setProblem(problemOf(cause)))
      .finally(() => setEnding(false));
  };
  return (
    <div className="devices-link-left">
      <p className="devices-link-left-line">
        A pairing link is good for {clock(left)} more.
        <Button variant="link" busy={ending} onClick={endIt}>
          End it
        </Button>
      </p>
      {problem && <ProblemNotice problem={problem} />}
    </div>
  );
}

/** Minutes and seconds, as a clock shows them. */
const clock = (ms: number) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The time now, a second at a time, while the sheet is open. */
function useSeconds() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return now;
}

/** The link that pairs the next device, as a QR code, with the time it has
 * left, under `title`: Pair a phone, a computer's own switch, or an agent's
 * ask. The person's own (`own`) shows its text and Copy link, and at its end
 * says so in place and offers a new one; one Matter's agent asked for shows
 * the code alone, with nothing to copy, and only Done. */
export function PairingSheet({
  title,
  link,
  until,
  own,
  onClose,
}: {
  title: string;
  link: string;
  /** When it stops working, by this page's clock. */
  until: number;
  own?: { making: boolean; onNew(): void };
  onClose(): void;
}) {
  const heading = useId();
  const { copied, copy } = useCopy(link);
  const left = until - useSeconds();
  const live = left > 0;
  const hash = link.indexOf("#");
  return (
    <ModalBackdrop onClose={onClose} label={`Close ${title}`}>
      <ModalPanel width="narrow" className="pairing-sheet" aria-labelledby={heading}>
        <h2 id={heading} className="pairing-sheet-title">
          {title}
        </h2>
        {/* Once the five minutes are over, that is what it says, in the
            instruction's place: nothing left here can be scanned. */}
        <p className="pairing-sheet-line">
          {!live
            ? "This link's five minutes are over."
            : own
              ? "Scan the code with your own device, or open the link in Matter on it. Don't send it to anyone: whoever opens it can use Matter as you."
              : "Scan it with your own device. Matter's agent never needs this code."}
        </p>
        <div className="pairing-sheet-link-part" data-ended={live ? undefined : ""}>
          {/* Over, nothing of the link stays in the page; the sheet stays
              guarded until it closes. A code of no address keeps its place. */}
          <PairingCode link={live ? link : ENDED_CODE} />
          {/* It breaks before its token where a line can't hold it whole. */}
          {own && (
            <p className="pairing-sheet-link">
              {live ? (
                <>
                  {link.slice(0, hash)}
                  <wbr />
                  {link.slice(hash)}
                </>
              ) : (
                "\u00a0"
              )}
            </p>
          )}
        </div>
        {/* Its clock's line keeps its room once it is over, so nothing moves. */}
        <p className="pairing-sheet-line">{live && `Works once, for ${clock(left)} more.`}</p>
        <div className="pairing-sheet-actions">
          {own &&
            (live ? (
              <Button variant="ghost" onClick={copy}>
                {copied ? "Copied" : "Copy link"}
              </Button>
            ) : (
              <Button variant="primary" busy={own.making} onClick={own.onNew}>
                {own.making ? "Making a link…" : "New link"}
              </Button>
            ))}
          <Button variant={live || !own ? "primary" : "ghost"} onClick={onClose}>
            Done
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
