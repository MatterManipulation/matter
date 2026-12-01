import { askedAt } from "./ask-again.ts";

/**
 * A quark's stylesheet at `href`, each ask a link of its own at an address of
 * its own, beside those that haven't answered: the first to load is kept, and
 * the rest go. `loaded` hears it, however late.
 */
export function styling(href: string, loaded: () => void) {
  let links: readonly HTMLLinkElement[] = [];
  let asks = 0;
  let there = false;
  const keep = (kept?: HTMLLinkElement) => {
    for (const link of links) if (link !== kept) link.remove();
    links = kept ? [kept] : [];
  };
  return {
    href,
    arrived: () => there,
    /** Answered as it loads or fails; at once when it has loaded. */
    ask: () =>
      new Promise<void>((answered) => {
        if (there) return answered();
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.dataset.matterQuarkStyle = href;
        link.onload = () => {
          if (!links.includes(link)) return;
          there = true;
          keep(link);
          loaded();
          answered();
        };
        link.onerror = () => answered();
        link.href = askedAt(href, asks);
        asks += 1;
        // A quark's stylesheets keep their order.
        const before = links.at(-1);
        if (before) before.after(link);
        else document.head.append(link);
        links = [...links, link];
      }),
    remove: () => keep(),
  };
}
