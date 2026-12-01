import * as Schema from "effect/Schema";
import { ONBOARDING_STEPS } from "./onboarding.ts";
// Not in `onboarding.ts`: the window loads that without Effect Schema.
export const onboardingSchema = Schema.Struct({
  step: Schema.Literals(ONBOARDING_STEPS),
  /** Matter has asked its agent to greet the person and offer a first quark,
   * which it does once, after the first open (`greetingDue`). */
  greeted: Schema.Boolean,
});
export type Onboarding = typeof onboardingSchema.Type;
