import { useEffect, useState } from "react";

/** Whether `element` is on screen now: in view of its scroller, in a window
 * that shows. With `within`, whether it is in the ancestor that selector
 * names, or `margin` past its edges, wherever that ancestor shows. Without a
 * way to tell, it is; while there is no element to watch, it stays as it was. */
export function useOnScreen(element: Element | null, within?: string, margin?: string): boolean {
  const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last) setOnScreen(last.isIntersecting);
      },
      within ? { root: element.closest(within), rootMargin: margin } : undefined,
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, within, margin]);
  return onScreen;
}

/** Whether `element` has come on screen, and stays so once it has: what is
 * costly to run starts only where the person can see it. */
export function useSeen(element: Element | null, within?: string, margin?: string): boolean {
  const [seen, setSeen] = useState(false);
  const onScreen = useOnScreen(seen ? null : element, within, margin);
  if (onScreen && !seen) setSeen(true);
  return seen || onScreen;
}
