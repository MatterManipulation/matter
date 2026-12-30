// What a quark's view draws in or reads of its window's frame, apart from the
// frame itself (`frame.tsx`), which is Matter's page's: the kit's version
// follows these declarations and not that one's.
import { useContext, useLayoutEffect } from "react";
import type { MenuAction, MenuGroups, Signed } from "./action-menu.tsx";
import { WindowFrameContext } from "./frame.tsx";
import { LeadButton } from "./lead-button.tsx";
import { isInert, type MenuRow, signOf } from "./menu-level.tsx";
import { Tooltip } from "./Tooltip.tsx";

/** At most three: the header is the window's title first. */
export type WindowActionList =
  | readonly [MenuAction<Signed>]
  | readonly [MenuAction<Signed>, MenuAction<Signed>]
  | readonly [MenuAction<Signed>, MenuAction<Signed>, MenuAction<Signed>];

/** What the page is for now, its one act: worded at its top (`WindowActions`),
 * or in its dock (`WindowDock`). */
export type WindowLead = (MenuAction<Signed> | MenuAction) & {
  /** It waits for the person (something to commit, a review to hand over): a
   * compact page's title has a dot. An act that is merely there doesn't. */
  readonly waiting?: boolean | undefined;
  /** An act for now and then, not the page's next step: a dock in the hand
   * draws it without the accent's fill. */
  readonly quiet?: true | undefined;
};

/** Whether the person can see the window this view is drawn in: false while
 * it is minimized, behind another tab of its pane, or overlapped by a window
 * in front of it, while the first open has the screen, and on a phone locked
 * or in another app. Work only a person reading it needs can pause while it
 * is false. Outside Matter's window, as in a quark's own tests, it is in
 * sight. */
export function useWindowInSight(): boolean {
  return useContext(WindowFrameContext)?.inSight ?? true;
}

/** `list`'s acts, each what it is by its place there: its words may change
 * ("Run", then "Stop"), and the focus stays its own. */
const placed = (list: readonly MenuRow[]) => list.map((act, at) => ({ ...act, id: `title ${at}` }));

/** The view's acts, said once while it is drawn: `actions` at the title
 * row's end, after the quark's ? and before the right panel's toggle, and
 * `lead`, worded and filled, where this stands. On a
 * compact page they are rows of the sheet the title opens, `more` after them
 * (in the hand, the "…" of the page they are drawn in, whose head has the
 * first by its glyph), and nothing is drawn here: `more` is that sheet's alone, and on a computer
 * the page draws those acts itself. One for a view: where it draws several
 * the last is shown. A failure is the page's own to say. Outside Matter's
 * window, as in a quark's own tests, `actions` show where it is too. */
export function WindowActions({
  actions,
  lead,
  more,
}: {
  actions?: WindowActionList;
  lead?: WindowLead;
  more?: MenuGroups;
}) {
  const frame = useContext(WindowFrameContext);
  const show = frame?.showActions;
  useLayoutEffect(
    () =>
      show?.({
        actions: placed(actions ?? []),
        lead: lead && { ...lead, id: "lead" },
        more: more ?? [],
      }),
    [show, actions, lead, more],
  );
  if (frame?.compact) return null;
  return (
    <>
      {!frame && placed(actions ?? []).map((action) => <Outside key={action.id} action={action} />)}
      {lead && (
        <div className="matter-window-acts">
          <LeadButton action={lead} size="sm" />
        </div>
      )}
    </>
  );
}

/** A title action where there is no title. */
function Outside({ action }: { action: MenuRow }) {
  if (action.kind === "choice" || action.kind === "submenu") return null;
  return (
    <Tooltip label={action.label}>
      <button
        type="button"
        aria-label={action.label}
        aria-pressed={action.pressed}
        disabled={isInert(action)}
        onClick={action.onSelect}
      >
        {signOf(action)}
      </button>
    </Tooltip>
  );
}
