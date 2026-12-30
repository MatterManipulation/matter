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
import type { RefObject } from "react";
import { type AwayDisplay, awayLabel, checkBesideName, trimDots } from "./AwayWindow.tsx";
import type { ComputerChoice } from "./HeadParts.tsx";
import type { SpansLine } from "./spans-line.ts";
import { DIALOG } from "./WindowSheet.tsx";
import type { WindowTitle } from "./window-places.ts";

// What a compact window's sheet holds, whichever head opens it: a narrow
// window's pill (WindowPill), or a page's … in the hand (HandHead).

export const NO_AWAY: AwayDisplay = { status: null, leaving: false, active: null };

/** The lead act at work among a view's and its docks', and the one a head's
 * dot is for: that, else one waiting for the person. */
export function leadState(lead: LeadRow | undefined, docked: readonly LeadRow[]) {
  const leads = [...(lead ? [lead] : []), ...docked];
  const working = leads.find((act) => "busy" in act && act.busy);
  return { working, waits: working ?? leads.find((act) => act.waiting && !isInert(act)) };
}

/** What a head says of its window's computers, and how: the one it shows
 * away, else what it can't read elsewhere; nothing while there is neither. */
export function awayState(
  { status }: AwayDisplay,
  spans: SpansLine | null | undefined,
  namesComputer: boolean,
) {
  if (status)
    return {
      kind: status.waits
        ? status.standing === "connecting"
          ? ("connecting" as const)
          : ("reconnecting" as const)
        : ("unreachable" as const),
      label: awayLabel(status, namesComputer),
    };
  return spans ? { kind: "spans" as const, label: trimDots(spans.words) } : undefined;
}

/** The sheet's rows: what its computers need first, the view's lead, its
 * acts, `own` (the window's sides) and Find, the conversation's computers,
 * About, in the hand the open windows, and Close window. */
export function windowGroups({
  acts,
  own,
  open,
  computer,
  glass,
  frame,
  away,
  spans,
  onOpenSpans,
  onAbout,
  onOpenWindows,
  onClose,
}: {
  acts: WindowActs;
  own: readonly MenuRow[];
  /** The sheet shows: only then is what is under it looked for. */
  open: boolean;
  computer: ComputerChoice | undefined;
  glass: RefObject<HTMLElement | null>;
  frame: Frame;
  away: AwayDisplay["active"];
  spans: SpansLine | null | undefined;
  onOpenSpans: ((computer: string) => void) | undefined;
  onAbout: (() => void) | undefined;
  /** In the hand, shows the open windows: elsewhere home lists them. */
  onOpenWindows?: (() => void) | undefined;
  onClose: () => void;
}): readonly (readonly MenuRow[])[] {
  // The conversation drawn in the window in front, under the sheet, which hides its body.
  const conversation = open ? findOwner(null, frame.dialogs?.body) : undefined;
  // Under a dialog of the window's, the page's acts are out of reach as the page is.
  const covered = open && frame.dialogs?.layer.querySelector(`:scope > ${DIALOG}`);
  const reach = (list: readonly MenuRow[]): readonly MenuRow[] =>
    covered ? list.map((act) => ({ ...act, disabled: act.disabled || true })) : list;
  const actions = reach(acts.actions);
  const more = acts.more.filter((group) => group.length > 0).map(reach);
  const sides: readonly MenuRow[] = [
    ...own,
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
  return [
    ...(away && !away.waits && !away.tryingNow && away.tryNow
      ? [[{ label: "Try now", icon: "restart" as const, onSelect: away.tryNow }]]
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
    ...(more.length > 0 ? [actions, ...more, sides] : [[...actions, ...sides]]),
    (computer?.options ?? []).map((option) => ({
      kind: "choice" as const,
      label: option.label,
      detail: option.here ? "This computer" : undefined,
      checked: option.value === computer?.value,
      onSelect: () => computer?.onChange(option.value),
    })),
    [
      ...(onAbout ? [{ label: "About this quark", icon: "help" as const, onSelect: onAbout }] : []),
      ...(onOpenWindows
        ? [{ label: "Open windows", icon: "openWindows" as const, onSelect: onOpenWindows }]
        : []),
      { label: "Close window", icon: "close" as const, onSelect: onClose },
    ],
  ];
}

/** The sheet's head: the window's name whole, its quark and computer under
 * it, and what is wrong with that computer. */
export function SheetHead({
  parts,
  away,
  spans,
}: {
  parts: WindowTitle;
  away: AwayDisplay["active"];
  spans: SpansLine | null | undefined;
}) {
  const on = parts.computer;
  const second = [parts.place && parts.quark, on?.name].filter(Boolean).join(" · ");
  const advice = away ? checkBesideName(away.check, away.name) : undefined;
  const said = away && (on ? `${awayLabel(away, true)}.` : away.said);
  return (
    <div className="window-sheet-head" role="presentation">
      <span className="window-sheet-name">{parts.place ?? parts.quark}</span>
      {second && (
        <span className="window-sheet-second">
          {on?.icon && <ComputerGlyph icon={on.icon} />}
          {second}
        </span>
      )}
      {said && <span className="window-sheet-away">{advice ? `${said} ${advice}` : said}</span>}
      {!away && spans && <span className="window-sheet-away">{spans.words}</span>}
    </div>
  );
}
