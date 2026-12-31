import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MarkCardHead } from "./MarkCardHead.tsx";
import { leaveToMark } from "./motion.ts";
import { useUnderSheet } from "./under-sheet.ts";

/** How long news stays while nothing holds it. */
const CARD_MS = 6_000;

/**
 * One line of news on the small bar: a quark's notification, a turn that
 * ended in another conversation, or installs under way. It leaves by itself
 * after a few seconds unless the pointer or the focus is on it, or a sheet
 * over it; × leaves at once. Its owner says what each means.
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
  /** A button of its own, before Open. */
  children?: ReactNode;
}) {
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const card = useRef<HTMLElement>(null);
  const gone = useEffectEvent(() => leaveToMark(card.current, onGone));
  const covered = useUnderSheet(card);
  const holding = held.pointer || held.focus || covered;
  // Its few seconds start again once it is let go; newer news is a card of
  // its own (keyed by its ID), with its own.
  useEffect(() => {
    if (holding) return;
    const timer = window.setTimeout(() => gone(), CARD_MS);
    return () => window.clearTimeout(timer);
  }, [holding]);
  return createPortal(
    <section
      ref={card}
      role="status"
      data-kind={kind}
      aria-label={label}
      className="mark-card notification-card matter-glass"
      data-matter-overlay=""
      onPointerEnter={() => setHeld((now) => ({ ...now, pointer: true }))}
      onPointerLeave={() => setHeld((now) => ({ ...now, pointer: false }))}
      onFocus={() => setHeld((now) => ({ ...now, focus: true }))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setHeld((now) => ({ ...now, focus: false }));
      }}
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
