import { type ComponentType, createContext, useContext, useEffect, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import type { Problem } from "../../sdk/problems.ts";
import type { GluonShowing } from "./showing.ts";

export type { GluonShowing } from "./showing.ts";

/** One quark's answer to a search: its gluons, and whether it has more. */
export interface GluonFound {
  quark: GluonRef["quark"];
  icon: string;
  gluons: GluonRef[];
  more: boolean;
}

/** A quark that offers gluons, as the picker names it. */
export interface GluonQuark {
  quark: GluonRef["quark"];
  icon: string;
}

/**
 * What Matter's page gives every gluon list it draws, in its own window and
 * in quark windows: watching, searching, the owner's box and the ways out.
 * A list never reaches a quark itself.
 */
export interface GluonHost {
  /** The quark's icon, for its gluons' rows and chips: Matter's glyph for quarks
   * while the quark's own can't be read (its package can't be used, or it is gone). */
  iconOf(quark: GluonRef["quark"]): string;
  /** Hears each change that may change what `iconOf` answers, until the returned stop. */
  onIcons(listener: () => void): () => void;
  /** Hears where `gluon` stands, now and as it changes, until the returned stop. */
  watch(gluon: GluonRef, listener: (showing: GluonShowing) => void): () => void;
  /** Asks every running quark that offers gluons:
   * `asked` names them at once, so their places show before any answers;
   * `found` brings each one's answer as it comes, or `failed` why it has
   * none; `off` names those that offer gluons but are off. Matter paces it;
   * `signal` drops it. */
  search(
    query: string,
    signal: AbortSignal,
    events: {
      asked(quarks: readonly GluonQuark[]): void;
      found(answer: GluonFound): void;
      failed(quark: GluonQuark, problem: Pick<Problem, "message" | "guidance">): void;
      off(quarks: readonly GluonQuark[]): void;
    },
  ): void;
  /** The owner's own view of `gluon`, drawn in Matter's slot. */
  Box: ComponentType<{ gluon: GluonRef; fill?: boolean; framed?: boolean }>;
  /** The owner's window, at the gluon's place. */
  open(gluon: GluonRef): void;
  /** Turns the quark on, as its page in Settings does. */
  turnOn(quark: GluonRef["quark"]): Promise<void>;
  /** Has the owner describe `gluon` again, once it failed to: its watch
   * hears it asking, then the owner's answer. */
  retry(gluon: GluonRef): Promise<void>;
}

export const GluonHostContext = createContext<GluonHost | null>(null);

/** `value` as first given until `key` changes, so an effect on it runs again
 * only for another value, never for the same one made anew. */
function useKeyed<T>(value: T, key: string): T {
  const [kept, setKept] = useState({ value, key });
  if (kept.key === key) return kept.value;
  setKept({ value, key });
  return value;
}

/** Where each of `held` stands, by `gluonKey`, as the host hears them,
 * watched while `onScreen`: one that goes off screen keeps what it last
 * showed, until its watch, made again, says more than opening. */
export function useGluonShowings(
  held: readonly GluonRef[],
  onScreen = true,
): ReadonlyMap<string, GluonShowing> {
  const host = useContext(GluonHostContext);
  const [showings, setShowings] = useState<ReadonlyMap<string, GluonShowing>>(new Map());
  const watching = useRef(new Map<string, () => void>());
  // One watch per gluon held: one added starts its own and one removed ends
  // its own, while the others' go on, never made again by a change beside them.
  const watched = useKeyed(held, held.map(gluonKey).join("\n"));
  useEffect(() => {
    if (!host) return;
    const now = new Map(watched.map((gluon) => [gluonKey(gluon), gluon]));
    for (const [key, stop] of watching.current)
      if (!onScreen || !now.has(key)) {
        stop();
        watching.current.delete(key);
      }
    setShowings((before) => {
      const gone = [...before.keys()].filter((key) => !now.has(key));
      if (!gone.length) return before;
      const next = new Map(before);
      for (const key of gone) next.delete(key);
      return next;
    });
    if (!onScreen) return;
    for (const [key, gluon] of now) {
      if (watching.current.has(key)) continue;
      let answered = false;
      const hear = (showing: GluonShowing) => {
        answered ||= showing.state !== "opening";
        const kept = !answered;
        setShowings((before) =>
          kept && before.has(key) ? before : new Map(before).set(key, showing),
        );
      };
      watching.current.set(key, host.watch(gluon, hear));
    }
  }, [host, watched, onScreen]);
  // Each watch is its host's: another host ends them all, as the window closing does.
  useEffect(() => {
    const current = watching.current;
    return () => {
      for (const stop of current.values()) stop();
      current.clear();
    };
  }, [host]);
  return showings;
}
