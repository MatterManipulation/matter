import { retryDelay } from "./come-back.ts";

/** How often a round asks again by itself after its first ask: a dropped
 * request or two, never a computer that is away, which its coming back asks for. */
const TRIES = 3;

/** How long an ask may go unanswered before it counts as dropped: nothing
 * says how much of an import or a stylesheet has come, so a slow download
 * looks like a hung one. The largest quark's UI, 3.4 MB, were it asked
 * for plain, arrives within it at 28 kB/s, about half of slow 3G. */
export const ARRIVES_WITHIN_MS = 120_000;

/** What a page needs of a computer, asked for until it has all arrived. */
export interface Asked {
  /** Its computer is back, or the page shows: a round that ended starts anew. */
  soon(): void;
  /** The person asks: a round that ended starts anew, at once. */
  now(): void;
  stop(): void;
}

/**
 * Asks at once, and until `settled`, again: a round of at most `TRIES` more,
 * each once the one before was answered or `ARRIVES_WITHIN_MS` passed, after
 * a wait that doubles with jitter (`retryDelay`), and only while the page
 * shows. A round that ended so (`ended`) asks nothing until its computer is
 * back or the page shows, which begins another (`began`) after the first
 * wait, or the person does. What settled is never asked for again.
 */
export function askUntilArrived({
  ask,
  settled,
  began,
  ended,
}: {
  /** Asks for what hasn't arrived: answered once each has been. */
  ask(): Promise<unknown>;
  /** It all arrived, or failed by itself, however late. */
  settled: Promise<void>;
  began?(): void;
  ended?(): void;
}): Asked {
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Where it stands: a round under way, out of sight until the page shows, over, or done. */
  let at: "asking" | "hidden" | "over" | "done" = "asking";
  const shows = () => document.visibilityState === "visible";
  const once = async () => {
    const late = new Promise((passed) => {
      timer = setTimeout(passed, ARRIVES_WITHIN_MS);
    });
    await Promise.race([ask(), late]);
    if (at === "done") return;
    clearTimeout(timer);
    if (failures < TRIES) return wait();
    at = "over";
    ended?.();
  };
  const wait = () => {
    at = "asking";
    timer = setTimeout(
      () => {
        if (shows()) void once();
        else at = "hidden";
      },
      retryDelay(failures, Math.random()),
    );
    failures += 1;
  };
  const anew = (then: () => void) => {
    if (at !== "over") return;
    at = "asking";
    failures = 0;
    began?.();
    then();
  };
  const soon = () => {
    if (!shows()) return;
    if (at === "hidden") wait();
    else anew(wait);
  };
  const stop = () => {
    at = "done";
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", soon);
  };
  document.addEventListener("visibilitychange", soon);
  void settled.then(stop);
  void once();
  return { soon, now: () => anew(() => void once()), stop };
}

/** The address of `url`'s `nth` ask: a browser may keep an address's failed
 * import for the page's life, so each ask after a failed one has a query of
 * its own. What serves it reads the revision alone, and answers the same. */
export const askedAt = (url: string, nth: number): string =>
  nth === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}again=${nth}`;
