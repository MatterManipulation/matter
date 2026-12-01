import { useSyncExternalStore } from "react";
import { targetKey } from "../../sdk/conversations.ts";
import type { ShownAsk } from "../frame.tsx";

/** An ask's key on its computer: a quark agent's by its installation and
 * key, whichever conversation of it is recorded (`targetKey`). */
export const askKey = (ask: ShownAsk): string =>
  ask.kind === "confirmation"
    ? JSON.stringify(["confirmation", ask.id])
    : JSON.stringify([targetKey(ask.owner), ask.kind, ask.id]);

/** The ask the person picked elsewhere (on Matter's waiting card) to answer
 * in its conversation, one for each computer, by its key: its panel shows
 * it in front while it waits, then the oldest again. */
const picked = new Map<string, string>();
const listeners = new Set<() => void>();

/** Puts `ask` in front in its conversation's panel on `computer`. */
export function askInFront(computer: string, ask: ShownAsk): void {
  picked.set(computer, askKey(ask));
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The key of the ask picked to be in front on `computer`, if any. */
export const useAskInFront = (computer: string): string | undefined =>
  useSyncExternalStore(subscribe, () => picked.get(computer));

/** No ask in front anywhere, as a test that starts Matter's window again needs. */
export function forgetAsksInFront(): void {
  picked.clear();
}
