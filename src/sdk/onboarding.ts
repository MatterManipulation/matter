import type { Onboarding } from "./onboarding-schema.ts";

/** Where the first open is: the intro, the agent card, or over (their order
 * is `stepAfter`'s, in `src/renderer/onboarding/first-open.ts`). Each beat
 * saves the next as it ends, so quitting part-way resumes at the card the
 * person was on. */
export const ONBOARDING_STEPS = ["intro", "agent", "done"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export type { Onboarding } from "./onboarding-schema.ts";

/** A home with nothing saved: the first open, from the start. */
export const FIRST_OPEN: Onboarding = { step: "intro", greeted: false };
/** A home whose first open is over, as `matter-quark home` makes them:
 * never a first open, and nothing left to show. A record that can't be read
 * starts as `FIRST_OPEN` (`src/home/onboarding.ts`). */
export const ONBOARDED: Onboarding = {
  step: "done",
  greeted: true,
};
