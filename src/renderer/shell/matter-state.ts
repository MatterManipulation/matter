import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { MatterState } from "../../sdk/contracts.ts";
import type { Problem } from "../../sdk/errors.ts";
import {
  type FramedQuark,
  type PlacedQuark,
  type PlacedState,
  placedState,
} from "../connections.ts";
import { hasWindow, startsAgain } from "../quark-runtime.tsx";
import { addedAtom, unreached } from "./computers.ts";
import { keptQuarksAtom } from "./kept-quarks.ts";
import { asked, type Fact, type Pushes, pushed, request, saying } from "./main.ts";
import { connectionAtom, connectionsAtom, matterBridgeAtom, matterOn } from "./registry.tsx";

/** A computer the page holds no connection to says nothing. */
const UNHEARD: Pushes<MatterState> = {
  snapshot: () => new Promise(() => {}),
  subscribe: () => () => {},
};

/** One computer's state as its Matter pushes it, over its connection. */
const pushedStateAtom = Atom.family((computer: string) =>
  pushed<MatterState>((get) => {
    const bridge = get(matterBridgeAtom(computer));
    return bridge
      ? { snapshot: () => bridge.state(), subscribe: (listener) => bridge.subscribe(listener) }
      : UNHEARD;
  }),
);

/** `next`, each of its quarks that reads as it did in `before` being
 * `before`'s own entry: main pushes every quark whenever one changes, and
 * what draws one quark is drawn again only when that quark's entry is new. */
function sharing(before: PlacedState, next: PlacedState): PlacedState {
  const known = new Map(before.quarks.map((quark) => [quark.installation, quark]));
  const quarks = next.quarks.map((quark) => {
    const was = known.get(quark.installation);
    return was && Equal.equals(was, quark) ? was : quark;
  });
  return { ...next, quarks };
}

/** One computer's state as the page holds it: its Matter's, each quark
 * stamped with the computer (`placedState`), unchanged quarks keeping
 * their entries (`sharing`). */
export const computerStateAtom = Atom.family((computer: string) =>
  Atom.readable((get): AsyncResult.AsyncResult<PlacedState, Problem> => {
    const connection = get(connectionAtom(computer));
    if (!connection) return AsyncResult.initial(true);
    const said = AsyncResult.map(get(pushedStateAtom(computer)), (state) =>
      placedState(connection, state),
    );
    if (!AsyncResult.isSuccess(said)) return said;
    const placed = said.value;
    const before = Option.flatMap(get.self<AsyncResult.AsyncResult<PlacedState>>(), (was) =>
      AsyncResult.value(was),
    );
    return AsyncResult.success(Option.isSome(before) ? sharing(before.value, placed) : placed);
  }),
);

/** The quarks the person pressed Start again on, on each computer, until its Matter answers each. */
const startingAtom = Atom.family((_computer: string) =>
  Atom.keepAlive(Atom.make<ReadonlySet<string>>(new Set<string>())),
);

/** `state` while the person starts failed quarks again: each of `starting`
 * that still reads failed reads as starting, or as building when its build
 * failed, so the wait shows from the press, before main has heard of it. */
function startingAgain(state: PlacedState, starting: ReadonlySet<string>): PlacedState {
  const pressed = (quark: PlacedQuark) => starting.has(quark.manifest.id) && startsAgain(quark);
  if (!state.quarks.some(pressed)) return state;
  return {
    ...state,
    quarks: state.quarks.map((quark) => {
      if (!pressed(quark)) return quark;
      if (quark.rebuild?.failed) return { ...quark, rebuild: {} };
      const { error: _failure, ...rest } = quark;
      return { ...rest, status: "starting" };
    }),
  };
}

/** One computer's state as its windows and Settings show it, the quarks
 * starting again reading so. */
export const shownStateAtom = Atom.family(
  (computer: string): Fact<PlacedState> =>
    Atom.readable((get) => {
      const said = get(computerStateAtom(computer));
      if (!AsyncResult.isSuccess(said)) return said;
      return AsyncResult.success(startingAgain(said.value, get(startingAtom(computer))));
    }),
);

/** Matter's state as the page's frame shows it: its own computer's
 * (`shownStateAtom`); nothing on a page with no computer of its own. */
export const matterStateAtom: Fact<PlacedState> = Atom.keepAlive(
  Atom.readable((get) => {
    const here = get(connectionsAtom).here;
    return here ? get(shownStateAtom(here.computer.id)) : AsyncResult.initial(true);
  }),
);

/** One quark of a computer's by its ID: the same entry until that quark changes. */
export const quarkAtom = Atom.family((computer: string) =>
  Atom.family((quarkId: string) =>
    Atom.map(shownStateAtom(computer), (said) =>
      AsyncResult.isSuccess(said)
        ? said.value.quarks.find((quark) => quark.manifest.id === quarkId)
        : undefined,
    ),
  ),
);

/** Start again for a failed quark of a computer's, from its page, its
 * window or Matter's status: that quark alone starts again, and reads as
 * starting until that computer's Matter answers how it ended. A start it
 * refused, or one asked of a computer the page holds no connection to, is
 * said where the person is. */
export const startAgainAtom = Atom.family((computer: string) =>
  request((get) => {
    const matter = matterOn(get, computer);
    const { registry } = get;
    const starting = startingAtom(computer);
    return (quarkId: string) => {
      if (!matter)
        return Effect.fail(unreached(registry, computer)).pipe(
          saying((problem) => problem.message),
        );
      const without = (now: ReadonlySet<string>) =>
        new Set([...now].filter((id) => id !== quarkId));
      return Effect.acquireUseRelease(
        Effect.sync(() => registry.update(starting, (now) => new Set(now).add(quarkId))),
        () => asked(() => matter.quarks.startAgain(quarkId)),
        () => Effect.sync(() => registry.update(starting, without)),
      ).pipe(
        Effect.flatMap((change) => (change.ok ? Effect.void : Effect.fail(change.problem))),
        saying((problem) => problem.message),
      );
    };
  }),
);

const NO_QUARKS: readonly PlacedQuark[] = [];

/** One computer's quarks, none until its Matter has said in this run. */
export const quarksOfAtom = Atom.family((computer: string) =>
  Atom.map(shownStateAtom(computer), (said): readonly PlacedQuark[] =>
    AsyncResult.isSuccess(said) ? said.value.quarks : NO_QUARKS,
  ),
);

/** Every quark of every computer the page holds a connection to, its own
 * computer's first, as each computer's state shows them: what loads, runs
 * and draws a quark's UI reads these alone. */
export const everyQuarkAtom = Atom.readable((get): readonly PlacedQuark[] =>
  get(connectionsAtom).all.flatMap((connection) => get(quarksOfAtom(connection.computer.id))),
);

/** Each held computer's quarks as its Matter has said them in this run of
 * the page, by computer: none for one whose state isn't read yet (a
 * computer back on a new bridge, before its state answers) or failed to be,
 * which is unread, never "no quarks". */
export const saidQuarksAtom = Atom.readable(
  (get): ReadonlyMap<string, readonly PlacedQuark[]> =>
    new Map(
      get(connectionsAtom).all.flatMap((connection) => {
        const said = get(shownStateAtom(connection.computer.id));
        return AsyncResult.isSuccess(said) ? [[connection.computer.id, said.value.quarks]] : [];
      }),
    ),
);

/** The quarks the frame draws a tile and a window of: those with a window
 * that are on, as each computer said them in this run, and as the device
 * kept them of each computer that hasn't yet (`keptQuarksAtom`), so the
 * frame is there before any computer answers. */
export const framedQuarksAtom = Atom.readable((get): readonly FramedQuark[] => {
  const said = get(everyQuarkAtom).filter((quark) => quark.enabled && hasWindow(quark));
  const computers = new Set([
    ...get(connectionsAtom).all.map((each) => each.computer.id),
    ...get(addedAtom).map((each) => each.id),
  ]);
  const unsaid = [...computers].filter(
    (computer) => !AsyncResult.isSuccess(get(shownStateAtom(computer))),
  );
  return [...said, ...unsaid.flatMap((computer) => get(keptQuarksAtom(computer)))];
});

/** A computer's state, or null while the page has none (`shownStateAtom` says why). */
export const matterAtom = Atom.family((computer: string) =>
  Atom.map(shownStateAtom(computer), (said) => (AsyncResult.isSuccess(said) ? said.value : null)),
);
