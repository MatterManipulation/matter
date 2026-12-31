import { type Asker, useSheets } from "@matter/ui/host";
import {
  type FocusEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { HandNews } from "./hand-card/HandNews.tsx";
import { MarkCardHead } from "./MarkCardHead.tsx";
import { leaveToMark } from "./motion.ts";
import { useUnderSheet } from "./under-sheet.ts";

/** How long news stays while nothing holds it. */
const CARD_MS = 6_000;

/**
 * One line of news on the small bar: a quark's notification, a turn that
 * ended in another conversation, or installs under way. It leaves by itself
 * after a few seconds unless the pointer or the focus is on it, or a sheet
 * over it; × leaves at once. Its owner says what each means. In the hand it is
 * a line over the bar (`HandNews`): a press opens it, a swipe puts it away.
 */
export function NotificationCard({
  label,
  title,
  who,
  about,
  kind = "notification",
  onOpen,
  onDismiss,
  onGone,
  asker = { kind: "matter" },
  name = title,
  act,
  children,
}: {
  /** What it is called where it is only heard. */
  label: string;
  title: string;
  who?: string;
  about?: string | undefined;
  kind?: "notification" | "finished" | "installs";
  onOpen?: () => void;
  onDismiss(): void;
  onGone(): void;
  /** Whose news it is, by its ring in the hand. */
  asker?: Asker;
  /** What it is of, in the hand, where that says more than its title. */
  name?: string;
  /** Its round act in the hand. */
  act?: ReactNode;
  /** A button of its own, before Open. */
  children?: ReactNode;
}) {
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const card = useRef<HTMLElement>(null);
  const sheets = useSheets();
  const gone = useEffectEvent(() => (sheets ? onGone() : leaveToMark(card.current, onGone)));
  const covered = useUnderSheet(card);
  const holding = held.pointer || held.focus || covered;
  // Its few seconds start again once it is let go; newer news is a card of
  // its own (keyed by its ID), with its own.
  useEffect(() => {
    if (holding) return;
    const timer = window.setTimeout(() => gone(), CARD_MS);
    return () => window.clearTimeout(timer);
  }, [holding]);
  const line = {
    ref: card,
    "data-kind": kind,
    "aria-label": label,
    onPointerEnter: () => setHeld((now) => ({ ...now, pointer: true })),
    onPointerLeave: () => setHeld((now) => ({ ...now, pointer: false })),
    onFocus: () => setHeld((now) => ({ ...now, focus: true })),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setHeld((now) => ({ ...now, focus: false }));
    },
  };
  if (sheets)
    return (
      <HandNews
        {...line}
        asker={asker}
        title={name}
        says={[who, about].filter(Boolean).join(" · ")}
        onOpen={onOpen}
        onAway={onDismiss}
      >
        {act}
      </HandNews>
    );
  return createPortal(
    <section
      {...line}
      role="status"
      className="mark-card notification-card matter-glass"
      data-matter-overlay=""
    >
      <MarkCardHead
        title={title}
        who={who}
        about={about}
        onOpen={onOpen}
        onAway={() => leaveToMark(card.current, onDismiss)}
        away="Dismiss"
      >
        {children}
      </MarkCardHead>
    </section>,
    document.body,
  );
}
