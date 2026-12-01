import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { DesktopBridge } from "../sdk/desktop.ts";
import type { PagesShell, ShownWindow, webPages } from "./web-pages-engine.ts";

/**
 * Where Matter's web pages are drawn: inside the workspace, whose stacking
 * they share with its windows, and after them, so each layout places the
 * pages once the windows, their places and their motion are as drawn. A page
 * follows its window in the same frame.
 */
export function WebPages({
  pages,
  web,
  windows,
  layout,
  onFocusEnter,
  givingBack,
  shortcutKeys,
  onShortcut,
}: {
  /** The workspace's pages, whose `host` its windows ask through `WebPagesContext`. */
  pages: ReturnType<typeof webPages>;
  web: DesktopBridge["web"];
  /** Every window as drawn now. */
  windows: readonly ShownWindow[];
  /** Where the windows are and which show: a change in it places the pages again. */
  layout: unknown;
  onFocusEnter: PagesShell["focusEntered"];
  givingBack: PagesShell["givingBack"];
  /** Matter's shortcuts that work inside a page, as Matter writes them. */
  shortcutKeys: readonly string[];
  onShortcut: PagesShell["shortcut"];
}) {
  const home = useRef<HTMLDivElement>(null);
  const focusEntered = useEffectEvent(onFocusEnter);
  const back = useEffectEvent(givingBack);
  const shortcut = useEffectEvent(onShortcut);
  useLayoutEffect(
    () =>
      home.current
        ? pages.listen(home.current, {
            focusEntered: (window, fromGuest) => focusEntered(window, fromGuest),
            givingBack: (focus) => back(focus),
            shortcut: (press, slot) => shortcut(press, slot),
          })
        : undefined,
    [pages],
  );
  // The pages are placed when what is drawn changed, by value: the host makes
  // its windows and layout anew at every render.
  const place = useEffectEvent(() => pages.layout(windows));
  const drawn = JSON.stringify([windows, layout]);
  useLayoutEffect(() => place(), [pages, drawn]);
  const send = useEffectEvent(() => void web.shortcuts(shortcutKeys).catch(() => {}));
  const keys = shortcutKeys.join("\n");
  useEffect(() => send(), [web, keys]);
  return <div ref={home} />;
}
