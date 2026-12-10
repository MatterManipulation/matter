import { ComputerMark, StatusDot, Tooltip } from "@matter/ui";
import {
  ComputerGlyph,
  type WindowFrame as Frame,
  findOwner,
  isInert,
  type LeadRow,
  type MenuRow,
  runFind,
  type WindowActs,
} from "@matter/ui/host";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "../ui/icons.tsx";
import { WorkingDots } from "../ui/waiting.tsx";
import {
  type AwayDisplay,
  AwayLiveRegion,
  awayLabel,
  checkBesideName,
  trimDots,
  useAwayStatus,
} from "./AwayWindow.tsx";
import type { ComputerChoice } from "./HeadParts.tsx";
import { statusColor } from "./matter-status.tsx";
import type { SpansLine } from "./spans-line.ts";
import { DIALOG, WindowSheet } from "./WindowSheet.tsx";
import type { WindowTitle } from "./window-places.ts";

/** A side of the window, as its frame shows and hides it. */
interface Side {
  readonly present: boolean;
  readonly shut: boolean;
  readonly showOrHide: () => void;
}

const sideWords = (side: Side, name: string) => `${side.shut ? "Show" : "Hide"} ${name}`;

/**
 * A compact window's head: a pill in the title row, beside the mark. It says
 * the thing the window shows (its place, else its quark) and its computer by
 * its icon. Before a place, the quark's name where both fit whole (its icon
 * stands there wherever the name doesn't: a place called "Home" is never
 * Matter's), with the list's glyph before them, or Back's arrow where its view
 * names a parent, and a dot at its end while a lead act waits for the person
 * or is at work. A press on it opens the sheet: the name whole, then the
 * view's acts, its sides and Find, the conversation's computers, About and
 * Close window.
 */
const NO_AWAY: AwayDisplay = { status: null, leaving: false, active: null };

interface WindowPillProps {
  title: string;
  parts: WindowTitle;
  /** The window's icon, drawn: before a place, and where nothing else leads. */
  icon: ReactNode;
  /** Matter's conversation's: its computers, while there is a choice. */
  computer: ComputerChoice | undefined;
  sidebar: Side;
  endPanel: Side;
  back: { label: string; onBack: () => void } | undefined;
  acts: WindowActs;
  /** Its docks' lead acts, which are pressed there. */
  docked: readonly LeadRow[];
  /** That an agent records the window, and its Stop. */
  recording: ReactNode;
  /** The window, whose conversation Find searches. */
  glass: RefObject<HTMLElement | null>;
  /** The window's frame: the sheet is drawn in its layer. */
  frame: Frame;
  /** Computer shown by this window when not this device's own (for in-pill away status). */
  awayComputer?: string | undefined;
  /** Multi-computer quark status line, folded into the pill when present. */
  spans?: SpansLine | null | undefined;
  onOpenSpans?: ((computer: string) => void) | undefined;
  onAbout: (() => void) | undefined;
  onClose: () => void;
}

export function WindowPill(props: WindowPillProps) {
  return props.awayComputer !== undefined ? (
    <WindowPillWithAway {...props} awayComputer={props.awayComputer} />
  ) : (
    <WindowPillView {...props} away={NO_AWAY} remote={false} />
  );
}

function WindowPillWithAway(props: WindowPillProps & { awayComputer: string }) {
  const away = useAwayStatus(props.awayComputer);
  return <WindowPillView {...props} away={away} remote />;
}

function WindowPillView({
  title,
  parts,
  icon,
  computer,
  sidebar,
  endPanel,
  back,
  acts,
  docked,
  recording,
  glass,
  frame,
  away,
  remote,
  spans,
  onOpenSpans,
  onAbout,
  onClose,
}: WindowPillProps & { away: AwayDisplay; remote: boolean }) {
  const pill = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ byKeys: boolean }>();
  const { status: awayStatus, leaving: awayLeaving, active: activeAway } = away;
  const words = parts.place ?? parts.quark;
  const on = parts.computer;
  const lead = back ? (
    <Tooltip label={back.label}>
      <button
        type="button"
        className="window-pill-lead floating-window-back"
        aria-label={back.label}
        onClick={back.onBack}
      >
        <Icon name="chevronLeft" />
      </button>
    </Tooltip>
  ) : (
    sidebar.present && (
      <Tooltip label={sideWords(sidebar, "sidebar")}>
        <button
          type="button"
          className="window-pill-lead floating-window-sidebar"
          aria-label={sideWords(sidebar, "sidebar")}
          onClick={sidebar.showOrHide}
        >
          <Icon name="sidebar" />
        </button>
      </Tooltip>
    )
  );
  // The conversation drawn in the window in front, under the sheet, which hides its body.
  const conversation = open ? findOwner(null, frame.dialogs?.body) : undefined;
  // Under a dialog of the window's, the page's acts are out of reach as the page is.
  const covered = open && frame.dialogs?.layer.querySelector(`:scope > ${DIALOG}`);
  const reach = (list: readonly MenuRow[]): readonly MenuRow[] =>
    covered ? list.map((act) => ({ ...act, disabled: act.disabled || true })) : list;
  const actions = reach(acts.actions);
  const more = acts.more.filter((group) => group.length > 0).map(reach);
  const own: MenuRow[] = [
    // The list's glyph has given its place to Back.
    ...(back && sidebar.present
      ? [
          {
            label: sideWords(sidebar, "sidebar"),
            icon: "sidebar" as const,
            onSelect: sidebar.showOrHide,
          },
        ]
      : []),
    ...(endPanel.present
      ? [
          {
            label: sideWords(endPanel, "right panel"),
            icon: "endPanel" as const,
            onSelect: endPanel.showOrHide,
          },
        ]
      : []),
    ...(conversation && glass.current?.contains(conversation)
      ? [
          {
            label: "Find in the conversation",
            icon: "search" as const,
            onSelect: () => runFind(conversation),
          },
        ]
      : []),
  ];
  const groups: (readonly MenuRow[])[] = [
    ...(activeAway && !activeAway.waits && !activeAway.tryingNow && activeAway.tryNow
      ? [
          [
            {
              label: "Try now",
              icon: "restart" as const,
              onSelect: activeAway.tryNow,
            },
          ],
        ]
      : []),
    ...(spans?.reload || (spans?.opens.length && onOpenSpans)
      ? [
          [
            ...(spans.reload
              ? [{ label: "Reload", icon: "restart" as const, onSelect: spans.reload }]
              : []),
            ...(onOpenSpans
              ? spans.opens.map(({ computer: id, name }) => ({
                  label: `Open on ${name}`,
                  onSelect: () => onOpenSpans(id),
                }))
              : []),
          ],
        ]
      : []),
    reach(acts.lead ? [acts.lead] : []),
    ...(more.length > 0 ? [actions, ...more, own] : [[...actions, ...own]]),
    (computer?.options ?? []).map((option) => ({
      kind: "choice",
      label: option.label,
      detail: option.here ? "This computer" : undefined,
      checked: option.value === computer?.value,
      onSelect: () => computer?.onChange(option.value),
    })),
    [
      ...(onAbout ? [{ label: "About this quark", icon: "help" as const, onSelect: onAbout }] : []),
      { label: "Close window", icon: "close", onSelect: onClose },
    ],
  ];
  const leads = [...(acts.lead ? [acts.lead] : []), ...docked];
  const working = leads.find((act) => "busy" in act && act.busy);
  const waits = working ?? leads.find((act) => act.waiting && !isInert(act));
  const second = [parts.place && parts.quark, on?.name].filter(Boolean).join(" · ");
  const pillAwayKind = awayStatus
    ? awayStatus.waits
      ? awayStatus.standing === "connecting"
        ? "connecting"
        : "reconnecting"
      : "unreachable"
    : spans
      ? "spans"
      : undefined;
  const pillAwayLabel = awayStatus
    ? awayLabel(awayStatus, Boolean(on))
    : spans
      ? trimDots(spans.words)
      : undefined;
  const [dotOnly, setDotOnly] = useState(false);
  const pillWrapRef = useRef<HTMLDivElement>(null);
  const placeRef = useRef<HTMLSpanElement>(null);
  const awayRef = useRef<HTMLSpanElement>(null);
  const fullAwayWidthRef = useRef(0);
  const hasPillAway = Boolean(pillAwayKind && pillAwayLabel);
  const hasTry = Boolean(awayStatus && !awayStatus.waits && awayStatus.tryNow);
  useLayoutEffect(() => {
    if (!hasPillAway) {
      setDotOnly(false);
      return;
    }
    const wrap = pillWrapRef.current;
    const titleEl = pill.current;
    const place = placeRef.current;
    const awayEl = awayRef.current;
    if (!wrap || !titleEl || !place || !awayEl) return;
    const measure = () => {
      const natural = place.scrollWidth;
      const visible = place.clientWidth;
      if (natural <= 0) return;
      const titleOverflows = titleEl.scrollWidth > titleEl.clientWidth + 0.5;
      const currentAway = awayEl.getBoundingClientRect().width;
      const prev = awayEl.previousElementSibling;
      const slack = prev
        ? Math.max(0, awayEl.getBoundingClientRect().left - prev.getBoundingClientRect().right - 6)
        : 0;
      if (!dotOnly) {
        if (currentAway > 0) fullAwayWidthRef.current = currentAway;
        // Shrink status to its dot/marks whenever the title button would overflow
        // or the quark/place name loses more than half its room.
        if (titleOverflows || visible < Math.min(natural, Math.max(natural * 0.5, 64))) {
          setDotOnly(true);
        }
      } else {
        const needed = Math.max(0, fullAwayWidthRef.current - currentAway);
        const header = wrap.parentElement;
        const headerRoom =
          !remote && header
            ? Math.max(0, header.clientWidth - wrap.getBoundingClientRect().width - 72)
            : 0;
        const available = slack + headerRoom - needed;
        if (
          !titleOverflows &&
          available >= 10 &&
          visible + Math.max(0, available) >= Math.min(natural, Math.max(natural * 0.55, 72))
        ) {
          setDotOnly(false);
        }
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    observer.observe(titleEl);
    if (wrap.parentElement) observer.observe(wrap.parentElement);
    return () => observer.disconnect();
  }, [hasPillAway, dotOnly, words, parts.quark, on?.name, pillAwayLabel, hasTry, remote]);
  const sheetAdvice = activeAway ? checkBesideName(activeAway.check, activeAway.name) : undefined;
  const sheetAwayLine = activeAway
    ? on
      ? `${awayLabel(activeAway, true)}.${sheetAdvice ? ` ${sheetAdvice}` : ""}`
      : `${activeAway.said}${sheetAdvice ? ` ${sheetAdvice}` : ""}`
    : undefined;
  return (
    <div
      ref={pillWrapRef}
      className="window-pill"
      data-remote={remote ? "" : undefined}
      data-away={!awayLeaving ? pillAwayKind : undefined}
    >
      <AwayLiveRegion active={activeAway} spans={spans} />
      {lead}
      <button
        ref={pill}
        type="button"
        className="window-pill-title"
        aria-label={`More for ${title}`}
        aria-description={working ? `Working: ${working.label}` : waits?.label}
        aria-haspopup="menu"
        aria-expanded={open !== undefined}
        onClick={(event) => setOpen(open ? undefined : { byKeys: event.detail === 0 })}
      >
        {(!lead || parts.place) && icon}
        <span className="window-pill-words">
          {parts.place && (
            <span className="window-pill-quark">
              {parts.quark}
              <span className="window-title-dot"> · </span>
            </span>
          )}
          <span ref={placeRef} className="window-pill-place">
            {words}
          </span>
        </span>
        {on &&
          (on.icon ? (
            <ComputerMark computer={{ name: on.name, icon: on.icon }} />
          ) : (
            <span className="window-pill-computer">{on.name}</span>
          ))}
        {pillAwayKind && pillAwayLabel && (
          <span
            ref={awayRef}
            className="window-pill-away"
            data-away-status=""
            data-state={pillAwayKind}
            data-dot-only={dotOnly ? "" : undefined}
            data-leaving={awayLeaving ? "" : undefined}
            aria-hidden={awayLeaving || undefined}
          >
            {pillAwayKind === "reconnecting" || pillAwayKind === "connecting" ? (
              <>
                <span className="window-pill-away-text">{pillAwayLabel}</span>
                <WorkingDots />
              </>
            ) : (
              <>
                <StatusDot
                  size="sm"
                  style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
                />
                <span className="window-pill-away-text">{pillAwayLabel}</span>
              </>
            )}
          </span>
        )}
        {/* What the press opens: the window's acts, as a menu's chevron says. */}
        <Icon name="chevronDown" className="window-pill-chevron" />
        {waits && (
          <span
            className="window-pill-dot"
            data-busy={waits === working || undefined}
            aria-hidden="true"
          />
        )}
      </button>
      {awayStatus && !awayStatus.waits && awayStatus.tryNow && (
        <button
          type="button"
          className="window-pill-try"
          aria-label={`Try ${awayStatus.name} now`}
          aria-busy={awayStatus.tryingNow || undefined}
          aria-disabled={awayStatus.tryingNow || undefined}
          data-leaving={awayLeaving ? "" : undefined}
          aria-hidden={awayLeaving || undefined}
          tabIndex={awayLeaving ? -1 : undefined}
          onClick={() => {
            if (!awayLeaving && !awayStatus.tryingNow) awayStatus.tryNow?.();
          }}
        >
          <span className="away-try-label" aria-hidden={awayStatus.tryingNow || undefined}>
            Try now
          </span>
          {awayStatus.tryingNow && (
            <span className="away-try-dots">
              <WorkingDots />
            </span>
          )}
        </button>
      )}
      {recording}
      {open && (
        <WindowSheet
          label={`More for ${title}`}
          head={
            <div className="window-sheet-head" role="presentation">
              <span className="window-sheet-name">{words}</span>
              {second && (
                <span className="window-sheet-second">
                  {on?.icon && <ComputerGlyph icon={on.icon} />}
                  {second}
                </span>
              )}
              {sheetAwayLine && <span className="window-sheet-away">{sheetAwayLine}</span>}
              {!activeAway && spans && <span className="window-sheet-away">{spans.words}</span>}
            </div>
          }
          groups={groups}
          frame={frame}
          pill={pill.current}
          byKeys={open.byKeys}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
  );
}
