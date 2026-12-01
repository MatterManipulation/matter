import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useEffect } from "react";
import { toast } from "sonner";
import { type Problem, problemLine, problemOf } from "../sdk/errors.ts";

/** A change to one allowed action's switch: on its way, or refused with why. */
type Change = { state: "sending"; on: boolean } | { state: "failed"; problem: Problem };

interface Changes {
  /** By action (`keyOf`). A refusal is kept only while its row is on screen. */
  readonly changes: Readonly<Record<string, Change>>;
  /** How many rows of each action are drawn now: Settings, a quark's page, a key's list. */
  readonly shown: Readonly<Record<string, number>>;
}

/** The changes on their way for Matter's page, which outlive the row that
 * asked: Settings may move to another page, or the key's list close, before
 * main answers. */
const changesAtom = Atom.keepAlive(Atom.make<Changes>({ changes: {}, shown: {} }));

/** One action of one owner: a quark's installation, or Matter's own. */
const keyOf = (owner: string, id: string) => `${owner}\n${id}`;

const withChange = (now: Changes, key: string, change: Change | undefined): Changes => {
  const { [key]: _old, ...rest } = now.changes;
  return { ...now, changes: change ? { ...rest, [key]: change } : rest };
};

/** Rows of `keys` drawn (`by` 1) or gone (-1). The last row of one gone, its
 * refusal goes with it: it was seen, and is about a moment that is over. */
const shownBy = (now: Changes, keys: readonly string[], by: 1 | -1): Changes => {
  // Fresh copies, filled here: what `now` holds stays as it was.
  const shown: Record<string, number> = { ...now.shown };
  const changes: Record<string, Change> = { ...now.changes };
  for (const key of keys) {
    const count = (shown[key] ?? 0) + by;
    if (count > 0) shown[key] = count;
    else {
      delete shown[key];
      if (changes[key]?.state === "failed") delete changes[key];
    }
  }
  return { changes, shown };
};

/**
 * The changes on their way to `owner`'s actions `ids`, for the rows that draw
 * them, which count as on screen while this is mounted. `change` sends one
 * through `request` and shows it at once; a refusal is said in its row while
 * one is drawn, else in Matter's toast, in the failure's own words after the
 * action's name. `dismiss` lets a refusal go.
 */
export function useAllowedChanges(owner: string, ids: readonly string[]) {
  const registry = useContext(RegistryContext);
  const { changes } = useAtomValue(changesAtom);
  const keys = ids.map((id) => keyOf(owner, id)).join("\t");
  useEffect(() => {
    const drawn = keys.split("\t");
    registry.update(changesAtom, (now) => shownBy(now, drawn, 1));
    return () => registry.update(changesAtom, (now) => shownBy(now, drawn, -1));
  }, [registry, keys]);
  const change = (id: string, title: string, on: boolean, request: () => Promise<void>) => {
    const key = keyOf(owner, id);
    registry.update(changesAtom, (now) => withChange(now, key, { state: "sending", on }));
    request().then(
      () => registry.update(changesAtom, (now) => withChange(now, key, undefined)),
      (error: unknown) => {
        const problem = problemOf(error);
        const onScreen = (registry.get(changesAtom).shown[key] ?? 0) > 0;
        registry.update(changesAtom, (now) =>
          withChange(now, key, onScreen ? { state: "failed", problem } : undefined),
        );
        if (!onScreen) toast.error(`${title}: ${problemLine(problem)}`);
      },
    );
  };
  const dismiss = (id: string) => {
    const key = keyOf(owner, id);
    if (registry.get(changesAtom).changes[key]?.state === "failed")
      registry.update(changesAtom, (now) => withChange(now, key, undefined));
  };
  return { changeOf: (id: string) => changes[keyOf(owner, id)], change, dismiss };
}
