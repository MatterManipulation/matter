import { askedAt } from "./ask-again.ts";

/** Which ask of each UI's address this page is at: a UI that arrived under a
 * later one is that module for the page's life, for whatever loads it next. */
const asks = new Map<string, number>();

/** What an import came to: the module; its own failure, the same however
 * often it is asked for; or nothing arrived. */
export type Imported<Module> =
  | { readonly kind: "loaded"; readonly module: Module }
  | { readonly kind: "failed" | "dropped"; readonly cause: unknown };

/**
 * Imports `url`, told apart from a module that failed by itself, each call
 * one ask. An import whose module didn't arrive, or arrived cut, rejects with
 * a new TypeError each time it is asked for; a module that ran rejects every
 * import of it with the one thing it threw, and one that doesn't parse or
 * link with a SyntaxError (HTML's and ECMAScript's module rules). So any
 * other error is its own, and a TypeError is its own once the same address
 * rejects with that very error again. Each call is one import, so the wait
 * between calls paces every request: after a dropped one, the same address,
 * which a browser that keeps failed imports answers itself and another asks
 * for, and after that a fresh one. While an import hasn't answered, its
 * address would only wait with it: a call then takes a fresh one, and the
 * first to arrive is the one its address is kept for.
 */
export function importing<Module>(url: string, load: (url: string) => Promise<Module>) {
  /** What the address asked for now rejected with, until it is asked again. */
  let last: unknown;
  /** Which asks haven't answered. */
  const waiting = new Set<number>();
  let arrived = false;
  const current = () => asks.get(url) ?? 0;
  const fresh = () => {
    asks.set(url, current() + 1);
    last = undefined;
  };
  const attempt = async (nth: number): Promise<Imported<Module>> => {
    waiting.add(nth);
    try {
      const module = await load(askedAt(url, nth));
      if (!arrived) asks.set(url, nth);
      arrived = true;
      return { kind: "loaded", module };
    } catch (cause) {
      return { kind: cause instanceof TypeError ? "dropped" : "failed", cause };
    } finally {
      waiting.delete(nth);
    }
  };
  return async (): Promise<Imported<Module>> => {
    if (waiting.has(current())) fresh();
    const nth = current();
    const came = await attempt(nth);
    // An address asked past since says nothing of the one asked for now.
    if (came.kind !== "dropped" || nth !== current()) return came;
    if (last === undefined) last = came.cause;
    else if (came.cause === last) return { kind: "failed", cause: last };
    else fresh();
    return came;
  };
}
