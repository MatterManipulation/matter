import { useLayoutEffect } from "react";

/** The dock over the conversation's foot, its height as the transcript
 * reads it (`--conversation-dock-height`): what it says ends above the box. */
export function useDockHeight(section: HTMLElement | null) {
  useLayoutEffect(() => {
    const dock = section?.querySelector<HTMLElement>(":scope > .conversation-dock");
    if (!section || !dock || typeof ResizeObserver === "undefined") return;
    const measured = new ResizeObserver(() =>
      section.style.setProperty("--conversation-dock-height", `${dock.offsetHeight}px`),
    );
    measured.observe(dock);
    return () => measured.disconnect();
  }, [section]);
}
