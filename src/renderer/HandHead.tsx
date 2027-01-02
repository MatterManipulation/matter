import { ComputerMark, StatusDot } from "@matter/ui";
import {
  type WindowFrame as Frame,
  isInert,
  type LeadRow,
  type MenuRow,
  offOf,
  type PageHeads,
  type PageName,
  signOf,
  type WindowActs,
} from "@matter/ui/host";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../ui/icons.tsx";
import { WorkingDots } from "../ui/waiting.tsx";
import { type AwayDisplay, AwayLiveRegion, TryNowWords, useAwayStatus } from "./AwayWindow.tsx";
import { goBack } from "./back.ts";
import type { ComputerChoice } from "./HeadParts.tsx";
import { statusColor } from "./matter-status.tsx";
import type { SpansLine } from "./spans-line.ts";
import { useStill } from "./use-media.ts";
import { WindowSheet } from "./WindowSheet.tsx";
import { awayState, leadState, NO_AWAY, SheetHead, windowGroups } from "./window-menu.tsx";
import type { WindowTitle } from "./window-places.ts";

/** How near a scroller's top is to the head's to be the page's. */
const UNDER_HEAD = 2;

interface HandHeadsProps {
  /** The window's pages, each with a head of its own; one with none has the one. */
  pages: PageHeads | undefined;
  parts: WindowTitle;
  /** The computer the item's place is of, which the list's head leaves out. */
  placeOn: WindowTitle["computer"];
  /** Back's words, where the view is part of another place. */
  back: string | undefined;
  actsOf(page: PageName): WindowActs;
  dockedOf(page: PageName): readonly LeadRow[];
  /** Shows the end panel's page. */
  onEnd: () => void;
  /** Shows the item's page, for a list that may have no way of its own there. */
  onItem: (() => void) | undefined;
  computer: ComputerChoice | undefined;
  recording: ReactNode;
  glass: RefObject<HTMLElement | null>;
  frame: Frame;
  awayComputer: string | undefined;
  spans: SpansLine | null | undefined;
  onOpenSpans: ((computer: string) => void) | undefined;
  onAbout: (() => void) | undefined;
  onOpenWindows: (() => void) | undefined;
  onClose: () => void;
}

/**
 * A window's heads in the hand, one at each page's top and moving with it:
 * where the person is, the way back, at most one glyph, and "…", the sheet of
 * everything else. The list's says the quark's name, large; the item's what it
 * shows. What its computer is at, or can't reach, is a quiet line under that.
 */
export function HandHeads(props: HandHeadsProps) {
  return props.awayComputer === undefined ? (
    <Heads {...props} away={NO_AWAY} />
  ) : (
    <HeadsWithAway {...props} awayComputer={props.awayComputer} />
  );
}

function HeadsWithAway(props: HandHeadsProps & { awayComputer: string }) {
  return <Heads {...props} away={useAwayStatus(props.awayComputer)} />;
}

function Heads({
  pages,
  parts: titled,
  placeOn,
  back,
  actsOf,
  dockedOf,
  onEnd,
  onItem,
  ...shared
}: HandHeadsProps & { away: AwayDisplay }) {
  const { place: _, ...quark } = titled;
  const parts = placeOn ? { ...titled, computer: placeOn } : titled;
  const said = (page: PageName) => ({ acts: actsOf(page), docked: dockedOf(page) });
  const name = parts.place ?? parts.quark;
  return (
    <>
      <AwayLiveRegion active={shared.away.active} spans={shared.spans} />
      {pages ? (
        <>
          {createPortal(
            <HandHead
              {...shared}
              {...said("list")}
              parts={quark}
              item={onItem && { label: name, show: onItem }}
            />,
            pages.list,
          )}
          {createPortal(
            <HandHead
              {...shared}
              {...said("item")}
              parts={parts}
              back={back ?? `Back to ${parts.quark}`}
              end={pages.end && { label: pages.end.label, icon: pages.end.icon, show: onEnd }}
            />,
            pages.item,
          )}
          {pages.end &&
            createPortal(
              <HandHead
                {...shared}
                {...said("end")}
                parts={{ ...parts, place: pages.end.label }}
                back={`Back to ${name}`}
              />,
              pages.end.at,
            )}
        </>
      ) : (
        <HandHead {...shared} {...said("item")} parts={parts} back={back} />
      )}
    </>
  );
}

function HandHead({
  parts,
  back,
  end,
  item,
  acts,
  docked,
  computer,
  recording,
  glass,
  frame,
  away,
  spans,
  onOpenSpans,
  onAbout,
  onOpenWindows,
  onClose,
}: Omit<
  HandHeadsProps,
  "pages" | "placeOn" | "back" | "actsOf" | "dockedOf" | "onEnd" | "onItem" | "awayComputer"
> & {
  away: AwayDisplay;
  /** Where the chevron goes; a page with none is a list, its name large. */
  back?: string | undefined;
  /** The page beside it, whose glyph the head has: its … doesn't list it too. */
  end?: { label: string; icon: IconName; show(): void } | undefined;
  /** The page over it, which its … goes to by the page's own name. */
  item?: { label: string; show(): void } | undefined;
  acts: WindowActs;
  docked: readonly LeadRow[];
}) {
  const head = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ byKeys: boolean }>();
  const toTop = usePageTop(head);
  const name = parts.place ?? parts.quark;
  const { working, waits } = leadState(acts.lead, docked);
  const groups = windowGroups({
    acts,
    own: item ? [{ label: item.label, icon: "chevronRight" as const, onSelect: item.show }] : [],
    open: open !== undefined,
    computer,
    glass,
    frame,
    away: away.active,
    spans,
    onOpenSpans,
    onAbout,
    onOpenWindows,
    onClose,
  });
  const [first] = acts.actions;
  return (
    <div ref={head} className="hand-head" data-large={back === undefined || undefined}>
      {back !== undefined && (
        <button type="button" className="hand-head-control" aria-label={back} onClick={goBack}>
          <Icon name="chevronLeft" />
        </button>
      )}
      <div className="hand-head-words">
        <button type="button" className="hand-head-name" onClick={toTop}>
          <span className="hand-head-title">{name}</span>
          {waits && (
            <span
              className="window-pill-dot"
              data-busy={waits === working || undefined}
              aria-hidden="true"
            />
          )}
        </button>
        <HeadState on={parts.computer} away={away} spans={spans} />
      </div>
      {recording}
      {end ? (
        <button
          type="button"
          className="hand-head-control"
          aria-label={end.label}
          onClick={end.show}
        >
          <Icon name={end.icon} />
        </button>
      ) : (
        back !== undefined && first && <HeadAct act={first} />
      )}
      <button
        ref={more}
        type="button"
        className="hand-head-control"
        aria-label={`More for ${name}`}
        aria-description={working ? `Working: ${working.label}` : waits?.label}
        aria-haspopup="menu"
        aria-expanded={open !== undefined}
        onClick={(event) => setOpen(open ? undefined : { byKeys: event.detail === 0 })}
      >
        <Icon name="more" />
      </button>
      {open && (
        <WindowSheet
          label={`More for ${name}`}
          head={<SheetHead parts={parts} away={away.active} spans={spans} />}
          groups={groups}
          frame={frame}
          pill={more.current}
          byKeys={open.byKeys}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
  );
}

/** The view's first act, by its glyph: none for one without, or that ends something. */
function HeadAct({ act }: { act: MenuRow }) {
  if (act.kind === "choice" || act.kind === "submenu" || !act.icon || act.danger) return null;
  const { why } = offOf(act);
  return (
    <button
      type="button"
      className="hand-head-control"
      aria-label={act.label}
      aria-description={why}
      aria-pressed={act.pressed}
      aria-busy={act.busy}
      aria-disabled={isInert(act) || undefined}
      onClick={isInert(act) ? undefined : act.onSelect}
    >
      {act.busy ? <WorkingDots /> : signOf(act)}
    </button>
  );
}

/** The line under the title: which computer, and what it is at, with Try now
 * while that helps. Nothing while there is nothing to say. */
function HeadState({
  on,
  away: { status, leaving, ...away },
  spans,
}: {
  on: WindowTitle["computer"];
  away: AwayDisplay;
  spans: SpansLine | null | undefined;
}) {
  const state = awayState({ status, leaving, ...away }, spans, Boolean(on));
  if (!on && !state) return null;
  const waits = state?.kind === "connecting" || state?.kind === "reconnecting";
  return (
    <div className="hand-head-state">
      {on && (
        <span className="hand-head-computer">
          {on.icon && <ComputerMark computer={{ name: on.name, icon: on.icon }} />}
          <span>{on.name}</span>
        </span>
      )}
      {state && (
        <span
          className="hand-head-away"
          data-away-status=""
          data-state={state.kind}
          data-leaving={leaving ? "" : undefined}
          aria-hidden={leaving || undefined}
        >
          {!waits && (
            <StatusDot
              size="sm"
              style={{ "--matter-status-color": statusColor("warn") } as CSSProperties}
            />
          )}
          <span className="hand-head-says">{state.label}</span>
          {waits && <WorkingDots />}
        </span>
      )}
      {status && !status.waits && status.tryNow && (
        <button
          type="button"
          className="hand-head-try"
          aria-label={`Try ${status.name} now`}
          aria-busy={status.tryingNow || undefined}
          aria-disabled={status.tryingNow || leaving || undefined}
          onClick={() => {
            if (!leaving && !status.tryingNow) status.tryNow?.();
          }}
        >
          <TryNowWords trying={status.tryingNow} />
        </button>
      )}
    </div>
  );
}

/** Marks the head (`data-scrolled`) while its page is scrolled away from its
 * top, and answers what scrolls it back there: the scroller that starts at the
 * head's foot. */
function usePageTop(head: RefObject<HTMLElement | null>): () => void {
  const still = useStill();
  const scroller = useRef<HTMLElement | null>(null);
  const mark = () => {
    const at = scroller.current;
    head.current?.toggleAttribute("data-scrolled", at?.isConnected === true && at.scrollTop > 0);
  };
  // Another view in the page may have come at its top, which no scroll says.
  useLayoutEffect(mark);
  useEffect(() => {
    const own = head.current;
    // A page's own element, else the window's.
    const page =
      own?.closest(".matter-page-head")?.parentElement ?? own?.closest(".floating-window");
    if (!own || !page) return;
    const scrolled = ({ target }: Event) => {
      if (!(target instanceof HTMLElement)) return;
      // Known as the page's, it is only read: measuring lays the page out.
      if (target === scroller.current)
        return void own.toggleAttribute("data-scrolled", target.scrollTop > 0);
      const { top, bottom } = own.getBoundingClientRect();
      const starts = target.getBoundingClientRect().top;
      // At the head's top where the view runs under it (`useFullPage`).
      if (Math.min(Math.abs(starts - bottom), Math.abs(starts - top)) > UNDER_HEAD) return;
      scroller.current = target;
      own.toggleAttribute("data-scrolled", target.scrollTop > 0);
    };
    page.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => page.removeEventListener("scroll", scrolled, { capture: true });
  }, [head]);
  return () => scroller.current?.scrollTo({ top: 0, behavior: still ? "instant" : "smooth" });
}
