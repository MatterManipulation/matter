import {
  type WindowFrame as Frame,
  MenuLevel,
  type MenuRow,
  Sheet,
  useEscapeLayer,
  useFinger,
} from "@matter/ui/host";
import { type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { focusBack } from "../ui/focus-back.ts";

/** A window's own dialog, drawn in its layer as the sheet is. */
export const DIALOG = ".matter-modal-backdrop:not([data-leaving])";

/**
 * A compact window's sheet, opened from its pill over the window's body and
 * its web pages: the window's name whole (`head`), then its rows in groups, a
 * hairline between each two: the same menu as `ActionMenu`, its submenus
 * unfolding under their rows. It is a layer of Escape's one stack, which is a
 * phone's Back; it takes the focus as it opens and gives it back to the pill
 * as it closes, and a press on the page beside it only closes it. A press on
 * the row over it, the mark or anything else closes it and does what it says,
 * as does the focus leaving the window, or going into a dialog of its own.
 * Notices under the row aren't drawn while it is open. A page that scrolls or
 * changes size under it leaves it open: opening it puts a phone's keyboard
 * away, and an answer goes on being written. In the hand it is the one sheet,
 * which rises from the page's foot over the head and the bar too.
 */
export function WindowSheet({
  label,
  head,
  groups,
  frame,
  pill,
  byKeys,
  onClose,
}: {
  label: string;
  head: ReactNode;
  groups: readonly (readonly MenuRow[])[];
  frame: Frame;
  /** The pill, which the focus goes back to. */
  pill: HTMLElement | null;
  /** The keyboard opened it: its first row is lit. */
  byKeys: boolean;
  onClose(): void;
}) {
  const finger = useFinger();
  const id = useId();
  const scrim = useRef<HTMLButtonElement>(null);
  const close = () => {
    onClose();
    focusBack(pill, { preventScroll: true });
  };
  const body = frame.dialogs?.body ?? null;
  const within = () => body?.closest("[data-window-id]") ?? null;
  useEscapeLayer(close, true, within);
  // The page behind is out of a screen reader's reach, as behind a modal menu;
  // never inert, or a card it shows would no longer count as seen there.
  useLayoutEffect(() => {
    body?.setAttribute("aria-hidden", "true");
    return () => body?.removeAttribute("aria-hidden");
  }, [body]);
  const own = (target: Node) => {
    const rows = document.getElementById(id);
    return [rows?.closest(".matter-sheets") ?? rows, scrim.current, pill].some((each) =>
      each?.contains(target),
    );
  };
  const pressed = useEffectEvent(({ target }: Event) => {
    if (target instanceof Node && !own(target)) onClose();
  });
  // Where the keyboard goes home or to another window, or a dialog takes it.
  const left = useEffectEvent(({ target }: Event) => {
    if (!(target instanceof Element) || own(target)) return;
    if (!within()?.contains(target) || target.closest(DIALOG)) onClose();
  });
  useEffect(() => {
    const away = (event: Event) => pressed(event);
    const gone = (event: Event) => left(event);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", gone);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", gone);
    };
  }, []);
  if (!frame.dialogs) return null;
  if (frame.hand)
    return (
      <Sheet
        layer={frame.dialogs.layer}
        className="matter-sheet--window"
        head={head}
        onClose={close}
      >
        <MenuLevel
          id={id}
          groups={groups}
          label={label}
          byKeys={byKeys}
          keysOf={undefined}
          at={{ kind: "risen", within }}
          onChosen={close}
          onTab={close}
          onBack={undefined}
        />
      </Sheet>
    );
  return createPortal(
    <>
      <MenuLevel
        id={id}
        groups={groups}
        label={label}
        byKeys={byKeys}
        keysOf={finger ? undefined : frame.keysOf}
        at={{ kind: "sheet", head, within }}
        onChosen={close}
        onTab={close}
        onBack={undefined}
      />
      {/* After it, so the sheet is what comes next after its pill. */}
      <button
        ref={scrim}
        type="button"
        tabIndex={-1}
        className="window-sheet-scrim"
        aria-label="Close menu"
        onClick={close}
      />
    </>,
    frame.dialogs.layer,
  );
}
