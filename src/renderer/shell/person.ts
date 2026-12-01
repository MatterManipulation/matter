import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as Semaphore from "effect/Semaphore";
import type { Person } from "../../sdk/person.ts";
import { unreached } from "./computers.ts";
import { asked, request, started } from "./main.ts";
import { matterOn } from "./registry.tsx";

/** Nothing said, by a computer the page holds no connection to. */
const UNSAID: { snapshot: Person; subscribe(listener: (person: Person) => void): () => void } = {
  snapshot: {},
  subscribe: () => () => {},
};

/** Who the person told a computer's Matter they are, as it last kept it: it
 * tells every page what it kept, this one's own saves too. */
const keptAtom = Atom.family((computer: string) =>
  started((get) => {
    const person = matterOn(get, computer)?.person;
    return person ? { snapshot: person.snapshot, subscribe: person.onChange } : UNSAID;
  }),
);
/** The answer on its way to main. */
const changingAtom = Atom.family((_computer: string) =>
  Atom.keepAlive(Atom.make<Person | undefined>(undefined)),
);

/** Who the person told a computer they are: the answer on its way, else what it kept. */
export const personAtom = Atom.family((computer: string) =>
  Atom.make((get) => get(changingAtom(computer)) ?? get(keptAtom(computer))),
);

/** Keeps who the person is on a computer, the first open's and Settings →
 * You's alike: shown at once and saved after every save asked before it, so
 * the file ends as the last answer given. One main refuses shows what main
 * last kept again; one for a computer not connected is refused in its words
 * (`unreached`), and no other computer is written. */
export const keepPersonAtom = Atom.family((computer: string) =>
  request((get) => {
    const person = matterOn(get, computer)?.person;
    const { registry } = get;
    const lane = Semaphore.makeUnsafe(1);
    const changing = changingAtom(computer);
    return (next: Person) =>
      Effect.suspend(() => {
        if (!person) return Effect.fail(unreached(registry, computer));
        registry.set(changing, next);
        return asked(() => person.save(next)).pipe(
          Semaphore.withPermit(lane),
          Effect.ensuring(
            Effect.sync(() => {
              if (registry.get(changing) === next) registry.set(changing, undefined);
            }),
          ),
        );
      });
  }),
);
