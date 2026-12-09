import { useAtom } from "@effect/atom-react/Hooks";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DesktopBridge } from "../../../sdk/desktop.ts";
import { type DevicesReach, PAIRING_LINK_MS } from "../../../sdk/devices.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import { askedLinkAtom } from "../../shell/devices.ts";
import { Guarded, hideOwn, LinkLeft, PairingSheet } from "./PairingSheet.tsx";

/** What an agent's ask's sheet is titled: it may pair a phone or a computer. */
const ASKED_TITLE = "Pair a device";

/**
 * The pairing links a page of computer `computer` shows: the person's own,
 * asked by a press (`pair`, titled by what asked it: Pair a phone, or a
 * computer's own switch), and one Matter's agent asked the person to pair
 * with, of this computer's making, whose sheet shows over the page's own.
 * Closing a sheet only hides its link: it still works, for its five
 * minutes, and `linkLeft` says so; closing the agent's ends its link.
 * Leaving the page (Settings closed, another page chosen) hides its own,
 * one that arrives after it left too, and ends the agent's. A failure is
 * said through `onProblem`; one that Tailscale changed since the page read
 * it (`read`) is the card's step instead.
 */
export function usePairingLink({
  computer,
  devices,
  until,
  read,
  onProblem,
}: {
  computer: string;
  devices: DesktopBridge["devices"];
  /** When the person's link stops working, by this page's clock; null while there is none. */
  until: number | null;
  read(): Promise<DevicesReach | { problem: Problem }>;
  onProblem(problem: Problem | undefined): void;
}): { pair(title: string): void; asking: boolean; sheets: ReactNode; linkLeft: ReactNode } {
  /** The person's own link this page's sheet shows, and its title, while it does. */
  const [shown, setShown] = useState<{
    readonly link: string;
    readonly title: string;
    readonly at: number;
  }>();
  // A link Matter's agent asked the person to pair with, of this computer's
  // making: its sheet shows over the page's own, whose link it replaced.
  const [askedLink, setAskedLink] = useAtom(askedLinkAtom(computer));
  useEffect(() => {
    if (askedLink) setShown(undefined);
  }, [askedLink]);
  const [asking, setAsking] = useState(false);
  // Whether this page is asking for a link now, for a sheet that stays open.
  const making = useRef(false);
  // A device opened the one link there is, this sheet's or a newer one's:
  // the sheet gives way to the card that asks whether to pair it.
  useEffect(
    () =>
      devices.onLinkSpent(() => {
        // Not while this page asks for a new link in its open sheet: the
        // link gone is the one that sheet replaces.
        if (!making.current) setShown(undefined);
        setAskedLink(undefined);
      }),
    [devices, setAskedLink],
  );
  // Done while a link is being made gives it up: its link is hidden as it
  // arrives, and only then is another asked, so no two of a page's cross.
  const asks = useRef(0);
  const close = () => {
    asks.current += 1;
    setShown(undefined);
    devices.hideLink().catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  // Closing the agent's sheet ends its link: its code no longer works.
  const closeAsked = () => {
    setAskedLink(undefined);
    devices.hideLink().catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  // A sheet this page's own computer couldn't guard isn't drawn: it closes,
  // as Done closes it, and says why.
  const refused = (why: Problem, closeIt: () => void) => {
    closeIt();
    onProblem(why);
  };
  // Whether this page asked for a link, shown or still being made, and
  // whether it has left.
  const asked = useRef(false);
  const left = useRef(false);
  const leaving = useEffectEvent(() => {
    if (asked.current || askedLink) hideOwn(devices);
    if (askedLink) setAskedLink(undefined);
  });
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      leaving();
    };
  }, []);
  const pair = async (title: string) => {
    const mine = ++asks.current;
    making.current = true;
    setAsking(true);
    onProblem(undefined);
    asked.current = true;
    try {
      const link = await devices.link();
      // Hidden as it arrives, it still works: the line says so.
      if (left.current || mine !== asks.current) return hideOwn(devices);
      setShown({ link, title, at: Date.now() });
    } catch (cause) {
      if (mine !== asks.current) return;
      // Tailscale changed since the page read it: the card says its step.
      const after = await read();
      if (mine !== asks.current) return;
      if (!("kind" in after) || after.kind !== "step") onProblem(problemOf(cause));
    } finally {
      making.current = false;
      setAsking(false);
    }
  };
  const sheets = askedLink ? (
    <Guarded key="asked" onRefused={(why) => refused(why, closeAsked)}>
      <PairingSheet
        title={ASKED_TITLE}
        link={askedLink.link}
        until={askedLink.asked + PAIRING_LINK_MS}
        onClose={closeAsked}
      />
    </Guarded>
  ) : (
    shown && (
      <Guarded key="own" onRefused={(why) => refused(why, close)}>
        <PairingSheet
          title={shown.title}
          link={shown.link}
          until={until ?? shown.at + PAIRING_LINK_MS}
          own={{ making: asking, onNew: () => void pair(shown.title) }}
          onClose={close}
        />
      </Guarded>
    )
  );
  const linkLeft = until !== null && !shown && !askedLink && (
    <LinkLeft key={until} until={until} end={() => devices.endLink()} />
  );
  return { pair: (title) => void pair(title), asking, sheets, linkLeft };
}
