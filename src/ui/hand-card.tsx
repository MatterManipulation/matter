// The parts of a card at the foot of the page in the hand, which Matter's own
// cards (renderer/hand-card) and the kit's confirm (`ConfirmModal`) share: who
// asks and two circles, always in the same place, under the thing itself.
import { type KeyboardEventHandler, type ReactNode, useEffect, useRef } from "react";
import { AgentIcon } from "./AgentIcon.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { QuarkIcon } from "./QuarkIcon.tsx";
import { showField } from "./sheet-motion.ts";

/** Whose card it is, as its ring draws it: an agent by its own mark, a quark
 * by its icon in its colour, else Matter's sign. */
export type Asker =
  | { readonly kind: "agent"; readonly engine: Parameters<typeof AgentIcon>[0]["engine"] }
  | { readonly kind: "quark"; readonly icon: string; readonly hue?: string }
  | { readonly kind: "matter" };

/** What a card wants, by its ring's colour: an agent's permission, an answer,
 * or nothing an agent waits on. */
export type Wants = "permission" | "answer" | "none";

/** The longest words a card's foot says under its name, a wide letter (Chinese,
 * Japanese, Korean) as two; longer ones stand over it. */
const FOOT_WORDS_MAX = 60;
const WIDE = /[\u2e80-\uffff]/g;
export const fitsFoot = (words: string): boolean =>
  words.replace(WIDE, "xx").length <= FOOT_WORDS_MAX && !words.includes("\n");

export function AskerRing({ asker, wants }: { asker: Asker; wants: Wants }) {
  return (
    <span
      className="hand-card-ring"
      data-wants={wants}
      style={asker.kind === "quark" && asker.hue ? { color: asker.hue } : undefined}
      aria-hidden="true"
    >
      {asker.kind === "agent" ? (
        <AgentIcon engine={asker.engine} size="md" />
      ) : asker.kind === "quark" ? (
        <QuarkIcon url={asker.icon} />
      ) : (
        <Icon name="matter" />
      )}
    </span>
  );
}

/** A round answer at a card's foot. `dim`, it can't be given yet, and shows it;
 * `held`, it only waits its moment (`useArmed`), and doesn't. */
export function Circle({
  icon,
  label,
  tone,
  dim = false,
  held = false,
  first = false,
  onPress,
  onKeyDown,
}: {
  icon: IconName;
  label: string;
  tone?: "yes" | "danger" | undefined;
  dim?: boolean;
  held?: boolean;
  /** Where a dialog's focus starts. */
  first?: boolean;
  onPress(): void;
  onKeyDown?: KeyboardEventHandler | undefined;
}) {
  return (
    <button
      type="button"
      className="hand-card-circle"
      data-tone={tone}
      data-dim={dim || undefined}
      data-modal-initial-focus={first ? "" : undefined}
      aria-label={label}
      aria-disabled={dim || held || undefined}
      onKeyDown={onKeyDown}
      onClick={() => {
        if (!dim && !held) onPress();
      }}
    >
      <Icon name={icon} />
    </button>
  );
}

/** ✓, or for what deletes, a bin; red where it is dangerous. */
export const doing = (label: string, danger: boolean | undefined) =>
  ({
    label,
    icon: danger && /^delete\b/i.test(label) ? "delete" : "check",
    tone: danger ? "danger" : "yes",
  }) as const;

/** A card's foot: who asks, the name of what it is about over what is asked in
 * few words, and the circles (`children`). A press on the name opens it, where
 * there is something to open. A name that is itself what is asked (`whole`) is
 * never cut. */
export function HandCardFoot({
  asker,
  wants,
  title,
  titleId,
  whole = false,
  says,
  saysId,
  onOpen,
  arrow = true,
  children,
}: {
  asker?: Asker | undefined;
  wants: Wants;
  title: string;
  titleId?: string;
  whole?: boolean;
  says?: ReactNode;
  saysId?: string | undefined;
  onOpen?: (() => void) | undefined;
  /** Whether its name says by an arrow that it opens: a line of news needs none. */
  arrow?: boolean;
  children?: ReactNode;
}) {
  const words = (
    <>
      {asker && <AskerRing asker={asker} wants={wants} />}
      <span className="hand-card-words">
        <span className="hand-card-name" data-whole={whole || undefined}>
          <span id={titleId}>{title}</span>
          {onOpen && arrow && <Icon name="chevronRight" />}
        </span>
        {says && (
          <span id={saysId} className="hand-card-says" data-wants={wants}>
            {says}
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className="hand-card-foot">
      {onOpen ? (
        <button
          type="button"
          className="hand-card-who"
          aria-label={`Open ${title}`}
          onClick={onOpen}
        >
          {words}
        </button>
      ) : (
        <div className="hand-card-who">{words}</div>
      )}
      {children}
    </div>
  );
}

/** What a card is about, over its foot: it scrolls there, the foot staying, and
 * the field typed in stays in sight. A phone turned with its keyboard up lays
 * the page out more than once, the last time with no word of it to the page:
 * its own size tells. */
export function HandCardThing({ children }: { children: ReactNode }) {
  const thing = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const it = thing.current;
    if (!it || typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(() => showField(it));
    sized.observe(it);
    return () => sized.disconnect();
  }, []);
  return (
    <div ref={thing} className="hand-card-thing">
      {children}
    </div>
  );
}

/** What bears on the answer itself, right over the foot, where nothing scrolls
 * it away: how far ✓ goes, or that an answer didn't go. */
export const HandCardNote = ({
  trouble,
  children,
}: {
  trouble?: "alert" | "status";
  children: ReactNode;
}) => (
  <p className="hand-card-note" data-trouble={trouble && ""} role={trouble}>
    {children}
  </p>
);

/** An answer that does more than this once: it lasts, reaches further, or something comes of it. */
const FURTHER = /\b(always|never|block|anyway|and|try again|until|for (this|the))\b/i;
/** `label` where it says more than yes or no. */
export const further = (label: string): string | undefined =>
  FURTHER.test(label) ? label : undefined;

/** What ✓ and ✕ do, where that is more than yes and no: a circle shows neither. */
export function HandCardMeans({ yes, no }: { yes?: string | undefined; no?: string | undefined }) {
  const means = [yes && `✓ ${yes}`, no && `✕ ${no}`].filter(Boolean);
  return means.length > 0 && <HandCardNote>{means.join(" · ")}</HandCardNote>;
}

/** An answer more, a plain row over the foot. */
export function HandCardRow({
  held,
  onPress,
  onKeyDown,
  children,
}: {
  held: boolean;
  onPress(): void;
  onKeyDown?: KeyboardEventHandler | undefined;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="hand-card-row"
      aria-disabled={held || undefined}
      onKeyDown={onKeyDown}
      onClick={() => {
        if (!held) onPress();
      }}
    >
      {children}
    </button>
  );
}
