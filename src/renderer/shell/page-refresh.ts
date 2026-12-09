import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ComputerFacts, factsAtom } from "./computers.ts";
import { deviceOfPage } from "./registry.tsx";

/** The computers that stand on another release than the page's now. */
const outdatedOf = (facts: Readonly<Record<string, ComputerFacts>>) =>
  Object.entries(facts).flatMap(([id, { reach }]) => (reach?.kind === "outdated" ? [id] : []));

/** Sets what `ids`' facts say of the phone's page, the rest as they were. */
const setPage = (
  registry: AtomRegistry.AtomRegistry,
  ids: readonly string[],
  page: () => ComputerFacts["page"],
) =>
  registry.update(factsAtom, (all) => {
    const next = { ...all };
    for (const id of ids) next[id] = { ...all[id], page: page() };
    return next;
  });

/**
 * A phone's page follows a computer that updated under it: its page is its
 * computers', so a computer on another release means a newer page may be
 * there. As one turns outdated, its app is asked once to look for the page
 * its computers offer now (`refresh`), one look at a time, and loads it
 * itself where it took another; meanwhile each outdated computer says it is
 * getting Matter from it. Once the app has looked and found none newer,
 * each says what remains true: update it, or it and the computer on the
 * page's release. Asked again only as another computer turns outdated or
 * the app comes back to the front, and only while the page is in front: an
 * app that can't look (one without `refresh`, or that throws) ends its look
 * as one that found nothing. Matter's window and a browser page ask
 * nothing: their page is their own computer's.
 */
export const pageRefreshAtom = Atom.make((get) => {
  const { registry } = get;
  const roster = deviceOfPage(get).computers;
  if (roster.kind !== "pairing") return;
  /** The computers looked for since each turned outdated, in this turn in front. */
  const asked = new Set<string>();
  /** Outdated computers currently in a person-requested Try now (`fact.asked`),
   * so each rising edge clears `asked` and asks the phone app for a newer page. */
  const wasAsked = new Set<string>();
  let looking = false;
  let ended = false;
  /** The app asked to look: an app without the call, or one that throws
   * making it, fails as a look that failed, so its end is the same. */
  const refreshed = () => {
    try {
      return Promise.resolve(roster.refresh());
    } catch (cause) {
      return Promise.reject(cause);
    }
  };
  const look = () => {
    const facts = registry.get(factsAtom);
    const outdated = outdatedOf(facts);
    for (const id of asked) if (!outdated.includes(id)) asked.delete(id);
    for (const id of wasAsked) if (!outdated.includes(id) || !facts[id]?.asked) wasAsked.delete(id);
    // A person pressing Try now on an outdated computer re-checks for a newer page.
    for (const id of outdated) {
      if (facts[id]?.asked && !wasAsked.has(id)) {
        wasAsked.add(id);
        asked.delete(id);
      }
    }
    // Only in front: one due while behind waits for the next turn there.
    if (document.visibilityState !== "visible") return;
    if (looking || outdated.every((id) => asked.has(id))) return;
    looking = true;
    for (const id of outdated) asked.add(id);
    setPage(registry, outdated, () => ({ getting: true }));
    void refreshed()
      .catch((cause: unknown) =>
        console.error("Matter's app couldn't look for a newer page:", cause),
      )
      .finally(() => {
        looking = false;
        if (ended) return;
        // Nothing newer taken: what remains true of each still outdated.
        // `beside` is derived reactively in `recordsAtom`.
        const still = outdatedOf(registry.get(factsAtom));
        setPage(registry, still, () => ({}));
        look();
      });
  };
  const front = () => {
    if (document.visibilityState !== "visible") return;
    asked.clear();
    look();
  };
  get.addFinalizer(() => {
    ended = true;
  });
  get.addFinalizer(registry.subscribe(factsAtom, look, { immediate: true }));
  document.addEventListener("visibilitychange", front);
  get.addFinalizer(() => document.removeEventListener("visibilitychange", front));
});
