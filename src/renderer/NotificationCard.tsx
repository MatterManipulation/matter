import { Button, Tooltip } from "@matter/ui";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { MatterSign } from "../ui/conversation/marks.tsx";
import { Icon } from "../ui/icons.tsx";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { MarkCardRow } from "./MarkCardRow.tsx";
import { leaveToMark } from "./motion.ts";
import { useToastClearance } from "./toast-clearance.ts";

/** How long a notification's card stays while nothing holds it. */
const CARD_MS = 6_000;

/**
 * What arrived while Matter was in front, on a glass card hanging from
 * Matter's mark, `top` pixels down: who it is from, what it says, Open and
 * Dismiss. A quark's notification, or a turn that ended in another
 * conversation. It goes after a few seconds unless the pointer or the focus
 * is on it; its owner says what Dismiss and going by itself mean. Consent
 * supplies its own answers and stays until answered or put away.
 */
export function NotificationCard({
  from,
  title,
  body,
  kind = "notification",
  iconUrl,
  top,
  onOpen,
  onDismiss,
  onGone,
  actions,
  label,
  steps,
  ref,
}: {
  from: string;
  title: string;
  body?: string | undefined;
  kind?: "notification" | "finished";
  iconUrl: string | undefined;
  top: number;
  label?: string;
  steps?: ReactNode;
  /** The card, for an owner whose own answers put it away (`leaveToMark`). */
  ref?: RefObject<HTMLElement | null>;
} & (
  | {
      onOpen(): void;
      onDismiss(): void;
      onGone(): void;
      actions?: never;
    }
  | {
      actions: ReactNode;
      onOpen?: never;
      onDismiss?: never;
      onGone?: never;
    }
)) {
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const own = useRef<HTMLElement>(null);
  const card = ref ?? own;
  useToastClearance(card, Boolean(actions), top);
  // Going by itself or dismissed, it goes back into the mark it hung from.
  const gone = useEffectEvent(() => leaveToMark(card.current, () => onGone?.()));
  const holding = held.pointer || held.focus;
  const timed = onGone !== undefined;
  // Its few seconds start again once it is let go; a newer notification is a
  // card of its own (keyed by its ID), with its own.
  useEffect(() => {
    if (holding || !timed) return;
    const timer = window.setTimeout(() => gone(), CARD_MS);
    return () => window.clearTimeout(timer);
  }, [holding, timed]);
  return createPortal(
    <section
      ref={card}
      role="status"
      data-kind={kind}
      aria-label={label ?? `${from}: ${title}`}
      className={`notification-card matter-glass${actions ? "" : " waiting-line"}`}
      data-matter-overlay=""
      data-asks={actions ? "" : undefined}
      style={{ "--waiting-top": `${top}px` } as CSSProperties}
      onPointerEnter={() => setHeld((now) => ({ ...now, pointer: true }))}
      onPointerLeave={() => setHeld((now) => ({ ...now, pointer: false }))}
      onFocus={() => setHeld((now) => ({ ...now, focus: true }))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setHeld((now) => ({ ...now, focus: false }));
      }}
    >
      {actions ? (
        <>
          <span className="waiting-who">
            {iconUrl ? <QuarkIcon url={iconUrl} /> : <MatterSign />}
            {from}
            {steps}
          </span>
          <p className="waiting-title">{title}</p>
          {body && <p className="waiting-body">{body}</p>}
          {actions}
        </>
      ) : (
        <MarkCardRow
          icon={iconUrl ? <QuarkIcon url={iconUrl} /> : <MatterSign />}
          title={<span>{kind === "finished" ? from : `${from} · ${title}`}</span>}
          body={kind === "finished" ? title : body}
        >
          <Button size="sm" variant="primary" onClick={onOpen}>
            Open
          </Button>
          <Tooltip label="Dismiss">
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon name="close" />}
              onClick={() => leaveToMark(card.current, () => onDismiss?.())}
            />
          </Tooltip>
        </MarkCardRow>
      )}
    </section>,
    document.body,
  );
}
