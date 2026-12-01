import { useEffect, useState } from "react";

/** Whether `element` is on screen now: in view of its scroller, in a window
 * that shows. Without a way to tell, it is; while there is no element to
 * watch, it stays as it was. */
export function useOnScreen(element: Element | null): boolean {
  const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setOnScreen(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return onScreen;
}
