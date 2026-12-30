import { useContext, useLayoutEffect } from "react";
import { DockFootContext } from "./dock-foot.tsx";
import { useEscapeToClose } from "./escape-stack.ts";
import { useInHand } from "./use-compact.ts";

/** Marks `page` while `on`. Its own element isn't this part's to draw. */
function useMark(page: HTMLElement | null, mark: "full" | "bare", on: boolean) {
  useLayoutEffect(() => {
    if (!page || !on) return;
    page.dataset[mark] = "";
    return () => {
      delete page.dataset[mark];
    };
  }, [page, mark, on]);
}

/** In the hand, gives the view the whole of its page while it is drawn: it runs
 * under the page's head and bar, which lie over it, and keeps what must be
 * read clear of them by `--matter-head-room` and `--matter-bar-room`. `bare`
 * takes both away, and Matter's mark, with nothing under them moving; Back and
 * Escape then call `onBack` before anything else, to bring them back or to
 * leave what fills the page. Off a phone it does nothing. */
export function useFullPage(bare: boolean, onBack: () => void): void {
  const foot = useContext(DockFootContext);
  const page = useInHand() ? (foot?.parentElement ?? null) : null;
  useMark(page, "full", true);
  useMark(page, "bare", bare);
  useEscapeToClose(onBack, page !== null && bare, () => page);
}
