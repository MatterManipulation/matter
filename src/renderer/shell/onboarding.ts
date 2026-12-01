import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as Semaphore from "effect/Semaphore";
import { FIRST_OPEN, ONBOARDED, type Onboarding } from "../../sdk/onboarding.ts";
import { stepAfter } from "../onboarding/first-open.ts";
import { asked, request, saying, started } from "./main.ts";
import { matterOn } from "./registry.tsx";

/** What moves the first open on. */
export type OnboardingChange =
  /** The step it's on ends, by its Next or its Later: on to the one after. */
  | { readonly advance: true }
  /** Matter asked its agent to greet the person: it never asks again, a replay included. */
  | { readonly greeted: true }
  /** The first open again, from its start; the greeting
   * stays given, as the agent writes it only once into a conversation. */
  | { readonly replay: true };

const after = (current: Onboarding, change: OnboardingChange): Onboarding => {
  if ("replay" in change) return { ...FIRST_OPEN, greeted: current.greeted };
  if ("advance" in change) return { ...current, step: stepAfter(current.step) };
  return current.greeted ? current : { ...current, greeted: true };
};

/** A computer the page holds no connection to has no first open to show. */
const NO_FIRST_OPEN = { snapshot: ONBOARDED, subscribe: () => () => {} };

/** Where a computer's Matter last kept its first open: it tells every page
 * what it kept, this one's own saves too. */
const keptAtom = Atom.family((computer: string) =>
  started((get) => {
    const onboarding = matterOn(get, computer)?.onboarding;
    return onboarding
      ? { snapshot: onboarding.snapshot, subscribe: onboarding.onChange }
      : NO_FIRST_OPEN;
  }),
);
/** The move main hasn't kept: on its way, or refused. */
const changingAtom = Atom.family((_computer: string) =>
  Atom.keepAlive(Atom.make<Onboarding | undefined>(undefined)),
);

/** Where a computer's first open is. */
export const onboardingAtom = Atom.family((computer: string) =>
  Atom.make((get) => get(changingAtom(computer)) ?? get(keptAtom(computer))),
);

/** Moves a computer's first open on: shown at once, and saved after the
 * changes before it, so quitting part-way resumes where it was. One main
 * didn't keep is said; the first open goes on all the same. */
export const changeOnboardingAtom = Atom.family((computer: string) =>
  request((get) => {
    const onboarding = matterOn(get, computer)?.onboarding;
    const { registry } = get;
    const lane = Semaphore.makeUnsafe(1);
    const changing = changingAtom(computer);
    return (change: OnboardingChange) =>
      Effect.suspend(() => {
        const current = registry.get(onboardingAtom(computer));
        const next = after(current, change);
        if (next === current || !onboarding) return Effect.void;
        registry.set(changing, next);
        return asked(() => onboarding.save(next)).pipe(
          Semaphore.withPermit(lane),
          // Kept, it shows as main's; refused, it stays shown.
          Effect.tap(() =>
            Effect.sync(() => {
              if (registry.get(changing) === next) registry.set(changing, undefined);
            }),
          ),
          saying((problem) => `Your welcome progress was not saved: ${problem.message}`),
        );
      });
  }),
);
