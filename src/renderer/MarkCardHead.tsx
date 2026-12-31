import { Button, Tooltip } from "@matter/ui";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Icon } from "../ui/icons.tsx";
import { markSeat } from "./mark-seat.ts";
import { leaveAnswered } from "./motion.ts";

/** The place a card keeps for Matter's mark, which comes to it while the
 * card shows. It tells the page how tall its card is, which small notices
 * keep under (`--notice-top`, waiting.css). */
function MarkSeat({ asks }: { asks: boolean }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const seat = place.current;
    const card = seat?.closest<HTMLElement>("[data-matter-overlay]");
    if (!seat || !card) return;
    markSeat.take(seat);
    const root = document.documentElement.style;
    const measure = () => root.setProperty("--mark-card-height", `${card.offsetHeight + 8}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(card);
    return () => {
      observer?.disconnect();
      if (asks) leaveAnswered(card);
      markSeat.leave(seat);
      if (markSeat.get() === null) root.removeProperty("--mark-card-height");
    };
  }, [asks]);
  return (
    <span
      ref={place}
      className="mark-card-seat"
      data-mark-seat={asks ? "asks" : "tells"}
      aria-hidden="true"
    />
  );
}

/**
 * The one row every card of the small bar starts with: Matter's mark, what it
 * is, whose, since when, how many more wait, Open, which goes to it, and ×,
 * which puts it away. Each card says only what it has. Its title is never
 * cut, nor are who and the buttons: `about` gives way first, ending in "…".
 */
export function MarkCardHead({
  titleId,
  asks = false,
  title,
  who,
  about,
  when,
  more = 0,
  onMore,
  onOpen,
  onAway,
  away = "Put away",
  children,
}: {
  titleId?: string;
  /** Whether it waits for the person, rather than only tells. */
  asks?: boolean;
  title: ReactNode;
  who?: string | undefined;
  /** What follows who: the conversation it is in, or what the news says. */
  about?: string | undefined;
  when?: string;
  /** How many others wait behind this one. */
  more?: number;
  onMore?: (() => void) | undefined;
  onOpen?: (() => void) | undefined;
  onAway?: (() => void) | undefined;
  /** What × says it does. */
  away?: string;
  /** A button of the card's own, before Open. */
  children?: ReactNode;
}) {
  return (
    <div className="mark-card-head">
      <MarkSeat asks={asks} />
      <span className="mark-card-words">
        <h2 id={titleId} className="mark-card-title">
          {title}
        </h2>
        {who && <span className="mark-card-who">{who}</span>}
        {about && (
          <span className="mark-card-about" title={about}>
            {who ? `· ${about}` : about}
          </span>
        )}
      </span>
      {when && <span className="mark-card-when">{when}</span>}
      <span className="mark-card-acts">
        {more > 0 && (
          <Button size="sm" aria-label={`${more} more waiting`} onClick={onMore}>
            {more} more
          </Button>
        )}
        {children}
        {onOpen && (
          <Button size="sm" onClick={onOpen}>
            Open
          </Button>
        )}
        {onAway && (
          <Tooltip label={away}>
            <Button size="sm" variant="ghost" icon={<Icon name="close" />} onClick={onAway} />
          </Tooltip>
        )}
      </span>
    </div>
  );
}
